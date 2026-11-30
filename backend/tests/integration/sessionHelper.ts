// Logs a test user in without Google: writes a session into Redis in exactly the format our
// IoRedisSessionStore uses, and signs its id with SESSION_SECRET like express-session does.
// Everything after that (cookie check, Redis lookup, requireAuth) runs the real code.
import { randomUUID } from "node:crypto";
import { sign } from "cookie-signature";
import type { Redis } from "ioredis";
import { env } from "../../src/config/env";
import { SESSION_COOKIE_NAME } from "../../src/modules/auth/session";

export async function loginAs(redis: Redis, userId: string): Promise<{ cookie: string; sid: string }> {
  const sid = randomUUID();
  const maxAgeMs = 60 * 60 * 1000;
  const session = {
    cookie: {
      originalMaxAge: maxAgeMs,
      expires: new Date(Date.now() + maxAgeMs).toISOString(),
      httpOnly: true,
      path: "/",
      sameSite: "lax",
    },
    userId,
  };
  await redis.set(`sess:${sid}`, JSON.stringify(session), "EX", 3600);
  // express-session cookie value = "s:" + id + "." + HMAC signature, URL-encoded.
  return { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(`s:${sign(sid, env.SESSION_SECRET)}`)}`, sid };
}
