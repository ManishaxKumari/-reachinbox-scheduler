# Restart test: kill -9 mid-run, no loss, no duplicates

Goal: schedule 50 emails 5 s apart, hard-kill the API and the worker in the middle of the run,
restart them, and prove that **all 50 are sent and none twice**.

"Proof" is checked three independent ways by `npm run restart-test -- check <batchId>`:

| Source | What it shows |
|---|---|
| Postgres | 50 rows `SENT`, 50 distinct `messageId` values |
| BullMQ (Redis) | 50 jobs `completed`, none `failed` |
| Ethereal over IMAP | each of the 50 Message-IDs is in the sender mailboxes **exactly once**. This is what the SMTP server really received, so it also catches a duplicate the database could not see |

> On Windows, `kill -9` means `Stop-Process -Force` (or `taskkill /F`). The process gets no
> chance to clean up, exactly like SIGKILL or a power cut.

## Before you start

- [ ] `docker compose up -d` and `docker compose ps` shows 3 healthy containers
- [ ] at least 1 sender seeded (`npm run seed:senders -- 3`)
- [ ] in `backend/`: `npm run build` (the test uses the built files, so each process is one plain `node` PID)

## Steps (PowerShell, in `backend/`)

1. Start the API and the worker, and remember their process ids:
   ```powershell
   $api = Start-Process node -ArgumentList "dist/server.js" -PassThru -NoNewWindow
   $worker = Start-Process node -ArgumentList "dist/worker-entry.js" -PassThru -NoNewWindow
   ```
2. Schedule the run (first email in 15 s, last one about 4 min later):
   ```powershell
   npm run restart-test -- schedule 50 5000 15
   ```
   Copy the printed `batchId`.
3. Wait until about 10 emails are sent (about 1 min: count the "Email sent" lines).
4. **Hard-kill both processes:**
   ```powershell
   Stop-Process -Id $api.Id, $worker.Id -Force
   ```
   - [ ] the worker prints no "shutting down" line (it really was killed, not stopped politely)
5. Optional, makes it harder: restart Redis while everything is down. AOF must bring the delayed jobs back.
   ```powershell
   docker restart rs-redis
   ```
6. Wait about 30 s. Several emails become due while nothing is running.
7. Restart both:
   ```powershell
   $api = Start-Process node -ArgumentList "dist/server.js" -PassThru -NoNewWindow
   $worker = Start-Process node -ArgumentList "dist/worker-entry.js" -PassThru -NoNewWindow
   ```
   - [ ] the API logs `Startup reconcile finished` with its counts
   - [ ] the worker immediately sends the emails that became due during the downtime (overdue delayed jobs run at once), then continues at the 5 s rhythm
8. Wait until the last planned send time has passed, then:
   ```powershell
   npm run restart-test -- check <batchId>
   ```

## Expected result

```
Postgres     total=50 SENT=50 distinctMessageIds=50
BullMQ jobs  completed=50
Ethereal     messages=50 uniqueEmails=50 duplicates=0 notReceived=0
RESULT: PASS (every email sent exactly once)
```

- [ ] no email lost (50 SENT, 50 received)
- [ ] no duplicates (no Message-ID twice in the mailboxes)
- [ ] the run did not restart from scratch: emails sent before the kill were not sent again

## Why it works (for the interview)

- **Jobs survive:** delayed jobs live in Redis with AOF on (`appendonly yes`), not in process memory.
  Killing the API or worker loses nothing. A delayed job still fires at its original time; if that
  time passed during the downtime, it runs as soon as a worker is back.
- **Rows survive:** Postgres is the source of truth for every email's status.
- **No double send:** a job only sends after the single conditional
  `UPDATE … SET status='PROCESSING' WHERE status='SCHEDULED'` succeeds, so an email that is already
  SENT is never sent again, even if its job runs twice.
- **Repair on boot:** the API's startup reconcile re-adds a job for any SCHEDULED row that has none
  (for example after a Redis flush) with the same `jobId`, which is a no-op when the job still exists.

## The one unavoidable window

If the worker is killed **after** the SMTP server accepted an email but **before** the row is marked
SENT, the row stays `PROCESSING`. On restart:

- the job is marked stalled (its 60 s lock expires) and re-run, sees `PROCESSING`, and skips it: **no second send**;
- after `RECONCILE_STALE_PROCESSING_MS` (5 min), reconcile marks the row `FAILED`, "outcome unknown".

So the email is delivered once but may be *recorded* as failed. SMTP offers no way to ask
"did you already get this?", so exactly-once is impossible. We choose at-most-once, because the
rules say never send twice. The window is a few milliseconds per email, so the kill in step 4 almost
never lands in it. To force it on purpose, kill the worker in the middle of a send.

### Optional: see reconcile repair a lost job

While everything is stopped (step 6), delete one waiting job straight from Redis:

```powershell
docker exec rs-redis redis-cli DEL "bull:email-send:<emailId>"; docker exec rs-redis redis-cli ZREM bull:email-send:delayed <emailId>
```

After the restart, the API logs `requeuedMissing: 1` and that email is still sent on time.
