// HTTP rate limits against the REAL Redis, on a tiny app so the numbers are exact.
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLimiter } from "../../src/lib/httpRateLimit";
import { redis } from "../../src/lib/redis";

describe("createLimiter (Redis-backed HTTP rate limits)", () => {
  let baseUrl = "";
  let server: ReturnType<express.Express["listen"]>;
  const name = `test-${randomUUID()}`;

  beforeAll(() => {
    const app = express();
    app.get("/limited", createLimiter({ name: `${name}-all`, perMinute: 3, redis }), (_req, res) => {
      res.send("ok");
    });
    // Only failures count, like wrong Bull Board passwords.
    app.get("/login", createLimiter({ name: `${name}-fail`, perMinute: 2, countOnlyFailures: true, redis }), (req, res) => {
      res.status(req.query.password === "right" ? 200 : 401).send("");
    });
    server = app.listen(0);
    baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const keys = await redis.keys(`http-rl:*${name}*`);
    if (keys.length) await redis.del(...keys);
    await redis.quit();
  });

  it("allows `perMinute` requests, then answers 429 with our error shape and RateLimit headers", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await fetch(`${baseUrl}/limited`)).status);
    expect(statuses).toEqual([200, 200, 200, 429]);

    const blocked = await fetch(`${baseUrl}/limited`);
    expect(await blocked.json()).toEqual({ error: { code: "RATE_LIMITED", message: "Too many requests. Please wait a minute and try again." } });
    expect(blocked.headers.get("ratelimit-policy") ?? blocked.headers.get("ratelimit")).toBeTruthy();
  });

  it("countOnlyFailures: successful logins don't use up the allowance, wrong passwords do", async () => {
    for (let i = 0; i < 5; i++) expect((await fetch(`${baseUrl}/login?password=right`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/login?password=wrong`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/login?password=wrong`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/login?password=wrong`)).status).toBe(429); // third failure in a minute
  });
});
