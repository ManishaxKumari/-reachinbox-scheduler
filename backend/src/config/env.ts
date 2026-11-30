import dotenv from "dotenv";
import { z } from "zod";

// Load backend/.env into process.env. `quiet` stops dotenv from logging on every load.
dotenv.config({ quiet: true });

// 32 random bytes written as hex, e.g. from: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
const hex64 = z
  .string()
  .regex(/^[0-9a-f]{64}$/i, "must be exactly 64 hex characters (32 bytes)");

// Numbers arrive from .env as strings, so `z.coerce.number()` converts them before validating.
const positiveInt = z.coerce.number().int().positive();

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: positiveInt.default(4000),
  FRONTEND_URL: z.url(),

  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
  ES_URL: z.url(),

  SESSION_SECRET: hex64,
  ENCRYPTION_KEY: hex64,

  // Scheduler limits: always read from env, never hardcoded.
  WORKER_CONCURRENCY: positiveInt.max(100),
  MIN_DELAY_MS: z.coerce.number().int().min(0),
  MAX_EMAILS_PER_HOUR_PER_SENDER: positiveInt,

  // OAuth is an optional later phase, so these may be empty for now.
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_CALLBACK_URL: z.string().optional(),
  SLACK_CLIENT_ID: z.string().optional(),
  SLACK_CLIENT_SECRET: z.string().optional(),
  SLACK_REDIRECT_URI: z.string().optional(),

  BULL_BOARD_USER: z.string().min(1),
  BULL_BOARD_PASS: z.string().min(12, "must be at least 12 characters"),
});

export type Env = z.infer<typeof EnvSchema>;

function loadEnv(): Env {
  const result = EnvSchema.safeParse(process.env);
  if (!result.success) {
    // Print only variable names and rule messages, never the values (they may be secrets).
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
