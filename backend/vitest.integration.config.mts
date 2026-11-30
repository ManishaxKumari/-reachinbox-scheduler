import { defineConfig } from "vitest/config";
import { TEST_DATABASE_URL, testEnv } from "./tests/testEnv.mjs";

// Integration tests talk to the real Redis and Postgres from docker-compose (run `docker compose up -d` first).
export default defineConfig({
  test: {
    include: ["tests/integration/**/*.int.test.ts"],
    // Own database and own search alias, so integration tests never touch dev data.
    // Fake Slack server on port 4999 (see tests/integration/slack.int.test.ts).
    env: { ...testEnv, DATABASE_URL: TEST_DATABASE_URL, ES_INDEX: "emails-inttest", SLACK_API_URL: "http://127.0.0.1:4999/api" },
    globalSetup: ["tests/integration/globalSetup.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false, // they share one Redis; run them one file at a time
  },
});
