import type { Request } from "express";
import session from "express-session";
import { env } from "../../config/env";
import { createRedisConnection } from "../../lib/redis";
import { IoRedisSessionStore } from "./sessionStore";

declare module "express-session" {
  interface SessionData {
    userId: string; // the only thing we keep in the session; everything else is read from Postgres
  }
}

export const SESSION_COOKIE_NAME = "rs.sid";

// Fail-fast connection: if Redis is down, a request should get an error quickly instead of hanging.
// Exported so the API can close it on shutdown.
export const sessionRedis = createRedisConnection("failFast");

export const sessionCookieOptions = {
  httpOnly: true, // JavaScript in the page cannot read the cookie, so XSS cannot steal the session
  // Lax: sent on normal navigation and same-site requests (localhost:5173 -> localhost:4000 is the
  // same site), but NOT on cross-site POSTs, which blocks CSRF against our POST/DELETE endpoints.
  sameSite: "lax" as const,
  secure: env.NODE_ENV === "production", // HTTPS-only in production; plain http works on localhost
  maxAge: env.SESSION_MAX_AGE_DAYS * 24 * 60 * 60 * 1000,
  path: "/",
};

export const sessionMiddleware = session({
  name: SESSION_COOKIE_NAME, // not the default "connect.sid", which reveals the library
  secret: env.SESSION_SECRET, // signs the cookie, so a session id cannot be forged or edited
  store: new IoRedisSessionStore(sessionRedis),
  resave: false, // don't rewrite unchanged sessions on every request
  saveUninitialized: false, // no cookie and no Redis key until something is stored (login or OAuth state)
  rolling: true, // every request pushes the expiry forward: logout happens after N days of inactivity
  cookie: sessionCookieOptions,
});

// After a successful login: issue a NEW session id, then store the user in it. Reusing the
// pre-login id would allow "session fixation" (an attacker plants an id, then waits for you to log in).
export async function startAuthenticatedSession(req: Request, userId: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    req.session.regenerate((err: unknown) => (err ? reject(err) : resolve()));
  });
  req.session.userId = userId;
  await new Promise<void>((resolve, reject) => {
    req.session.save((err: unknown) => (err ? reject(err) : resolve()));
  });
}

export async function endSession(req: Request): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    req.session.destroy((err: unknown) => (err ? reject(err) : resolve()));
  });
}
