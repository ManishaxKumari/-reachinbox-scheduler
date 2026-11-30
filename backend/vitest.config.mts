import { defineConfig } from "vitest/config";
import { testEnv } from "./tests/testEnv.mjs";

// Unit tests: no Docker needed. Integration tests run separately (npm run test:integration).
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/integration/**", "node_modules/**"],
    env: testEnv,
  },
});
