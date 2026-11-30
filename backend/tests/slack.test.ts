import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { buildLimitMessage, createSlackNotifier, type RateLimitAlert, type SlackNotifierDeps } from "../src/modules/slack/notify";
import { isWebhookGone, SlackApiError } from "../src/modules/slack/slackApi";

const alert: RateLimitAlert = {
  userId: "u1",
  senderId: "s1",
  senderEmail: "s1@ethereal.email",
  hourlyLimit: 20,
  window: 490_000,
  resumesAt: new Date("2026-12-01T11:00:00.000Z"),
};

describe("buildLimitMessage", () => {
  it("names the sender, the limit and when sending resumes (in the reader's time zone)", () => {
    const { text } = buildLimitMessage(alert);
    expect(text).toContain("`s1@ethereal.email`");
    expect(text).toContain("20 emails per hour");
    expect(text).toContain("nothing is dropped");
    expect(text).toContain(`<!date^${Date.parse("2026-12-01T11:00:00.000Z") / 1000}^{time} on {date_short}|2026-12-01T11:00:00.000Z>`);
  });

  it("escapes Slack markup characters", () => {
    expect(buildLimitMessage({ ...alert, senderEmail: "a<b>&c" }).text).toContain("a&lt;b&gt;&amp;c");
  });
});

describe("isWebhookGone", () => {
  it.each([
    [new SlackApiError("no_service", 404), true],
    [new SlackApiError("channel_is_archived", 410), true],
    [new SlackApiError("rate_limited", 429), false],
    [new SlackApiError("internal_error", 500), false],
    [new Error("network"), false],
  ])("%s -> %s", (err, expected) => {
    expect(isWebhookGone(err)).toBe(expected);
  });
});

// Fakes: an in-memory "Redis" with real NX semantics, and recorded webhook posts.
function setup(options: { connected?: boolean; postError?: unknown } = {}) {
  const keys = new Map<string, string>();
  const redis = {
    set: vi.fn(async (key: string, value: string, ..._rest: unknown[]) => {
      if (keys.has(key)) return null;
      keys.set(key, value);
      return "OK" as const;
    }),
    del: vi.fn(async (key: string) => (keys.delete(key) ? 1 : 0)),
  };
  const deps = {
    findActiveWebhook: vi.fn(async () => (options.connected === false ? null : { webhookUrl: "https://hooks.slack.test/T1" })),
    markWebhookGone: vi.fn(async (_userId: string) => {}),
    postWebhookMessage: options.postError
      ? vi.fn(async () => {
          throw options.postError;
        })
      : vi.fn(async (_url: string, _msg: { text: string }) => {}),
    redis: redis as unknown as SlackNotifierDeps["redis"],
    dedupeTtlSeconds: 3600,
    logger: pino({ level: "silent" }),
  };
  return { deps, keys, notify: createSlackNotifier(deps) };
}

describe("notifySlackOnce", () => {
  it("skips silently when the user has no active Slack connection", async () => {
    const { deps, keys, notify } = setup({ connected: false });
    await notify(alert);
    expect(deps.postWebhookMessage).not.toHaveBeenCalled();
    expect(keys.size).toBe(0); // nothing reserved
  });

  it("posts once per user, sender and window, however many jobs spill at the same moment", async () => {
    const { deps, notify } = setup();
    await Promise.all(Array.from({ length: 10 }, () => notify(alert)));
    expect(deps.postWebhookMessage).toHaveBeenCalledOnce();
    expect(deps.postWebhookMessage).toHaveBeenCalledWith("https://hooks.slack.test/T1", buildLimitMessage(alert));

    await notify({ ...alert, window: alert.window + 1 }); // next window: alert again
    await notify({ ...alert, senderId: "s2", senderEmail: "s2@x" }); // other sender: alert
    expect(deps.postWebhookMessage).toHaveBeenCalledTimes(3);
  });

  it("never throws; a failed post releases the key so the next spill can retry", async () => {
    const { deps, keys, notify } = setup({ postError: new SlackApiError("internal_error", 500) });
    await expect(notify(alert)).resolves.toBeUndefined();
    expect(keys.size).toBe(0);
    expect(deps.markWebhookGone).not.toHaveBeenCalled();
  });

  it("marks the connection revoked when Slack says the webhook is gone", async () => {
    const { deps, notify } = setup({ postError: new SlackApiError("no_service", 404) });
    await notify(alert);
    expect(deps.markWebhookGone).toHaveBeenCalledWith("u1");
  });

  it("swallows database errors too", async () => {
    const { deps, notify } = setup();
    deps.findActiveWebhook.mockRejectedValueOnce(new Error("db down"));
    await expect(notify(alert)).resolves.toBeUndefined();
  });
});
