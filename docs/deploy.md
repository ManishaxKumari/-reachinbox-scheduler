# Deploying to a server

One Linux server, everything in Docker, Caddy in front with automatic HTTPS. Files:
[`docker-compose.prod.yml`](../docker-compose.prod.yml), [`backend/Dockerfile`](../backend/Dockerfile),
[`deploy/web.Dockerfile`](../deploy/web.Dockerfile), [`deploy/Caddyfile`](../deploy/Caddyfile),
[`deploy/env.prod.example`](../deploy/env.prod.example) and [`deploy/deploy.sh`](../deploy/deploy.sh).

```
https://<DOMAIN>
  └─ web: Caddy (ports 80/443, Let's Encrypt certificate, gzip/zstd)
       ├─ /api/* /auth/* /admin/* /health  → api:4000
       └─ everything else                   → built React app (SPA fallback to index.html)
  api · worker (×N) · postgres · redis (AOF, noeviction) · elasticsearch   ← private network, no ports
```

The site and the API share one origin, so the login cookie (`Secure`, `SameSite=Lax`), CORS and the
production-only Slack same-session check all work without extra setup.

## 1. Server and domain (done by you)

- A VPS with **Ubuntu 24.04, at least 4 GB RAM** (Elasticsearch alone uses about 1 GB), 2 vCPUs and about 40 GB of disk.
  Hetzner, DigitalOcean and Lightsail all work.
- A domain or subdomain whose **DNS A record** points at the server's IP.
  Caddy can only get a certificate once DNS resolves to the server.
- Firewall: allow **22, 80 and 443** only.

## 2. Install Docker and get the code

```bash
ssh root@<server-ip>
curl -fsSL https://get.docker.com | sh
sysctl -w vm.max_map_count=262144 && echo 'vm.max_map_count=262144' >> /etc/sysctl.conf   # Elasticsearch recommends it
```

The repository is private, so give the server read access with a **deploy key**:
```bash
ssh-keygen -t ed25519 -f ~/.ssh/reachinbox_deploy -N ""
cat ~/.ssh/reachinbox_deploy.pub      # GitHub → repo → Settings → Deploy keys → Add (read-only)
printf 'Host github.com\n  IdentityFile ~/.ssh/reachinbox_deploy\n' >> ~/.ssh/config
git clone git@github.com:ManishaxKumari/-reachinbox-scheduler.git /opt/reachinbox
cd /opt/reachinbox
```

## 3. Production settings

```bash
cp deploy/env.prod.example deploy/.env.prod
nano deploy/.env.prod
```
- `DOMAIN`: e.g. `scheduler.example.com`.
- `POSTGRES_PASSWORD`, `SESSION_SECRET`, `ENCRYPTION_KEY`: **new** values from `openssl rand -hex 32`. Don't reuse your dev ones.
- `BULL_BOARD_PASS`: a long random password.
- Google and Slack client ids and secrets: the same apps as in development.

`DATABASE_URL`, `REDIS_URL`, `ES_URL`, `FRONTEND_URL` and both OAuth callback URLs are built from `DOMAIN`
and `POSTGRES_PASSWORD` by the compose file. `deploy/.env.prod` is git-ignored.

## 4. Deploy

```bash
chmod +x deploy/deploy.sh
./deploy/deploy.sh
```
The script pulls the code, builds both images, starts the databases, applies all migrations (including the
email `version` trigger), then starts the API, the worker and Caddy, waiting for the health checks.

First deploy only: create the Ethereal senders, and check one email goes out.
```bash
docker compose -f docker-compose.prod.yml --env-file deploy/.env.prod run --rm api npm run seed:senders -- 3
docker compose -f docker-compose.prod.yml --env-file deploy/.env.prod run --rm api npm run send:test
```

## 5. Point Google and Slack at the domain

- **Google Cloud Console** → your OAuth client → *Authorized redirect URIs*: add `https://<DOMAIN>/auth/google/callback`.
  Add the reviewers as *Test users* (Audience), or publish the app (`profile`/`email` need no review).
