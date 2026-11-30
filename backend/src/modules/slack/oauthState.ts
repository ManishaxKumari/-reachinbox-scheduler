import { randomBytes } from "node:crypto";
import type { Redis } from "ioredis";

// The OAuth `state` for "Connect Slack". Slack only redirects to HTTPS, so locally the callback
// arrives at the ngrok tunnel domain, where the browser does NOT send our localhost session cookie.
// So the state lives in Redis instead of the session: state -> userId, for 10 minutes, usable once.
// An attacker can't guess it (32 random bytes) and can't reuse a captured one (GETDEL deletes on read).

const STATE_TTL_SECONDS = 10 * 60;
const key = (state: string) => `slack:oauth-state:${state}`;

export async function createOAuthState(redis: Redis, userId: string): Promise<string> {
  const state = randomBytes(32).toString("base64url");
  await redis.set(key(state), userId, "EX", STATE_TTL_SECONDS);
  return state;
}

// Who may finish a Slack connect? The user who started it (the state says who that is). If the callback
// carries a session, it must be that same user. In production the API and the callback share one HTTPS
// domain, so the session cookie MUST be there: without that check, an attacker could start a connect
// flow and trick someone else into finishing it (login CSRF). Locally the callback arrives through
// the ngrok domain, where the localhost cookie can't exist, so it is optional there (documented trade-off).
export function callbackUserProblem(nodeEnv: string, sessionUserId: string | undefined, stateUserId: string): string | null {
  if (sessionUserId && sessionUserId !== stateUserId) return "the state belongs to a different user than the session";
  if (nodeEnv === "production" && !sessionUserId) return "no session on the callback (required in production)";
  return null;
}

// Returns the user who started the flow, or null if the state is unknown, expired or already used.
export async function consumeOAuthState(redis: Redis, state: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(state)) return null; // don't even touch Redis for junk input
  return redis.getdel(key(state));
}
