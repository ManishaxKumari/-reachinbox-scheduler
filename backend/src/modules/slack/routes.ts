import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env";
import { logger } from "../../lib/logger";
import { requireAuth, getUserId } from "../auth/requireAuth";
import { sessionRedis } from "../auth/session";
import { getSlackStatus, revokeConnection, saveConnection, type SlackStatus } from "./connection";
import { callbackUserProblem, consumeOAuthState, createOAuthState } from "./oauthState";
import { exchangeCode, revokeToken } from "./slackApi";

const SLACK_AUTHORIZE_URL = "https://slack.com/oauth/v2/authorize";
// incoming-webhook: during install the user picks ONE channel and Slack gives us a URL that posts there.
// It is the smallest permission that can post the alert (no reading of any messages).
const SLACK_SCOPES = "incoming-webhook";

const backToDashboard = (result: "connected" | "denied" | "error") => `${env.FRONTEND_URL}/dashboard?slack=${result}`;

// ── /auth/slack ─────────────────────────────────────────────────────────────────────────────
export const slackAuthRouter = Router();

// "Connect Slack" button. Needs a logged-in user (the localhost session), to know whose Slack this is.
slackAuthRouter.get("/", requireAuth, async (req, res) => {
  const state = await createOAuthState(sessionRedis, getUserId(req));
  const url = new URL(SLACK_AUTHORIZE_URL);
  url.searchParams.set("client_id", env.SLACK_CLIENT_ID);
  url.searchParams.set("scope", SLACK_SCOPES);
  url.searchParams.set("redirect_uri", env.SLACK_REDIRECT_URI);
  url.searchParams.set("state", state);
  res.redirect(url.toString());
});

const callbackQuery = z.object({
  code: z.string().min(1).max(500).optional(),
  state: z.string().max(200).optional(),
  error: z.string().max(200).optional(), // e.g. "access_denied" when the user clicks Cancel
});

// Slack sends the browser here (on the HTTPS tunnel domain locally). No session cookie arrives on that
// domain, so the user is identified by the one-time state stored in Redis (see oauthState.ts).
slackAuthRouter.get("/callback", async (req, res) => {
  const query = callbackQuery.safeParse(req.query);
  if (!query.success || !query.data.state) {
    res.redirect(backToDashboard("error"));
    return;
  }
  // Consume the state first, even on "denied", so it can never be used again.
  const userId = await consumeOAuthState(sessionRedis, query.data.state);
  if (!userId) {
    logger.warn("Slack callback with an unknown, expired or reused state");
    res.redirect(backToDashboard("error"));
    return;
  }
  // Same-user check: required in production, applied locally whenever a session is present.
  const problem = callbackUserProblem(env.NODE_ENV, req.session?.userId, userId);
  if (problem) {
    logger.warn({ userId, problem }, "Slack callback rejected");
    res.redirect(backToDashboard("error"));
    return;
  }
  if (query.data.error || !query.data.code) {
    res.redirect(backToDashboard("denied"));
    return;
  }

  try {
    const install = await exchangeCode(query.data.code);
    await saveConnection(userId, install);
    logger.info({ userId, teamId: install.teamId, channel: install.channelName }, "Slack connected");
    res.redirect(backToDashboard("connected"));
  } catch (err) {
    logger.warn({ err, userId }, "Slack code exchange failed");
    res.redirect(backToDashboard("error"));
  }
});

// ── /api/slack ──────────────────────────────────────────────────────────────────────────────
export const slackApiRouter = Router();

slackApiRouter.get("/", async (req, res) => {
  const status: SlackStatus = await getSlackStatus(getUserId(req));
  res.json(status);
});

// Disconnect: mark revoked (the worker stops posting at once), then ask Slack to invalidate the token.
slackApiRouter.delete("/", async (req, res) => {
  const revoked = await revokeConnection(getUserId(req));
  if (revoked?.accessToken) {
    // Best effort, not awaited by the response: we already stopped using the connection.
    revokeToken(revoked.accessToken).catch((err: unknown) => logger.warn({ err }, "Slack token revoke failed (ignored)"));
  }
  res.status(204).end();
});
