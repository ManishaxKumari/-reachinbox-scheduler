// Slack OAuth + alerts end to end over HTTP, against real Redis and Postgres and a FAKE Slack server
// (port 4999, see SLACK_API_URL in vitest.integration.config.mts). Real Slack is verified by hand (docs/slack.md).
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import { env } from "../../src/config/env";
import { decrypt } from "../../src/lib/crypto";
import { es } from "../../src/lib/elasticsearch";
import { prisma } from "../../src/lib/prisma";
import { redis } from "../../src/lib/redis";
import { sessionRedis } from "../../src/modules/auth/session";
import { defaultSlackNotifier, type RateLimitAlert } from "../../src/modules/slack/notify";
import { emailQueue, emailQueueConnection } from "../../src/queue/emailQueue";
import { loginAs } from "./sessionHelper";

const FAKE_SLACK_PORT = 4999;
const WEBHOOK_URL = `http://127.0.0.1:${FAKE_SLACK_PORT}/hooks/T1/B1/secret`;

// ── fake Slack ──
const received = { oauthForms: [] as URLSearchParams[], webhookPosts: [] as string[], revokes: [] as string[] };
let webhookMode: "ok" | "gone" = "ok";

function startFakeSlack(): Promise<Server> {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      if (req.url === "/api/oauth.v2.access") {
        const form = new URLSearchParams(body);
        received.oauthForms.push(form);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(
          form.get("code") === "good-code"
            ? { ok: true, access_token: "xoxb-test-token", team: { id: "T1", name: "Test Team" }, incoming_webhook: { url: WEBHOOK_URL, channel: "#alerts", channel_id: "C1" } }
            : { ok: false, error: "invalid_code" },
        ));
      } else if (req.url?.startsWith("/hooks/")) {
        if (webhookMode === "gone") {
          res.statusCode = 404;
          res.end("no_service");
          return;
        }
        received.webhookPosts.push(body);
        res.end("ok");
      } else if (req.url === "/api/auth.revoke") {
        received.revokes.push(req.headers.authorization ?? "");
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ok: true, revoked: true }));
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
  });
  return new Promise((resolve) => server.listen(FAKE_SLACK_PORT, "127.0.0.1", () => resolve(server)));
}

