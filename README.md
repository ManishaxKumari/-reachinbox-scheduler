# ReachInbox Scheduler
https://demeanor-outreach-moodiness.ngrok-free.dev/login
A production-style **email scheduler**: upload a list of leads, pick a start time, and each email goes out on
its own schedule, within per-sender rate limits. It survives restarts without losing or duplicating emails.
It has a React dashboard, Google login and Slack alerts.

Built for the ReachInbox Software Development Intern assignment.

**Stack:** TypeScript (strict) · Express 5 · BullMQ 6 + Redis 7 · PostgreSQL 16 + Prisma 6 · nodemailer + Ethereal SMTP ·
Elasticsearch 8 · Bull Board · React 19 + Vite 8 + Tailwind 4 · Google OAuth (Passport) · Slack OAuth v2

**Hard rules this codebase follows:**
- **No cron of any kind.** Every send time is a BullMQ delayed job.
- **Survives restarts.** Nothing is lost when the API, the worker or Redis is killed.
- **Never sends the same email twice.**
- **Rate limits are atomic and Redis-backed,** so they stay correct across any number of worker processes.
- **All limits and secrets come from env vars,** validated with zod.

---

## Contents
1. [Architecture](#architecture)
2. [Prerequisites](#prerequisites)
3. [Run the backend](#run-the-backend)
4. [Run the frontend](#run-the-frontend)
5. [Ethereal setup](#ethereal-setup)
6. [Environment variables](#environment-variables)
7. [How scheduling works](#how-scheduling-works)
8. [How persistence and restarts work](#how-persistence-and-restarts-work)
9. [How rate limiting and concurrency work](#how-rate-limiting-and-concurrency-work)
10. [Google and Slack setup](#google-and-slack-setup)
11. [Features implemented](#features-implemented)
12. [API](#api)
13. [Tests and helper scripts](#tests-and-helper-scripts)
14. [Deployment](#deployment)
15. [Assumptions, shortcuts and trade-offs](#assumptions-shortcuts-and-trade-offs)
16. [Use of an AI assistant](#use-of-an-ai-assistant)

---

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["React dashboard<br/>localhost:5173"]
  end

  subgraph API["API process (src/server.ts)"]
    R["Express routes<br/>/auth · /api · /health"]
    BB["Bull Board<br/>/admin/queues"]
    REC["Startup reconcile"]
  end

  subgraph WORKERS["Worker process(es) (src/worker-entry.ts), run 1..N"]
    W["BullMQ Worker<br/>concurrency = WORKER_CONCURRENCY"]
  end

  PG[("PostgreSQL<br/>source of truth")]
  RD[("Redis (AOF on)<br/>delayed jobs · rate-limit slots<br/>sessions · HTTP limits")]
  ES[("Elasticsearch<br/>search copy")]
  SMTP["Ethereal SMTP"]
  SL["Slack incoming webhook"]
  G["Google OAuth"]

  UI -- "fetch, httpOnly cookie" --> R
  R -- "rows (1 transaction)" --> PG
  R -- "delayed jobs (jobId = emailId)" --> RD
  R -- "index (background)" --> ES
  R <--> G
  REC -- "re-add missing jobs" --> RD
  RD -- "job due" --> W
  W -- "claim / SENT / FAILED" --> PG
  W -- "reserve send slot (Lua)" --> RD
  W -- "send" --> SMTP
  W -- "limit hit (once per window)" --> SL
  W -- "status change (background)" --> ES
```

**Processes:**
- **API** (`npm run dev` / `npm start`): the HTTP API, Bull Board, Google and Slack OAuth, and the reconcile step that runs once at start.
- **Worker** (`npm run worker:dev` / `npm run worker:start`): only processes queue jobs. Run as many copies as you like; every shared decision (who sends an email, which send slot, the window counters) is made atomically in Postgres or Redis, never in process memory.
- **Infrastructure** (`docker-compose.yml`): Postgres 16, Redis 7 (`--appendonly yes --maxmemory-policy noeviction`) and Elasticsearch 8.15 as a single node, each with a health check and a named volume.

**Where the data lives:**
- **Postgres is the source of truth** for users, senders, batches, emails and Slack connections.
- **Redis** holds work and counters that Postgres can rebuild: delayed jobs, rate-limit slots, sessions and HTTP limit counters.
- **Elasticsearch** is a search copy that `npm run reindex` rebuilds from Postgres at any time.

<details>
<summary>Repository layout</summary>

```
docker-compose.yml          Postgres, Redis (AOF), Elasticsearch
docs/                       restart test, Bull Board, Google and Slack setup guides
backend/
  prisma/schema.prisma      users, senders, batches, emails, slack_connections (+ migrations/)
  src/config/env.ts         every env var, validated with zod at startup
  src/lib/                  prisma, redis, logger (pino), crypto (AES-256-GCM), errors, basic auth, HTTP rate limits
  src/queue/                emailQueue.ts, worker.ts, rateLimit.lua + rateLimiter.ts
  src/modules/
    emails/                 schedule, list, reconcile, repository (all status changes)
    senders/                mailer (nodemailer), SMTP error classification
    auth/                   Google strategy, Redis session store, requireAuth
    slack/                  OAuth, connection storage, rate-limit alert
    search/                 index mapping, indexer, search route
    admin/                  Bull Board
  src/server.ts             API entry point
  src/worker-entry.ts       worker entry point
  scripts/                  seed-senders, send-test-email, restart-test, load-test, reindex
  tests/                    unit tests; tests/integration/ uses real Postgres/Redis/ES
frontend/
  src/api/                  typed fetch client + zod schemas for every response
  src/components/ui/        Button, Input, Textarea, Modal, Badge, DataTable, Skeleton, EmptyState, Toast
  src/features/             auth, compose, emails/scheduled/sent tables, slack
  src/pages/                LoginPage, DashboardPage
```
</details>

---

## Prerequisites

| Tool | Version | Why |
|---|---|---|
| Node.js | **22.13 or newer** (tested on 22.14) | Vite 8 needs ≥ 22.12, and the frontend test DOM (jsdom 29) needs ≥ 22.13 |
| npm | 10+ | comes with Node 22 |
| Docker Desktop | any recent | runs Postgres, Redis and Elasticsearch. Give it about 2 GB of RAM: Elasticsearch alone uses about 1 GB |
| A Google Cloud project | — | OAuth client for login ([docs/google-oauth.md](docs/google-oauth.md)) |
| A Slack app + ngrok | — | Slack only redirects to HTTPS URLs ([docs/slack.md](docs/slack.md)) |

---

## Run the backend

All commands run from the repository root unless noted. On Windows they work as shown in PowerShell.

**1. Start the infrastructure** and wait until all three containers show `(healthy)`:
```powershell
docker compose up -d
docker compose ps
```

**2. Create `backend/.env`:**
```powershell
cd backend
copy .env.example .env
```
Fill in the values (see [Environment variables](#environment-variables)). Generate `SESSION_SECRET` and
`ENCRYPTION_KEY` with this command, once for each:
```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```
The API refuses to start, and names the problem, if any value is missing or invalid.

**3. Install and migrate:**
```powershell
npm install
npx prisma migrate deploy
```
`migrate deploy` applies every migration in `prisma/migrations`, including a Postgres **trigger** the search
index depends on, so always use migrations, not `prisma db push`.

**4. Create sender accounts on Ethereal** (see [Ethereal setup](#ethereal-setup)):
```powershell
npm run seed:senders -- 3
npm run send:test
```

**5. Start the API and a worker,** each in its own terminal:
```powershell
npm run dev
```
```powershell
npm run worker:dev
```

**6. Check it:**
- http://localhost:4000/health shows `{"status":"ok","checks":{"postgres":"up","redis":"up","elasticsearch":"up"}}`.
- http://localhost:4000/admin/queues shows Bull Board (username and password from `BULL_BOARD_USER` / `BULL_BOARD_PASS`).
- Optional: run `npm run reindex` to index any emails that existed before Elasticsearch was set up.

For production builds: `npm run build`, then `npm start` and `npm run worker:start`. The build also copies
`src/queue/rateLimit.lua` into `dist/`.

---

## Run the frontend

```powershell
cd frontend
npm install
npm run dev
```

Open **http://localhost:5173**. Use `localhost`, not `127.0.0.1`: the session cookie set by `localhost:4000`
is only sent from the same site.

The API URL defaults to `http://localhost:4000`. To change it, copy `frontend/.env.example` to `frontend/.env`
and set `VITE_API_URL`. Vite uses port 5173 with `strictPort`, because the backend's `FRONTEND_URL` (CORS and
login redirects) expects exactly that origin.

---

## Ethereal setup

[Ethereal](https://ethereal.email) is a fake SMTP service: it accepts real SMTP traffic and stores every
message, but **never delivers to real inboxes**, so you can send freely to any address.

- `npm run seed:senders -- N` (N from 1 to 10) calls Ethereal's API (`nodemailer.createTestAccount()`) N times.
  Each new mailbox is saved as a **sender**, with its SMTP password encrypted with AES-256-GCM
  (`ENCRYPTION_KEY`). Passwords are never printed or logged.
- `npm run send:test [-- someone@example.com]` sends one email through the first sender and prints its
  **preview link**.
- Every sent email stores its Ethereal preview link. The dashboard's **Sent** tab shows it as a **View** link.
- Senders are a **global pool** shared by all users. Emails in a batch are assigned to senders round-robin.

---

## Environment variables

All variables are read from `backend/.env` and validated by `backend/src/config/env.ts`.
**My chosen values are in bold** where they differ from, or set, the defaults.

| Variable | Required / default | What it does |
|---|---|---|
| `NODE_ENV` | `development` | `production` turns on secure cookies, HSTS, `trust proxy`, and the strict Slack callback check |
| `PORT` | `4000` | API port |
| `LOG_LEVEL` | `info` | pino log level (`fatal` … `trace`) |
| `HTTP_BODY_LIMIT` | `2mb` | maximum JSON request body (a 5,000-recipient batch fits) |
| `FRONTEND_URL` | required (`http://localhost:5173`) | CORS origin and where logins redirect to. A trailing slash is removed |
| `DATABASE_URL` | required | Postgres connection URL (docker-compose: `postgresql://reachinbox:reachinbox@localhost:5432/scheduler`) |
| `DB_POOL_SIZE` | `WORKER_CONCURRENCY + 5` | Postgres connections per process. A `connection_limit` in the URL wins |
| `REDIS_URL` | required | e.g. `redis://localhost:6379` |
| `ES_URL` | required | e.g. `http://localhost:9200` |
| `ES_INDEX` | `emails` | search **alias**. The real index behind it is `emails-<timestamp>` |
| `SESSION_SECRET` | required, 64 hex | signs the session cookie |
| `SESSION_MAX_AGE_DAYS` | `7` | login lasts this long without activity (rolling) |
| `ENCRYPTION_KEY` | required, 64 hex | AES-256-GCM key for SMTP passwords and Slack tokens/webhooks |
| `WORKER_CONCURRENCY` | required, max 100 | **`5`**: jobs processed in parallel by each worker process |
| `MIN_DELAY_MS` | required | **`2000`**: minimum gap between two sends from the same sender |
| `MAX_EMAILS_PER_HOUR_PER_SENDER` | required | **`200`**: hard cap per sender per window |
| `RATE_LIMIT_WINDOW_MS` | `3600000` (1 h) | window length; shrink it only for demos and tests |
| `RECONCILE_STALE_PROCESSING_MS` | `300000` (5 min) | a `PROCESSING` email untouched this long counts as abandoned |
| `MAX_BATCH_SIZE` | `5000` | most recipients in one schedule request |
| `EMAIL_MAX_ATTEMPTS` | `5` | BullMQ attempts per email |
| `EMAIL_BACKOFF_MS` | `30000` | first retry delay, doubling each time (30 s, 60 s, 120 s…) |
| `AUTH_RATE_LIMIT_PER_MIN` | `30` | `/auth/*` requests per IP per minute |
| `ADMIN_LOGIN_FAILURES_PER_MIN` | `10` | wrong Bull Board passwords per IP per minute |
| `SCHEDULE_RATE_LIMIT_PER_MIN` | `20` | `POST /api/emails/schedule` per user per minute |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | required | Google OAuth client |
| `GOOGLE_CALLBACK_URL` | required | `http://localhost:4000/auth/google/callback` |
| `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` | required | Slack app credentials |
| `SLACK_REDIRECT_URI` | required, **https** | `https://<tunnel>/auth/slack/callback` |
| `SLACK_API_URL` | `https://slack.com/api` | only changed by the integration tests (fake Slack server) |
| `BULL_BOARD_USER` / `BULL_BOARD_PASS` | required (password ≥ 12 chars) | basic auth for `/admin/queues` |

Frontend: `VITE_API_URL` (default `http://localhost:4000`) in `frontend/.env`.

---

## How scheduling works

**1. Request.** The Compose form sends `POST /api/emails/schedule` with `subject`, `body`, `recipients[]`,
`startAt` (ISO with a time zone), `delayMs` and `hourlyLimit`, plus an `Idempotency-Key` header (one per
compose session). The browser parses the CSV, validates it and removes duplicates; the server checks
everything again with zod: addresses trimmed, lowercased and de-duplicated, at most `MAX_BATCH_SIZE`.

**2. Plan.** `scheduledAt = max(startAt, now) + index × delayMs`, so a start time in the past means "start
now". Senders are assigned round-robin in a stable order.

**3. Save.** One Prisma transaction inserts the batch and every email row (status `SCHEDULED`), so either
all of them exist or none do. Ids are generated in the app, so the jobs can be built without reading the rows back.

**4. Enqueue, only after the commit.** One BullMQ delayed job per email, added with `addBulk` in chunks of
500. Each job has:
- `jobId = emailId`, so adding the same email twice is a no-op;
- `delay = max(0, scheduledAt − now)`;
- `attempts: EMAIL_MAX_ATTEMPTS` with exponential backoff;
- `removeOnComplete: { age: 24h, count: 5000 }` and `removeOnFail: false`.

Redis keeps delayed jobs in a sorted set ordered by due time, and BullMQ moves each one to "waiting" when it
is due. **There is no polling loop or cron of our own.**

**If enqueueing fails**, for example because Redis dropped:
- **If no worker has claimed any of the batch's emails** (checked under a row lock), the batch is deleted and the API returns **503**. The client retries with the same key and starts clean.
- **If a worker already claimed one,** the batch is kept (**202**). A retry with the same key **re-adds the missing jobs**, and so does reconcile on the next API start.

**Idempotency of the request:**
- The same key with the same body returns the existing batch (**200**) and makes sure its jobs exist.
- The same key with a **different** body returns **409 `IDEMPOTENCY_KEY_REUSED`**. A SHA-256 of the body is stored on the batch.

**5. Worker** ([`src/queue/worker.ts`](backend/src/queue/worker.ts)), for each due job:
1. **Load the email.** If it is already `SENT`, `FAILED` or `PROCESSING`, do nothing (see below).
2. **Rate limit.** Reserve a send slot. If the slot is in the future, store it on the job, move the job to delayed until exactly that time, and throw `DelayedError`. That is not a failure, so no attempt is used up.
3. **Claim.** Run `UPDATE emails SET status='PROCESSING', attempts=attempts+1 WHERE id=$1 AND status='SCHEDULED'`. **Only one process can ever get "1 row updated"**; everyone else stops. If the claim is lost, the slot is refunded.
4. **Send** through the sender's Ethereal SMTP, with a **stable `Message-ID` = `<emailId@reachinbox.local>`**. SMTP timeouts are 10 s (connect), 10 s (greeting) and 20 s (socket).
5. **Record.** Mark the email `SENT` with `sentAt`, the preview link and the message id. Search indexing happens in the background.
6. **Errors:**
   - A **permanent** SMTP error (5xx, bad login) marks the email `FAILED` at once and refunds the slot.
   - A **temporary** error sets the email back to `SCHEDULED` and rethrows, so BullMQ retries with backoff. The slot is kept, because a timeout may still have delivered the email.
   - On the last attempt the email is marked `FAILED` with the error message.
   - If SMTP succeeded but saving `SENT` fails, the job stops **without retrying**, so the email is never sent again.

---

## How persistence and restarts work

| What can die | What happens |
|---|---|
| **API** | Nothing is lost: rows are in Postgres, jobs are in Redis. On start, **reconcile** (below) repairs anything left half-done. |
| **Worker (even `kill -9`)** | Delayed jobs stay in Redis and fire at their original time; anything overdue runs as soon as a worker is back. A job that was running loses its 60 s lock and BullMQ hands it to another worker as "stalled". The claim check then stops a second send. |
| **Redis** | AOF (`appendonly yes`) replays every write on restart, and `noeviction` means Redis never silently drops jobs when memory is full. Reconcile re-adds anything lost in the last second (AOF syncs to disk once per second). |
| **Graceful stop (SIGTERM/SIGINT)** | The worker calls `worker.close()`, which lets in-flight jobs finish (forced exit after 50 s), then closes Redis, Prisma and Elasticsearch. The API closes the HTTP server, then the queue, Redis, Prisma and Elasticsearch (forced after 10 s). |

**Startup reconcile** ([`src/modules/emails/reconcile.ts`](backend/src/modules/emails/reconcile.ts)) runs once in
the background whenever the API starts, in pages of 500:
- **(a)** Every `SCHEDULED` email must have a live job. Missing jobs are re-added with the same `jobId` and the original delay. A stale *completed* or *failed* job with that id is removed first, because otherwise the re-add would silently do nothing.
- **(b)** A `PROCESSING` email untouched for `RECONCILE_STALE_PROCESSING_MS` whose job is not active is marked **`FAILED`, "outcome unknown"**. It is **not retried**, as the next section explains.

It is safe to run repeatedly and from several API instances at once, because adds are no-ops by `jobId` and
every database change is conditional.

**Never sending twice:** exactly-once delivery is impossible over SMTP. The layers that make duplicates near-impossible:
1. `jobId = emailId`, so the same email is enqueued at most once.
2. The conditional claim in Postgres (`SCHEDULED → PROCESSING`): **the real guard**.
3. The stable `Message-ID`, so a duplicate could be detected on the receiving side.
4. Never resending an email whose outcome is unknown.

The one unavoidable window: if the worker dies **after** the SMTP server accepted the email but **before**
`SENT` is saved (a few milliseconds), the email is delivered once but recorded as `FAILED`, "outcome unknown".
I chose **at-most-once** here, because the rule is "never send twice".

**Proof:** [docs/restart-test.md](docs/restart-test.md) schedules 50 emails 5 s apart, then hard-kills the API
and the worker mid-run, deletes one job from Redis, and restarts Redis. `npm run restart-test -- check <batchId>`
then checks Postgres, BullMQ **and the real Ethereal mailboxes over IMAP**. My run: 50/50 sent, 50 unique
Message-IDs, 0 duplicates.

---

## How rate limiting and concurrency work

**My settings:** `WORKER_CONCURRENCY=5`, `MIN_DELAY_MS=2000`, `MAX_EMAILS_PER_HOUR_PER_SENDER=200`,
`RATE_LIMIT_WINDOW_MS=3600000` (1 hour). So each sender sends at most one email every 2 s and at most 200 per
clock hour, and each worker process runs 5 jobs in parallel.

**Reserved send slots** ([`rateLimit.lua`](backend/src/queue/rateLimit.lua)). One Lua script, run atomically
by Redis, so no two workers can ever take the same slot:
1. It reads "now" from **Redis's own clock** (`TIME`), so workers with drifting clocks still agree on the window.
2. `slot = max(now, next:{sender})`, where `next:{sender}` is the earliest time this sender may send again.
3. If the slot's window counter `rl:{sender}:{window}` is below the limit, it counts the slot and sets `next:{sender} = slot + MIN_DELAY_MS`. Otherwise it moves the slot to the start of the next window and tries again.
4. It returns the slot, the window, and whether a full window was skipped (`capHit`).

What the worker does with it:
- **Sends now** if the slot is within 50 ms of now.
- **Otherwise** stores `{sendAtMs, window, attempt}` on the job and moves the job to delayed **once, to exactly that time**. When it wakes, it uses its reservation without asking again. A later retry attempt has to reserve a new slot.
- Waits of 1 s or more also update the email's `scheduledAt`, so the **Scheduled tab shows the real send time**.
- When a full window was skipped (**spill-over**), the email stays `SCHEDULED` (never dropped, never failed), keeps its place in arrival order, and the owner gets **one Slack alert per sender per window**.

**Effective cap:** the stricter of `MAX_EMAILS_PER_HOUR_PER_SENDER` (protects each sending account) and the
batch's own **hourly limit** from the Compose form. The per-sender counter is shared by every batch that uses that sender.

**Refunds:** when the claim is lost, or SMTP rejects an email permanently, the slot is given back to the
window it was taken from.

**Concurrency:**
- Total parallel sends = worker processes × `WORKER_CONCURRENCY`.
- It is safe because the processor keeps no state: email ownership is decided in Postgres, slots and counters in Redis.
- The job lock (60 s) is longer than the worst-case SMTP time (40 s).
- The Postgres pool defaults to `WORKER_CONCURRENCY + 5`, so parallel jobs never wait for a connection.

**Proof:** `tests/integration/rateLimit.int.test.ts` runs two workers against one Redis (2 senders × 8 emails,
limit 3 per window, 100 ms gap). It checks: every email sent exactly once; the limiter called **once per email**
(one delay per job); never more than 3 per sender per window; slots at least the gap apart; nothing failed.
[docs/bull-board.md](docs/bull-board.md) shows a live 150-email run in Bull Board: 26 + 60 + 60 + 4 per window, never more than 20 per sender per window.

**Trade-offs:**
- **Fixed clock-hour windows.** They are simple and atomic, but a sender can send up to 2 × the cap within a couple of minutes either side of an hour change. A sliding window would smooth that out at the cost of more Redis work.
- **A slot is counted when reserved.** If a worker crashes between reserving and sleeping, that slot is wasted for its window. This errs on the side of sending less, never more.
- **Temporary SMTP errors keep their slot,** because the email may have gone out. Again conservative.
- **One counter per sender, shared by all batches.** A batch with a lower hourly limit can be held back by sends from another batch on the same sender.

---

## Google and Slack setup

**Google login** (step-by-step console settings in [docs/google-oauth.md](docs/google-oauth.md)):
- Passport (`passport-google-oauth20`) with a random OAuth `state` (CSRF protection).
- On callback: the user is upserted by `googleId` (name, email, avatar), then a **new** session id is issued, to prevent session fixation.
- The session (just `userId`) lives in **Redis**, so logins survive API restarts. The cookie `rs.sid` is `httpOnly` and `SameSite=Lax`, `Secure` in production, and lasts 7 days, renewed on activity.
- `GET /api/me` returns the user; `POST /auth/logout` deletes the session.
- Every `/api` route goes through `requireAuth`, which also checks the user still exists.
- In the Google console: an OAuth **Web** client with redirect URI `http://localhost:4000/auth/google/callback`. In Testing mode, add every account that will log in (including the reviewers') as a **Test user**.

**Slack alerts** (Slack app, ngrok and a real-message check in [docs/slack.md](docs/slack.md)):
- OAuth v2 with the single scope **`incoming-webhook`**: during install the user picks one channel. The webhook URL and token are stored encrypted.
- Slack only redirects to HTTPS, so locally the callback arrives through an **ngrok** URL. There the `localhost` session cookie doesn't exist, so the OAuth `state` is stored **in Redis** (state → userId, 10 minutes, single use).
- In production the callback must also carry the same user's session.
- `GET /api/slack` returns the status. `DELETE /api/slack` sets `revoked_at` and revokes the token at Slack.
- Reconnecting overwrites the connection. The worker reads it on every alert, so changes apply immediately.
- If Slack reports the webhook gone (app removed, channel archived), the connection is marked revoked automatically.
- Alerts are fire-and-forget and never throw: a Slack problem can't delay or fail a send.

---

## Features implemented

| Requirement | Backend | Frontend |
|---|---|---|
| Accept send requests via API | `POST /api/emails/schedule`: [emails/routes.ts](backend/src/modules/emails/routes.ts), [service.ts](backend/src/modules/emails/service.ts) | Compose modal: [ComposeModal.tsx](frontend/src/features/compose/ComposeModal.tsx) |
| Store in PostgreSQL | Prisma schema and migrations: [schema.prisma](backend/prisma/schema.prisma) | — |
| Delayed jobs, no cron | [emailQueue.ts](backend/src/queue/emailQueue.ts), `addBulk` with `delay` | — |
| Multiple Ethereal senders | [seed-senders.ts](backend/scripts/seed-senders.ts), [mailer.ts](backend/src/modules/senders/mailer.ts), round-robin | "View" preview links in the Sent tab |
| Survive restarts, no duplicates | claim in [repository.ts](backend/src/modules/emails/repository.ts), [reconcile.ts](backend/src/modules/emails/reconcile.ts), AOF Redis | — |
| Configurable concurrency | `WORKER_CONCURRENCY` in [worker.ts](backend/src/queue/worker.ts) | — |
| Minimum delay between sends | `MIN_DELAY_MS` in [rateLimit.lua](backend/src/queue/rateLimit.lua) | "Delay between emails" field |
| Hourly limit, multi-worker safe, spill to next window | [rateLimit.lua](backend/src/queue/rateLimit.lua), [rateLimiter.ts](backend/src/queue/rateLimiter.ts) | "Hourly limit" field |
| Slack OAuth + live alert | [slack/](backend/src/modules/slack) | Connect / disconnect control: [SlackControl.tsx](frontend/src/features/slack/SlackControl.tsx) |
| Google OAuth, header with name, email, avatar, logout | [auth/](backend/src/modules/auth), `GET /api/me` | [LoginPage.tsx](frontend/src/pages/LoginPage.tsx), [AppHeader.tsx](frontend/src/components/AppHeader.tsx) |
| Search (Elasticsearch) | `GET /api/emails/search`: [search/](backend/src/modules/search), `npm run reindex` | typed client `api.searchEmails` (no search box in the UI yet) |
| Bull Board | [admin/bullBoard.ts](backend/src/modules/admin/bullBoard.ts): basic auth, read-only | — |
| Scheduled / Sent tabs, Compose button | `GET /api/emails?status=scheduled\|sent`: [list.ts](backend/src/modules/emails/list.ts) | [DashboardPage.tsx](frontend/src/pages/DashboardPage.tsx), [EmailTable.tsx](frontend/src/features/emails/EmailTable.tsx) |
| CSV/text upload, live count | — (validated again by the server) | [recipients.ts](frontend/src/features/compose/recipients.ts) (papaparse), [RecipientsField.tsx](frontend/src/features/compose/RecipientsField.tsx) |
| Loading and empty states, sent/failed badges, pagination | — | [DataTable.tsx](frontend/src/components/ui/DataTable.tsx), [Badge.tsx](frontend/src/components/ui/Badge.tsx), [Pagination.tsx](frontend/src/components/Pagination.tsx) |
| Reusable components, typed API | zod-validated env and inputs | [components/ui/](frontend/src/components/ui), [api/](frontend/src/api): zod schemas for every response |
| Security extras | `helmet`, Redis-backed HTTP rate limits, AES-256-GCM secrets, pino with redaction | `httpOnly` cookie only, no tokens in JavaScript |

---

## API

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | — | Postgres / Redis / Elasticsearch status (503 if Postgres or Redis is down) |
| GET | `/auth/google`, `/auth/google/callback` | — | Google login → redirects to `FRONTEND_URL/dashboard` |
| POST | `/auth/logout` | session | end the session (204) |
| GET | `/api/me` | session | `{ id, name, email, avatarUrl }` |
| POST | `/api/emails/schedule` | session | create a batch; `Idempotency-Key` header; 201 / 200 replay / 202 / 409 / 503 |
| GET | `/api/emails?status=scheduled\|sent&page=&pageSize=` | session | dashboard tables (`scheduled` = SCHEDULED + PROCESSING, `sent` = SENT + FAILED) |
| GET | `/api/emails/search?q=&page=&pageSize=` | session | full-text search, only your own emails (503 if Elasticsearch is down) |
| GET | `/auth/slack`, `/auth/slack/callback` | session / state | connect Slack → `FRONTEND_URL/dashboard?slack=connected\|denied\|error` |
| GET / DELETE | `/api/slack` | session | Slack status / disconnect |
| GET | `/admin/queues` | basic auth | Bull Board (read-only) |

Every error has the same shape: `{ "error": { "code", "message", "details"? } }`.

---

## Tests and helper scripts

```powershell
cd backend
npm test                  # unit tests (no Docker needed)
npm run test:integration  # real Postgres (separate scheduler_test database), Redis, Elasticsearch; fake Slack server
cd ../frontend
npm test                  # components, compose parsing and validation, routing, API client
```

Current results: backend **100 unit and 43 integration tests**, frontend **58**, all passing. TypeScript is
strict with `noUncheckedIndexedAccess`, and there are no `any` types or unsafe casts.

| Script (backend) | What it does |
|---|---|
| `npm run seed:senders -- N` | create N Ethereal senders |
| `npm run send:test` | send one test email, print the preview link |
| `npm run restart-test -- schedule 50 5000 15` / `-- check <batchId>` | kill -9 test plus a 3-way duplicate check, including IMAP ([docs/restart-test.md](docs/restart-test.md)) |
| `npm run load-test -- schedule 1200` / `-- watch` | schedule a burst all due at once / print queue counts every 2 s ([docs/bull-board.md](docs/bull-board.md)) |
| `npm run reindex` | rebuild the search index from Postgres with no downtime (alias swap) |

---

## Deployment

One server, Docker Compose, Caddy with automatic HTTPS: [`docker-compose.prod.yml`](docker-compose.prod.yml),
[`backend/Dockerfile`](backend/Dockerfile) (one image for the API and the worker),
[`deploy/web.Dockerfile`](deploy/web.Dockerfile) (built React app + Caddy) and [`deploy/deploy.sh`](deploy/deploy.sh).
Only ports 80/443 are public; the API, workers and databases sit on Docker's private network.

```bash
cp deploy/env.prod.example deploy/.env.prod   # set DOMAIN, secrets, OAuth ids
./deploy/deploy.sh                            # build, migrate, start, wait for health checks
```

Step-by-step guide (server, DNS, deploy key, Google/Slack URLs, updates, backups, troubleshooting):
**[docs/deploy.md](docs/deploy.md)**.

---

## Assumptions, shortcuts and trade-offs

**Assumptions** (where the brief left room):
- **The hourly limit** is enforced per sender: the stricter of the env cap and the Compose form's value.
- **The Compose delay** sets the planned spacing within a batch. `MIN_DELAY_MS` is a separate floor between two sends from the same sender.
- **A start time in the past** means "start now". The form rejects anything more than 1 minute in the past.
- **Emails due while everything was down** are sent as soon as it is back, still within the rate limits.
- **Duplicate addresses** are removed within a batch (ignoring case). The same address may appear in different batches.
- **Senders are a global pool** shared by all users, seeded by a script.
- **"Keep order" is best effort.** Slots are handed out in arrival order, but jobs running in parallel can swap within milliseconds.

**Shortcuts:**
- **Ethereal only.** No real email delivery or bounce handling.
- **No cancel or edit** of scheduled emails.
- **Reconcile runs only at API start.** A periodic run would be a cron-like loop, which the rules forbid, so `npm run restart-test` and restarts are the repair tools. Re-sending the schedule request with the same key also re-queues missing jobs.
- **The dashboard refreshes every 15 s** while visible. That's UI polling only; sending never relies on timers.
- **There is no search box in the UI yet.** The search API and its typed client exist.
- **Docker Compose uses local-only credentials** (`reachinbox`/`reachinbox`), and Elasticsearch runs without security. That's for development only.

**Trade-offs:**
- **At-most-once in the crash window.** A worker dying between "SMTP accepted" and "SENT saved" leaves the email marked `FAILED` ("outcome unknown") rather than risking a second send.
- **Fixed rate-limit windows.** Simple and atomic, with a possible burst of 2 × the cap around the hour change.
- **Search can lag.** Indexing is best-effort: on every status change, with 3 tries, never blocking sends. If Elasticsearch is down, sending continues and `npm run reindex` repairs the index afterwards. Writes use an external version from a Postgres trigger, so a late, older update can never overwrite a newer one.
- **Slack connect, locally.** The callback arrives through ngrok without the `localhost` session, so the user is identified by the one-time state in Redis. Someone could start their own connect flow and trick you into finishing it. In production, on one HTTPS domain, the same-session check closes that gap.
- **Bull Board is read-only.** Its remove, clean and promote buttons are disabled, because removing a delayed job would mean that email is never sent.
- **Rate limits on HTTP routes let requests through when Redis is down,** rather than locking everyone out.

---

## Use of an AI assistant

This project was built with an AI assistant (**Claude by Anthropic**, through Claude Code) as a
pair-programmer. I directed the design and the phases. The assistant proposed and wrote code; I reviewed every
change, and each phase was run and verified (unit and integration tests, live runs against
Postgres/Redis/Elasticsearch/Ethereal, and browser checks) before moving on. I can walk through and explain
every file in this repository.
