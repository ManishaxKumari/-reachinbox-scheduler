import { describe, expect, it } from "vitest";
import { DB_POOL_SIZE, withPoolSize } from "../src/lib/prisma";

describe("withPoolSize", () => {
  it("adds connection_limit when the URL has none", () => {
    expect(withPoolSize("postgresql://u:p@localhost:5432/db", 10)).toBe("postgresql://u:p@localhost:5432/db?connection_limit=10");
  });

  it("keeps other parameters, and never overrides an explicit connection_limit", () => {
    expect(withPoolSize("postgresql://u:p@h:5432/db?schema=public", 8)).toBe("postgresql://u:p@h:5432/db?schema=public&connection_limit=8");
    expect(withPoolSize("postgresql://u:p@h:5432/db?connection_limit=3", 8)).toBe("postgresql://u:p@h:5432/db?connection_limit=3");
  });

  it("defaults the pool to WORKER_CONCURRENCY + 5 (test env: 5 + 5)", () => {
    expect(DB_POOL_SIZE).toBe(10);
  });
});