describe("Slack: connect, status, alerts, disconnect", () => {
  let fakeSlack: Server;
  let api: ReturnType<ReturnType<typeof createApp>["listen"]>;
  let baseUrl = "";
  let cookie = "";
  const userId = randomUUID();
  const notify = defaultSlackNotifier(redis);
  const alert = (window: number): RateLimitAlert => ({
    userId, senderId: `sender-${userId}`, senderEmail: "s1@ethereal.email", hourlyLimit: 20, window, resumesAt: new Date(Date.now() + 60_000),
  });

  const get = (path: string, withCookie = true) =>
    fetch(`${baseUrl}${path}`, { headers: withCookie ? { cookie } : {}, redirect: "manual" });

  // Start "Connect Slack" as the logged-in user and return the state from Slack's authorize URL.
  const startConnect = async () => {
    const response = await get("/auth/slack");
    return new URL(response.headers.get("location") ?? "").searchParams.get("state") ?? "";
  };

  beforeAll(async () => {
    expect(env.SLACK_API_URL).toBe(`http://127.0.0.1:${FAKE_SLACK_PORT}/api`);
    fakeSlack = await startFakeSlack();
    api = createApp().listen(0);
    baseUrl = `http://localhost:${(api.address() as AddressInfo).port}`;
    await prisma.user.create({ data: { id: userId, googleId: `slack-${userId}`, email: "s@test.local", name: "Slack Tester" } });
    ({ cookie } = await loginAs(redis, userId));
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => api.close(() => resolve()));
    await new Promise<void>((resolve) => fakeSlack.close(() => resolve()));
    await prisma.user.delete({ where: { id: userId } }); // cascades to the Slack connection
    const keys = await redis.keys(`slack:alert:${userId}:*`);
    if (keys.length) await redis.del(...keys);
    await emailQueue.close();
    await Promise.allSettled([emailQueueConnection.quit(), sessionRedis.quit(), redis.quit(), prisma.$disconnect(), es.close()]);
  });

  it("GET /auth/slack needs a login, then redirects to Slack with scope, redirect URI and a stored one-time state", async () => {
    expect((await get("/auth/slack", false)).status).toBe(401);

    const response = await get("/auth/slack");
    expect(response.status).toBe(302);
    const url = new URL(response.headers.get("location") ?? "");
    expect(url.origin + url.pathname).toBe("https://slack.com/oauth/v2/authorize");
    expect(url.searchParams.get("client_id")).toBe(env.SLACK_CLIENT_ID);
    expect(url.searchParams.get("scope")).toBe("incoming-webhook");
    expect(url.searchParams.get("redirect_uri")).toBe(env.SLACK_REDIRECT_URI);
    const state = url.searchParams.get("state") ?? "";
    expect(state.length).toBeGreaterThanOrEqual(40);
    expect(await redis.get(`slack:oauth-state:${state}`)).toBe(userId);
    expect(await redis.ttl(`slack:oauth-state:${state}`)).toBeLessThanOrEqual(600);
  });

  it("callback: unknown state -> error; user clicked Cancel -> denied (state used up)", async () => {
    expect((await get("/auth/slack/callback?code=good-code&state=AAAAAAAAAAAAAAAAAAAAAAAA", false)).headers.get("location"))
      .toBe(`${env.FRONTEND_URL}/dashboard?slack=error`);

    const state = await startConnect();
    expect((await get(`/auth/slack/callback?error=access_denied&state=${state}`, false)).headers.get("location"))
      .toBe(`${env.FRONTEND_URL}/dashboard?slack=denied`);
    expect(await redis.exists(`slack:oauth-state:${state}`)).toBe(0);
  });

  it("callback: a bad code from Slack -> error, nothing saved", async () => {
    const state = await startConnect();
    expect((await get(`/auth/slack/callback?code=bad-code&state=${state}`, false)).headers.get("location"))
      .toBe(`${env.FRONTEND_URL}/dashboard?slack=error`);
    expect(await prisma.slackConnection.findUnique({ where: { userId } })).toBeNull();
  });

  it("callback (no session cookie, like on the ngrok domain): exchanges the code and stores the connection encrypted", async () => {
    const state = await startConnect();
    const response = await get(`/auth/slack/callback?code=good-code&state=${state}`, false);
    expect(response.headers.get("location")).toBe(`${env.FRONTEND_URL}/dashboard?slack=connected`);

    const form = received.oauthForms.at(-1);
    expect(form?.get("client_id")).toBe(env.SLACK_CLIENT_ID);
    expect(form?.get("redirect_uri")).toBe(env.SLACK_REDIRECT_URI);

    const row = await prisma.slackConnection.findUniqueOrThrow({ where: { userId } });
    expect(row).toMatchObject({ teamId: "T1", teamName: "Test Team", channelId: "C1", channelName: "#alerts", revokedAt: null });
    expect(row.webhookUrlEnc).not.toContain("hooks"); // stored encrypted
    expect(decrypt(row.webhookUrlEnc)).toBe(WEBHOOK_URL);
    expect(row.accessTokenEnc && decrypt(row.accessTokenEnc)).toBe("xoxb-test-token");

    // The same state cannot be used twice.
    expect((await get(`/auth/slack/callback?code=good-code&state=${state}`, false)).headers.get("location"))
      .toBe(`${env.FRONTEND_URL}/dashboard?slack=error`);
  });

  it("GET /api/slack shows the connection", async () => {
    const response = await get("/api/slack");
    expect(await response.json()).toMatchObject({ connected: true, teamName: "Test Team", channelName: "#alerts" });
  });

  it("alerts: 8 simultaneous spills in one window -> exactly one Slack message; next window -> one more", async () => {
    received.webhookPosts.length = 0;
    await Promise.all(Array.from({ length: 8 }, () => notify(alert(1000))));
    expect(received.webhookPosts).toHaveLength(1);
    const message = JSON.parse(received.webhookPosts[0] ?? "{}") as { text: string };
    expect(message.text).toContain("s1@ethereal.email");
    expect(message.text).toContain("20 emails per hour");

    await notify(alert(1001));
    expect(received.webhookPosts).toHaveLength(2);
  });

  it("DELETE /api/slack: marks revoked, revokes the token at Slack, and alerts stop (no crash)", async () => {
    const response = await fetch(`${baseUrl}/api/slack`, { method: "DELETE", headers: { cookie } });
    expect(response.status).toBe(204);
    expect((await prisma.slackConnection.findUniqueOrThrow({ where: { userId } })).revokedAt).not.toBeNull();
    expect(await (await get("/api/slack")).json()).toMatchObject({ connected: false });

    await new Promise((resolve) => setTimeout(resolve, 200)); // token revoke runs in the background
    expect(received.revokes).toContain("Bearer xoxb-test-token");

    received.webhookPosts.length = 0;
    await notify(alert(2000));
    expect(received.webhookPosts).toHaveLength(0);
  });

  it("reconnect works again, and a webhook Slack reports as gone is marked revoked automatically", async () => {
    const state = await startConnect();
    await get(`/auth/slack/callback?code=good-code&state=${state}`, false);
    expect(await (await get("/api/slack")).json()).toMatchObject({ connected: true });

    received.webhookPosts.length = 0;
    await notify(alert(3000));
    expect(received.webhookPosts).toHaveLength(1); // alerts work again right away

    webhookMode = "gone"; // e.g. the app was removed from the workspace
    await notify(alert(3001));
    expect(await (await get("/api/slack")).json()).toMatchObject({ connected: false });
    webhookMode = "ok";
  });
});
