# Bull Board: live queue dashboard

URL: http://localhost:4000/admin/queues (HTTP Basic auth: `BULL_BOARD_USER` / `BULL_BOARD_PASS` from `backend/.env`).

## Packages

Installed in `backend/` with exact versions, because the two packages and their UI (`@bull-board/ui`, pulled
in automatically) must always be on the same version:

```powershell
npm install @bull-board/api@9.14.0 @bull-board/express@9.14.0
```

| Package | Version | Why |
|---|---|---|
| `@bull-board/api` | 9.14.0 | dashboard core; supports `bullmq ^5.56 \|\| ^6` (we use 6.7.x) |
| `@bull-board/express` | 9.14.0 | Express adapter; built on Express ^5.3 (same as the app) |

The old `bull` package is an *optional* peer dependency and is not installed.

## How it is set up

- `src/modules/admin/bullBoard.ts` mounts the `email-send` queue at `/admin/queues`.
- `src/lib/basicAuth.ts` protects every dashboard request, including its own `/admin/queues/api/*` calls.
  It compares credentials in constant time and replies 401 with `WWW-Authenticate`, so the browser shows a login box.
- **Read-only mode** is on: the UI's buttons that would change jobs (remove, clean, promote, retry) are
  hidden, and the API refuses them (405). Removing a delayed job would mean its email is never sent, so the
  dashboard is only for watching.
- The UI polls its API every few seconds; those requests are excluded from the request log.

## Watch the counts change during a load run

In `backend/`, with `docker compose up -d` running:

1. API: `npm run dev`
2. Two workers with a demo-sized rate limit (30 s windows, 20 per sender per window), each in its own terminal:
   ```powershell
   $env:RATE_LIMIT_WINDOW_MS="30000"; $env:MAX_EMAILS_PER_HOUR_PER_SENDER="20"; $env:MIN_DELAY_MS="100"; npm run worker:dev
   ```
3. Open http://localhost:4000/admin/queues and log in.
4. Schedule the load (all due at once):
   ```powershell
   npm run load-test -- schedule 150
   ```
   Optionally, in another terminal, `npm run load-test -- watch` prints the same counts every 2 s.

What you should see (from a real run with 3 senders, so 60 sends per 30 s window):

| Time | Delayed | Waiting | Active | Completed | Meaning |
|---|---|---|---|---|---|
| 0 s | 10 | 130 | 10 | +0 | 150 jobs due; 2 workers × concurrency 5 = 10 active |
| 5–20 s | 0 → 24 | 128 → 44 | 10 | +12 → +72 | sending; jobs that hit the 100 ms gap go briefly to delayed |
| ~25 s | **64** | 0 | 0 | +86 | window full: the rest **spill** to the next window (delayed, not failed) |
| next window | 64 → 0 | | 10 | → +146 | the new window opens and the delayed jobs run |
| end | 0 | 0 | 0 | **+150** | failed stays **0**: nothing dropped |

Per window: 26 + 60 + 60 + 4 = 150, and no sender ever sent more than 20 in one window.
Click a delayed job to see its delay. The email's `scheduledAt` in Prisma Studio shows the same next-window time.

Reset the three env values (close the terminals) after the demo.
