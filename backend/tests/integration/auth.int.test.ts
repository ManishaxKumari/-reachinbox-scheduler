// Auth end to end over HTTP against the real Redis (sessions) and Postgres (users).
// Google itself cannot be called from a test, so the flow is checked up to the redirect to Google and
// from the callback's state check onwards; a real login is verified by hand (docs/google-oauth.md).
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import { env } from "../../src/config/env";
import { es } from "../../src/lib/elasticsearch";
import { prisma } from "../../src/lib/prisma";
import { redis } from "../../src/lib/redis";
import { upsertGoogleUser } from "../../src/modules/auth/google";
import { sessionRedis } from "../../src/modules/auth/session";
import { PRE_LOGIN_TTL_SECONDS } from "../../src/modules/auth/sessionStore";
import { emailQueue, emailQueueConnection } from "../../src/queue/emailQueue";
import { loginAs } from "./sessionHelper";

describe("Google login, sessions, /api/me, logout, CORS", () => {
  let baseUrl = "";
  let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
  const googleId = `g-${randomUUID()}`;
  let userId = "";

  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, { headers, redirect: "manual" });

  beforeAll(async () => {
    server = createApp().listen(0);
    baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.user.deleteMany({ where: { googleId } });
    await emailQueue.close();
    await Promise.allSettled([emailQueueConnection.quit(), sessionRedis.quit(), redis.quit(), prisma.$disconnect(), es.close()]);
  });

  it("upserts the Google user: created once, refreshed on the next login", async () => {
    const first = await upsertGoogleUser({ googleId, email: "ada@example.com", name: "Ada", avatarUrl: null });
    const second = await upsertGoogleUser({ googleId, email: "ada@new.example.com", name: "Ada L.", avatarUrl: "https://x/a.png" });
    expect(second.id).toBe(first.id);
    const row = await prisma.user.findUniqueOrThrow({ where: { googleId } });
    expect(row).toMatchObject({ email: "ada@new.example.com", name: "Ada L.", avatarUrl: "https://x/a.png" });
    userId = row.id;
  });

  it("GET /api/me without a session: 401 and no cookie is created", async () => {
    const response = await get("/api/me");
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("GET /auth/google redirects to Google with our client id, callback, scopes and a random state", async () => {
    const response = await get("/auth/google");
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.origin + location.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(location.searchParams.get("client_id")).toBe(env.GOOGLE_CLIENT_ID);
    expect(location.searchParams.get("redirect_uri")).toBe(env.GOOGLE_CALLBACK_URL);
    expect(location.searchParams.get("scope")).toBe("profile email");
    expect(location.searchParams.get("prompt")).toBe("select_account");
    expect(location.searchParams.get("state")?.length).toBeGreaterThanOrEqual(16);

    // The state is kept server-side in a new session; the cookie is httpOnly, SameSite=Lax, not Secure on http.
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^rs\.sid=/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).not.toContain("Secure");

    // Not logged in yet: the server-side session (only the OAuth state) lives 10 minutes, not 7 days.
    const sid = decodeURIComponent(cookie.split(";")[0]?.split("=")[1] ?? "").slice(2).split(".")[0] ?? "";
    const ttl = await redis.ttl(`sess:${sid}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(PRE_LOGIN_TTL_SECONDS);
  });

  it("the callback rejects a wrong or missing state (CSRF) and sends the user back to the login page", async () => {
    const start = await get("/auth/google");
    const cookie = (start.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const wrongState = await get("/auth/google/callback?code=fake&state=not-the-real-state", { cookie });
    expect(wrongState.status).toBe(302);
    expect(wrongState.headers.get("location")).toBe(`${env.FRONTEND_URL}/login?error=google`);

    const noSession = await get("/auth/google/callback?code=fake&state=whatever");
    expect(noSession.headers.get("location")).toBe(`${env.FRONTEND_URL}/login?error=google`);
  });

  it("with a session: /api/me returns name, email and avatar", async () => {
    const { cookie } = await loginAs(redis, userId);
    const response = await get("/api/me", { cookie });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: userId, name: "Ada L.", email: "ada@new.example.com", avatarUrl: "https://x/a.png" });
  });

  it("a forged or tampered cookie is rejected", async () => {
    const { cookie } = await loginAs(redis, userId);
    const tampered = cookie.slice(0, -1) + (cookie.endsWith("A") ? "B" : "A"); // change one signature character
    expect((await get("/api/me", { cookie: tampered })).status).toBe(401);
    expect((await get("/api/me", { cookie: `rs.sid=${encodeURIComponent("s:made-up-id.bad-signature")}` })).status).toBe(401);
  });

  it("protects the email API too", async () => {
    expect((await get("/api/emails/search?q=x")).status).toBe(401);
    const post = await fetch(`${baseUrl}/api/emails/schedule`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(post.status).toBe(401);
  });

  it("POST /auth/logout deletes the session in Redis and clears the cookie", async () => {
    const { cookie, sid } = await loginAs(redis, userId);
    expect(await redis.exists(`sess:${sid}`)).toBe(1);

    const response = await fetch(`${baseUrl}/auth/logout`, { method: "POST", headers: { cookie } });
    expect(response.status).toBe(204);
    expect(response.headers.get("set-cookie")).toMatch(/^rs\.sid=;.*Expires=Thu, 01 Jan 1970/);
    expect(await redis.exists(`sess:${sid}`)).toBe(0);
    expect((await get("/api/me", { cookie })).status).toBe(401); // the old cookie is now useless
  });

  it("a session whose user was deleted gets 401 (not a 500) and the orphaned session is removed", async () => {
    const ghost = await prisma.user.create({ data: { googleId: `ghost-${randomUUID()}`, email: "g@t.local", name: "Ghost" } });
    const { cookie, sid } = await loginAs(redis, ghost.id);
    await prisma.user.delete({ where: { id: ghost.id } });

    expect((await get("/api/emails?status=scheduled", { cookie })).status).toBe(401);
    expect(await redis.exists(`sess:${sid}`)).toBe(0);
  });

  it("sends security headers on the API (helmet), but not on Bull Board (its UI needs inline scripts)", async () => {
    const api = await get("/api/me");
    expect(api.headers.get("x-content-type-options")).toBe("nosniff");
    expect(api.headers.get("content-security-policy")).toContain("default-src 'self'");
    const board = await get("/admin/queues");
    expect(board.headers.get("content-security-policy")).toBeNull();
  });

  it("CORS: allows the frontend origin with credentials, nobody else", async () => {
    const preflight = (origin: string) =>
      fetch(`${baseUrl}/api/me`, {
        method: "OPTIONS",
        headers: { origin, "access-control-request-method": "GET" },
      });
    const ours = await preflight(env.FRONTEND_URL);
    expect(ours.headers.get("access-control-allow-origin")).toBe(env.FRONTEND_URL);
    expect(ours.headers.get("access-control-allow-credentials")).toBe("true");

    const evil = await preflight("https://evil.example");
    expect(evil.headers.get("access-control-allow-origin")).not.toBe("https://evil.example");
  });
});