- **Slack app** → OAuth & Permissions → *Redirect URLs*: add `https://<DOMAIN>/auth/slack/callback`.
  ngrok isn't needed in production.

## 6. Check it

- `https://<DOMAIN>/health` shows `{"status":"ok", …}`.
- Sign in with Google, schedule a few emails: they move to **Sent**, and **View** opens the Ethereal copy.
- `https://<DOMAIN>/admin/queues` opens Bull Board (`BULL_BOARD_USER` / `BULL_BOARD_PASS`).
- Connect Slack, hit a limit ([docs/slack.md](slack.md) steps with your domain), and a message arrives.

## Free alternative: run it from your own PC through ngrok

The same production stack, on your machine, public at your free static ngrok domain. It's online only while
the PC, Docker and ngrok are running, which is fine for a demo or a review session.

1. In `deploy/.env.prod` set `DOMAIN=<your-domain>.ngrok-free.dev` and the three tunnel lines from
   `env.prod.example`: `SITE_ADDRESS=:80`, `TRUSTED_PROXIES=private_ranges`, `TRUST_PROXY_HOPS=2`.
   Caddy then serves plain HTTP (ngrok does HTTPS), trusts ngrok's `X-Forwarded-*` headers so the session
   cookie can be `Secure`, and the API counts two proxies so rate limits see each visitor's real IP.
2. Start the stack (as in step 4, or run the commands from `deploy.sh` one by one on Windows), then:
   ```powershell
   ngrok http --url=<your-domain>.ngrok-free.dev 80
   ```
3. Google console: add `https://<your-domain>.ngrok-free.dev/auth/google/callback`. The Slack redirect URL
   is usually already the ngrok one from development.
4. Open `https://<your-domain>.ngrok-free.dev`. On the free plan ngrok shows "You are about to visit…"
   once per browser: click **Visit Site**.

## Day-to-day

| Task | Command (from `/opt/reachinbox`) |
|---|---|
| Update to the latest code | `./deploy/deploy.sh` (workers finish in-flight sends before restarting) |
| More throughput | `docker compose -f docker-compose.prod.yml --env-file deploy/.env.prod up -d --scale worker=3` |
| Logs | `docker compose -f docker-compose.prod.yml --env-file deploy/.env.prod logs -f api worker` |
| Status | `docker compose -f docker-compose.prod.yml --env-file deploy/.env.prod ps` |
| Rebuild search | `… run --rm api npm run reindex` |
| Database backup | `… exec -T postgres pg_dump -U reachinbox scheduler \| gzip > backup-$(date +%F).sql.gz` (copy it off the server) |

Keep (API + workers) × `DB_POOL_SIZE` (default `WORKER_CONCURRENCY + 5`) under Postgres' 100 connections.

## Tested locally

The same files were run with `DOMAIN=localhost` (Caddy then uses a local certificate):
- all 5 migrations applied to an empty database;
- HTTP redirected to HTTPS (308), `/dashboard` served by the SPA fallback, and `/assets/*` cached for 1 year with zstd compression;
- `/health` ok; `/api/me` gave 401; the `Secure` + `HttpOnly` + `SameSite=Lax` session cookie and HSTS were present;
- Bull Board gave 401 without and 200 with its password;
- no database port was reachable from the host;
- 2 senders seeded, and 3 scheduled emails were sent by the production worker. `restart-test check` reported
  3/3 in Postgres, BullMQ and the Ethereal mailboxes over IMAP, with 0 duplicates.

## Troubleshooting

| Symptom | Cause |
|---|---|
| Browser certificate error / Caddy log "challenge failed" | DNS doesn't point at the server yet, or port 80 is blocked (Let's Encrypt checks over port 80) |
| `elasticsearch` keeps restarting | not enough RAM: use 4 GB or more, or add swap |
| `api` unhealthy, log says "Invalid environment configuration" | a value in `deploy/.env.prod` is missing or invalid; the log names it |
| Google "redirect_uri_mismatch" | the production callback URL isn't in the Google console (step 5) |
| Login works but the dashboard says "We can't reach the server" | the frontend was built for a different domain: change `DOMAIN` and run `./deploy/deploy.sh` (it rebuilds) |
