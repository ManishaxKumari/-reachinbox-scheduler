# Google OAuth login: setup and manual check

## How the login works

```
Browser ──GET /auth/google──────────────► API: new session with a random `state` (Redis, 10 min)
        ◄─302 accounts.google.com?client_id&redirect_uri&scope=profile email&state──
Google: user picks an account, agrees
Browser ──GET /auth/google/callback?code&state► API (Passport): state must match the session (CSRF check),
                                                exchange code for tokens, fetch profile
                                                upsert users row by google_id (name, email, avatar)
                                                NEW session id (prevents session fixation) with userId, 7 days
        ◄─302 FRONTEND_URL/dashboard + Set-Cookie rs.sid (HttpOnly, SameSite=Lax, Secure in production)
React   ──GET /api/me (credentials: include)► { id, name, email, avatarUrl }
React   ──POST /auth/logout─────────────────► session deleted in Redis, cookie cleared, 204
```

Every `/api/*` route uses `requireAuth`: no valid session means 401. The browser only holds a signed
session id; the session itself (just `userId`) is in Redis, so logins survive API restarts.
Google's access and refresh tokens are not stored, because login is all we use Google for.

## Google Cloud console settings (exact)

Console: https://console.cloud.google.com → pick or create a project.

1. **Google Auth Platform → Branding** (older consoles: "OAuth consent screen")
   - App name: `ReachInbox Scheduler`
   - User support email: your email
   - Developer contact email: your email
   - Authorized domains: leave empty for localhost
2. **Audience**
   - User type: **External**
   - Publishing status: **Testing**
   - **Test users: add every Google account that will log in**, including your own and the reviewers'.
     In Testing mode anyone else gets "Access blocked / access_denied".
     (Alternative: *Publish app*. `profile` and `email` are non-sensitive scopes, so Google does not
     require verification for them.)
3. **Data Access → Add scopes**: `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`
   (non-sensitive). These match `scope: ["profile", "email"]` in `src/modules/auth/routes.ts`.
4. **Clients → Create client**
   - Application type: **Web application**
   - Name: `reachinbox-local`
   - Authorized JavaScript origins: not needed (the code exchange happens on the server).
     Adding `http://localhost:5173` does no harm.
   - **Authorized redirect URIs: `http://localhost:4000/auth/google/callback`**
     It must match `GOOGLE_CALLBACK_URL` character for character: http vs https, `localhost` vs
     `127.0.0.1`, the port and the path all count. No trailing slash.
5. Copy the Client ID and Client secret into `backend/.env` (never into git):
   ```
   GOOGLE_CLIENT_ID=<client id>.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=<client secret>
   GOOGLE_CALLBACK_URL=http://localhost:4000/auth/google/callback
   FRONTEND_URL=http://localhost:5173
   ```

For a deployed version, add `https://<api-domain>/auth/google/callback` as a second redirect URI and
set `NODE_ENV=production`, which makes the cookie `Secure` and trusts the HTTPS proxy.

## Manual check (until the React app exists)

1. `cd backend; npm run dev`
2. In the browser open **http://localhost:4000/auth/google** and choose your (test-user) account.
3. You land on `http://localhost:5173/dashboard`. Until the frontend exists that page "can't be reached".
   That's expected: the login already happened.
4. Open **http://localhost:4000/api/me**. You should see `{"id":…,"name":…,"email":…,"avatarUrl":…}`.
5. DevTools → Application → Cookies → `http://localhost:4000`: `rs.sid` with **HttpOnly** ✓ and **SameSite Lax**.
6. The session is in Redis:
   ```powershell
   docker exec rs-redis redis-cli --scan --pattern "sess:*"
   ```
7. Log out: on the `localhost:4000/api/me` tab, open the DevTools console and run
   `await fetch("/auth/logout", { method: "POST" })`. Reload `/api/me`: it now shows **401**.
8. Prisma Studio → `users`: one row with your `googleId`, name, email and avatar URL. Logging in again updates it.

| Error on Google's page | Cause |
|---|---|
| `redirect_uri_mismatch` | the redirect URI in the console ≠ `GOOGLE_CALLBACK_URL` |
| `access_denied` / "Access blocked" | the account is not in **Test users** |
| `invalid_client` | wrong client id or secret in `.env` |
| back on `/login?error=google` | `state` mismatch (e.g. the 10-minute window expired) or no email on the profile |
