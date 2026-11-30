import dotenv from "dotenv";
import { z } from "zod";

// Load backend/.env into process.env. `quiet` stops dotenv from logging on every load.
// Values already set in the real environment win over .env (dotenv never overrides them).
dotenv.config({ quiet: true });

// 32 random bytes written as hex, e.g. from: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
const hex64 = z
  .string()
  .regex(/^[0-9a-f]{64}$/i, "must be exactly 64 hex characters (32 bytes)");

// Numbers arrive from .env as strings, so `z.coerce.number()` converts them before validating.
const positiveInt = z.coerce.number().int().positive();
const nonEmpty = z.string().trim().min(1, "is required");

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: positiveInt.default(4000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  // Max size of a JSON request body. A batch of a few thousand recipients needs more than Express's 100kb default.
  HTTP_BODY_LIMIT: z.string().default("2mb"),
  // Production only: how many reverse proxies sit in front of the API. 1 = Caddy on a server;
  // 2 = an HTTPS tunnel (ngrok) + Caddy. Too low: every visitor looks like the proxy's IP (shared rate
  // limits). Too high: clients could fake their IP with an X-Forwarded-For header.
  TRUST_PROXY_HOPS: positiveInt.max(5).default(1),
  // Reduced to its origin ("http://localhost:5173/" -> "http://localhost:5173"): CORS compares origins
  // exactly, and redirects append paths, so a trailing slash would break both.
  FRONTEND_URL: z.url().transform((url) => new URL(url).origin),

  DATABASE_URL: z.url(),
  // Postgres connections per process. Unset = WORKER_CONCURRENCY + 5, so every parallel job can get a
  // connection. Keep (processes x pool size) under Postgres max_connections (100 by default).
  DB_POOL_SIZE: positiveInt.max(200).optional(),
  REDIS_URL: z.url(),
  ES_URL: z.url(),
  // Name of the search alias. The real index behind it is dated ("emails-<timestamp>"), see esIndex.ts.
  ES_INDEX: z.string().regex(/^[a-z0-9_-]+$/, "lowercase letters, digits, - and _ only").default("emails"),

  SESSION_SECRET: hex64,
  SESSION_MAX_AGE_DAYS: positiveInt.max(90).default(7), // login lasts this long without activity
  ENCRYPTION_KEY: hex64,

  // Scheduler limits: always read from env, never hardcoded.
  WORKER_CONCURRENCY: positiveInt.max(100),
  MIN_DELAY_MS: z.coerce.number().int().min(0),
  MAX_EMAILS_PER_HOUR_PER_SENDER: positiveInt,
  // Length of one rate-limit window. One hour in real use; tests and demos shrink it to see spill-over fast.
  RATE_LIMIT_WINDOW_MS: positiveInt.default(3_600_000),
  // A PROCESSING email untouched for this long is treated as abandoned by a crashed worker.
  RECONCILE_STALE_PROCESSING_MS: positiveInt.default(5 * 60_000),
  MAX_BATCH_SIZE: positiveInt.default(5000), // most recipients accepted in one schedule request
  EMAIL_MAX_ATTEMPTS: positiveInt.max(20).default(5), // BullMQ attempts per email (first try + retries)
  EMAIL_BACKOFF_MS: positiveInt.default(30_000), // first retry delay; doubles each retry (exponential)

  // HTTP abuse limits (per minute, counted in Redis so they hold across API instances).
  AUTH_RATE_LIMIT_PER_MIN: positiveInt.default(30), // /auth/* requests per IP
  ADMIN_LOGIN_FAILURES_PER_MIN: positiveInt.default(10), // wrong Bull Board passwords per IP
  SCHEDULE_RATE_LIMIT_PER_MIN: positiveInt.default(20), // POST /api/emails/schedule per user

  // Google and Slack OAuth are mandatory parts of the assignment.
  GOOGLE_CLIENT_ID: nonEmpty,
  GOOGLE_CLIENT_SECRET: nonEmpty,
  GOOGLE_CALLBACK_URL: z.url(),
  SLACK_CLIENT_ID: nonEmpty,
  SLACK_CLIENT_SECRET: nonEmpty,
  // Slack Web API base. Only changed by the integration tests, which point it at a fake Slack server.
  SLACK_API_URL: z.url().default("https://slack.com/api"),
  // Slack only accepts HTTPS redirects, so locally this is a tunnel URL (ngrok / cloudflared).
  SLACK_REDIRECT_URI: z.url({ protocol: /^https$/, error: "must be an https:// URL (use a tunnel locally)" }),

  BULL_BOARD_USER: nonEmpty,
  BULL_BOARD_PASS: z.string().min(12, "must be at least 12 characters"),
});

export type Env = z.infer<typeof EnvSchema>;

function loadEnv(): Env {
  const result = EnvSchema.safeParse(process.env);
  if (!result.success) {
    // Print only variable names and rule messages, never the values (they may be secrets).
    // console is used on purpose: the logger itself depends on env, so it may not exist yet.
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    console.error(`Invalid environment configuration:\n${problems}`);
    process.exit(1);
  }
  return result.data;
}

// Validated once at startup; the app fails fast instead of crashing later on a missing value.
export const env = loadEnv();
