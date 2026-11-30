import { z } from "zod";
import { env } from "../../config/env";

// Thin client for the three Slack calls we need. Slack's Web API answers HTTP 200 with
// { ok: false, error: "..." } for most failures, so every reply is parsed and checked.

const SLACK_TIMEOUT_MS = 5_000; // a slow Slack must never hold up a request or a worker for long

export class SlackApiError extends Error {
  constructor(
    public readonly code: string, // Slack's error code, e.g. "invalid_code", "no_service"
    public readonly httpStatus: number,
  ) {
    super(`Slack API error: ${code}`);
    this.name = "SlackApiError";
  }
}

// What oauth.v2.access returns for an app installed with the `incoming-webhook` scope.
const oauthAccessSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    access_token: z.string().min(1),
    team: z.object({ id: z.string(), name: z.string().optional() }),
    incoming_webhook: z.object({
      url: z.url(), // the secret URL that posts into the chosen channel
      channel: z.string().optional(), // e.g. "#alerts"
      channel_id: z.string().optional(),
    }),
  }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);

export type SlackInstallation = {
  accessToken: string;
  teamId: string;
  teamName: string | null;
  webhookUrl: string;
  channelId: string | null;
  channelName: string | null;
};

// Step 2 of OAuth: trade the one-time `code` from the callback for the installation details.
export async function exchangeCode(code: string): Promise<SlackInstallation> {
  const response = await fetch(`${env.SLACK_API_URL}/oauth.v2.access`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.SLACK_CLIENT_ID,
      client_secret: env.SLACK_CLIENT_SECRET,
      code,
      redirect_uri: env.SLACK_REDIRECT_URI, // must equal the one used in the authorize step
    }),
    signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
  });
  const parsed = oauthAccessSchema.safeParse(await response.json());
  if (!parsed.success) throw new SlackApiError("unexpected_response", response.status);
  if (!parsed.data.ok) throw new SlackApiError(parsed.data.error, response.status);
  const data = parsed.data;
  return {
    accessToken: data.access_token,
    teamId: data.team.id,
    teamName: data.team.name ?? null,
    webhookUrl: data.incoming_webhook.url,
    channelId: data.incoming_webhook.channel_id ?? null,
    channelName: data.incoming_webhook.channel ?? null,
  };
}

// Incoming webhooks answer with plain text: "ok" on success, an error code otherwise
// (e.g. 404 "no_service" when the app was removed, 410 "channel_is_archived").
export async function postWebhookMessage(webhookUrl: string, message: { text: string; blocks?: unknown[] }): Promise<void> {
  const response = await fetch(webhookUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
  });
  if (!response.ok) throw new SlackApiError((await response.text()).trim() || "webhook_failed", response.status);
}

// Codes meaning the webhook is gone for good (app uninstalled, channel deleted/archived): stop using it.
const WEBHOOK_GONE_CODES = new Set(["no_service", "no_team", "team_disabled", "channel_not_found", "channel_is_archived", "invalid_token", "action_prohibited"]);

export function isWebhookGone(err: unknown): boolean {
  return err instanceof SlackApiError && (WEBHOOK_GONE_CODES.has(err.code) || err.httpStatus === 404 || err.httpStatus === 410);
}

// Best effort on disconnect: tell Slack to invalidate the token. Failure is fine: we stop using it anyway.
export async function revokeToken(accessToken: string): Promise<void> {
  await fetch(`${env.SLACK_API_URL}/auth.revoke`, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
  });
}
