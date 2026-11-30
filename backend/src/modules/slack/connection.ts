import { decrypt, encrypt } from "../../lib/crypto";
import { prisma } from "../../lib/prisma";
import type { SlackInstallation } from "./slackApi";

// Database access for Slack connections. Secrets (webhook URL, token) are encrypted at rest and only
// decrypted right before use.

export interface SlackStatus {
  connected: boolean;
  teamName: string | null;
  channelName: string | null;
  connectedAt: string | null;
}

// Connect or reconnect: one row per user, overwritten on every install, revokedAt cleared.
export async function saveConnection(userId: string, install: SlackInstallation): Promise<void> {
  const data = {
    teamId: install.teamId,
    teamName: install.teamName,
    channelId: install.channelId,
    channelName: install.channelName,
    webhookUrlEnc: encrypt(install.webhookUrl),
    accessTokenEnc: encrypt(install.accessToken),
    connectedAt: new Date(),
    revokedAt: null,
  };
  await prisma.slackConnection.upsert({ where: { userId }, update: data, create: { userId, ...data } });
}

// What the worker needs to post an alert. null = not connected (never, or revoked).
export async function findActiveWebhook(userId: string): Promise<{ webhookUrl: string } | null> {
  const row = await prisma.slackConnection.findUnique({
    where: { userId },
    select: { webhookUrlEnc: true, revokedAt: true },
  });
  if (!row || row.revokedAt) return null;
  return { webhookUrl: decrypt(row.webhookUrlEnc) };
}

// Disconnect. Returns the token (decrypted) so the caller can revoke it at Slack, or null if nothing to do.
export async function revokeConnection(userId: string): Promise<{ accessToken: string | null } | null> {
  const row = await prisma.slackConnection.findUnique({ where: { userId }, select: { accessTokenEnc: true, revokedAt: true } });
  if (!row || row.revokedAt) return null;
  await prisma.slackConnection.update({ where: { userId }, data: { revokedAt: new Date() } });
  return { accessToken: row.accessTokenEnc ? decrypt(row.accessTokenEnc) : null };
}

// Slack told us the webhook no longer exists (app removed, channel archived...): stop using it.
// The user sees "not connected" and can reconnect.
export async function markWebhookGone(userId: string): Promise<void> {
  await prisma.slackConnection.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
}

export async function getSlackStatus(userId: string): Promise<SlackStatus> {
  const row = await prisma.slackConnection.findUnique({
    where: { userId },
    select: { teamName: true, channelName: true, connectedAt: true, revokedAt: true },
  });
  if (!row || row.revokedAt) return { connected: false, teamName: null, channelName: null, connectedAt: null };
  return { connected: true, teamName: row.teamName, channelName: row.channelName, connectedAt: row.connectedAt.toISOString() };
}
