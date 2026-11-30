import session, { type SessionData } from "express-session";
import type { Redis } from "ioredis";

// express-session store on our existing ioredis client. (connect-redis v8+ only supports the
// node-redis client; a second Redis library just for sessions is not worth it.)
// Each session is one Redis key "sess:<id>" holding JSON, with a TTL matching the cookie's expiry,
// so Redis deletes expired sessions by itself and they survive API restarts.

const DEFAULT_TTL_SECONDS = 24 * 60 * 60; // only used if a session somehow has no cookie expiry
// A session with no user yet only holds the OAuth `state` while the user is on Google's page.
// Keep it briefly, so abandoned logins (or bots hitting /auth/google) don't fill Redis for days.
export const PRE_LOGIN_TTL_SECONDS = 10 * 60;

function isSessionData(value: unknown): value is SessionData {
  return typeof value === "object" && value !== null && "cookie" in value;
}

export class IoRedisSessionStore extends session.Store {
  constructor(
    private readonly client: Redis,
    private readonly prefix = "sess:",
  ) {
    super();
  }

  private key(sid: string): string {
    return `${this.prefix}${sid}`;
  }

  // Logged in: seconds until the cookie expires, so the Redis key and the cookie die together.
  // Not logged in yet: a short TTL (see PRE_LOGIN_TTL_SECONDS).
  private ttlSeconds(sess: SessionData): number {
    const expires = sess.cookie?.expires;
    const untilCookieExpiry = expires
      ? Math.max(1, Math.ceil((new Date(expires).getTime() - Date.now()) / 1000))
      : DEFAULT_TTL_SECONDS;
    return sess.userId ? untilCookieExpiry : Math.min(untilCookieExpiry, PRE_LOGIN_TTL_SECONDS);
  }

  override get(sid: string, callback: (err: unknown, session?: SessionData | null) => void): void {
    this.client.get(this.key(sid)).then(
      (raw) => {
        if (raw === null) return callback(null, null); // no such session (expired or logged out)
        const data: unknown = JSON.parse(raw);
        callback(null, isSessionData(data) ? data : null);
      },
      (err: unknown) => callback(err),
    );
  }

  override set(sid: string, sess: SessionData, callback?: (err?: unknown) => void): void {
    this.client.set(this.key(sid), JSON.stringify(sess), "EX", this.ttlSeconds(sess)).then(
      () => callback?.(),
      (err: unknown) => callback?.(err),
    );
  }

  override destroy(sid: string, callback?: (err?: unknown) => void): void {
    this.client.del(this.key(sid)).then(
      () => callback?.(),
      (err: unknown) => callback?.(err),
    );
  }

  // Called on requests that don't change the session, to extend its life (rolling expiry).
  override touch(sid: string, sess: SessionData, callback?: () => void): void {
    this.client.expire(this.key(sid), this.ttlSeconds(sess)).then(
      () => callback?.(),
      () => callback?.(), // failing to extend is harmless: the session just expires on time
    );
  }
}
