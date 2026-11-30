# Slack: connect a workspace and get a live "rate limit hit" alert

## How it works

```
(logged in on localhost) GET http://localhost:4000/auth/slack
   API: random state -> Redis "slack:oauth-state:<state>" = userId (10 min, one use)
   302 https://slack.com/oauth/v2/authorize?client_id&scope=incoming-webhook&redirect_uri=<ngrok>/auth/slack/callback&state
Slack: user picks a workspace + channel, clicks Allow
   302 https://<tunnel>.ngrok-free.dev/auth/slack/callback?code&state   (through ngrok to localhost:4000)
   API: GETDEL state -> userId (wrong/expired/reused -> ?slack=error)
        POST slack.com/api/oauth.v2.access (code -> token + incoming webhook URL)
        save team, channel, webhook URL + token ENCRYPTED, revokedAt = null
   302 http://localhost:5173/dashboard?slack=connected
Worker, when a sender's hourly window is full (spill):
   notifySlackOnce: active connection? -> SET NX slack:alert:<user>:<sender>:<window> EX 3600 -> POST webhook
   one message per user, per sender, per window; never throws, never delays or fails the email job
DELETE /api/slack -> revokedAt = now (alerts stop at once) + auth.revoke at Slack (best effort)
```

Why the state is in **Redis, not the session**: Slack only redirects to HTTPS, so the callback reaches the
ngrok domain, where the browser does not send the `localhost` session cookie. A one-time random state
stored server-side identifies the user instead. When the callback does carry a session (same domain in
production), it must belong to the same user.

## 1. Create the Slack app (once)

https://api.slack.com/apps → **Create New App** → **From scratch** → name `ReachInbox Scheduler`, pick your workspace.

- **OAuth & Permissions**
  - **Redirect URLs** → Add: `https://<your-domain>.ngrok-free.dev/auth/slack/callback` → **Save URLs**
  - **Scopes → Bot Token Scopes** → Add: **`incoming-webhook`** (the only scope: post into one chosen channel)
- **Basic Information → App Credentials**: copy **Client ID** and **Client Secret** into `backend/.env`:
  ```
  SLACK_CLIENT_ID=<client id>
  SLACK_CLIENT_SECRET=<client secret>
  SLACK_REDIRECT_URI=https://<your-domain>.ngrok-free.dev/auth/slack/callback
  ```
  `SLACK_REDIRECT_URI` must match the Redirect URL above character for character. The API refuses to start if it isn't `https://`.

## 2. Run ngrok (HTTPS tunnel to the API)

1. Sign up at ngrok.com, install it, then `ngrok config add-authtoken <your token>` (once).
2. ngrok dashboard → **Domains**: your free static domain (`<something>.ngrok-free.dev`). Using it means the
   URL never changes, so the Slack app and `.env` stay valid.
3. Start the tunnel to the API port:
   ```powershell
   ngrok http --url=<your-domain>.ngrok-free.dev 4000
   ```
   Only Slack's redirect uses the tunnel. You keep using the app on `http://localhost:4000` / `:5173`.

## 3. Verify a real message arrives

In `backend/`, each in its own terminal:

```powershell
npm run dev
```
```powershell
$env:RATE_LIMIT_WINDOW_MS="60000"; $env:MAX_EMAILS_PER_HOUR_PER_SENDER="1"; npm run worker:dev
```
(1 email per sender per minute, so the limit is hit right away.)

1. **Log in**: open `http://localhost:4000/auth/google` (use `localhost`, not 127.0.0.1).
2. **Connect Slack**: open `http://localhost:4000/auth/slack`, choose the workspace and a channel, click **Allow**.
   On the free plan ngrok shows "You are about to visit…": click **Visit Site**. You end up on
   `localhost:5173/dashboard?slack=connected` (that page can't load until the frontend exists; that's fine).
3. Check: `http://localhost:4000/api/slack` → `{"connected":true,"teamName":…,"channelName":"#…"}`.
4. **Hit the limit**: on the `localhost:4000/api/slack` tab, open the DevTools console and run:
   ```js
   await fetch("/api/emails/schedule", { method: "POST", headers: { "content-type": "application/json" },
     body: JSON.stringify({ subject: "Slack test", body: "<p>hi</p>", recipients: ["a@example.com","b@example.com","c@example.com","d@example.com","e@example.com"],
       startAt: new Date().toISOString(), delayMs: 0, hourlyLimit: 100 }) }).then(r => r.json())
   ```
   5 emails over 3 senders with a cap of 1: 3 are sent, 2 spill to the next minute.
   - [ ] Within seconds, Slack shows **"Hourly sending limit reached for `…@ethereal.email` (1 emails per hour)… Sending resumes at …"**
     (one message per sender that hit the cap, so 2 here; never one per email).
   - [ ] About a minute later the 2 spilled emails are sent. Nothing failed.
5. **Disconnect**: `await fetch("/api/slack", { method: "DELETE" })` → 204, and `/api/slack` shows `connected:false`.
   Repeat step 4: emails still spill and send, the worker logs no errors, and **no Slack message**.
6. **Reconnect**: open `/auth/slack` again, then repeat step 4: messages come back immediately (no restart).
7. Optional: in Slack, remove the app from the workspace and repeat step 4. The webhook answers `no_service`,
   and the connection is marked revoked automatically (`/api/slack` → `connected:false`).

| Lands on | Cause |
|---|---|
| `?slack=error` | state unknown/expired (>10 min) or reused, or Slack rejected the code (e.g. redirect URI mismatch) |
| `?slack=denied` | Cancel was clicked on Slack's page |
| Slack error page "redirect_uri did not match" | `SLACK_REDIRECT_URI` ≠ the Redirect URL in the Slack app |
| ngrok "endpoint offline" | ngrok isn't running, or it runs on a different domain/port |
