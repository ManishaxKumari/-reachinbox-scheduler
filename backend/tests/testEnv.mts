// Fixed fake env shared by the unit and integration test configs: results never depend on someone's
// real .env, and no real secrets are used. dotenv never overrides variables that are already set,
// so these win over backend/.env. REDIS_URL points at the local docker-compose Redis.
// Integration tests use their own database on the docker-compose Postgres (local dev credentials,
// not a secret), so they never touch the dev data in "scheduler".
export const TEST_DATABASE_URL = "postgresql://reachinbox:reachinbox@localhost:5432/scheduler_test";

export const testEnv: Record<string, string> = {
  NODE_ENV: "test",
  LOG_LEVEL: "fatal",
  FRONTEND_URL: "http://localhost:5173",
  DATABASE_URL: "postgresql://test:test@localhost:5432/test",
  REDIS_URL: "redis://localhost:6379",
  ES_URL: "http://localhost:9200",
  SESSION_SECRET: "a".repeat(64),
  ENCRYPTION_KEY: "b".repeat(64),
  WORKER_CONCURRENCY: "5",
  MIN_DELAY_MS: "2000",
  MAX_EMAILS_PER_HOUR_PER_SENDER: "200",
  GOOGLE_CLIENT_ID: "test-google-id",
  GOOGLE_CLIENT_SECRET: "test-google-secret",
  GOOGLE_CALLBACK_URL: "http://localhost:4000/auth/google/callback",
  SLACK_CLIENT_ID: "test-slack-id",
  SLACK_CLIENT_SECRET: "test-slack-secret",
  SLACK_REDIRECT_URI: "https://example.test/auth/slack/callback",
  BULL_BOARD_USER: "admin",
  BULL_BOARD_PASS: "test-password-123",
};
