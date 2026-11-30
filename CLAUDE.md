Project: ReachInbox hiring assignment, a production-style email scheduler service + React
dashboard. Stack (fixed): TypeScript strict, Express, BullMQ + Redis, PostgreSQL with Prisma,
nodemailer with Ethereal SMTP, Elasticsearch 8, Bull Board, React + Vite + Tailwind. Repo has
backend/ and frontend/. Hard rules:

- NEVER use cron of any kind (no node-cron, agenda, crontab). Use BullMQ delayed jobs only.
- Must survive restarts; never send the same email twice (idempotency); rate limits must be atomic
  and Redis-backed so they are safe across multiple worker processes. No in-memory counters.
- All limits and secrets come from env vars validated with zod. Never hardcode or print secrets.
- Prefer clear, conventional code with short comments on non-obvious decisions; I must be able to
  explain every line in an interview. No 'any' types.

Working style: before big changes, show a short plan and wait for my approval. After coding, run
the relevant commands/tests yourself and show me the output. Make small, focused changes. Tell me
exactly how I can verify each feature manually. Do not move to the next phase until I say so.
