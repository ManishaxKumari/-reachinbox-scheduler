// GET /api/emails (the dashboard tabs) over HTTP against the real Postgres test database.
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import { es } from "../../src/lib/elasticsearch";
import { prisma } from "../../src/lib/prisma";
import { redis } from "../../src/lib/redis";
import { sessionRedis } from "../../src/modules/auth/session";
import { emailQueue, emailQueueConnection } from "../../src/queue/emailQueue";
import { loginAs } from "./sessionHelper";

describe("GET /api/emails", () => {
  let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
  let baseUrl = "";
  let cookie = "";
  const me = randomUUID();
  const other = randomUUID();
  const senderId = randomUUID();
  const t = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 10, minutes));

  const list = async (query: string, withCookie = true) => {
    const response = await fetch(`${baseUrl}/api/emails?${query}`, { headers: withCookie ? { cookie } : {} });
    return { status: response.status, body: (await response.json()) as { items: { to: string; status: string; subject: string }[]; total: number } };
  };

  beforeAll(async () => {
    for (const [id, name] of [[me, "Me"], [other, "Other"]] as const) {
      await prisma.user.create({ data: { id, googleId: `list-${id}`, email: `${name}@test.local`, name } });
    }
    await prisma.sender.create({ data: { id: senderId, email: `s-${senderId}@t.local`, smtpHost: "h", smtpPort: 587, smtpUser: "u", smtpPassEnc: "x" } });
    const myBatch = randomUUID();
    const otherBatch = randomUUID();
    await prisma.batch.create({ data: { id: myBatch, userId: me, subject: "Hello there", body: "b", startAt: t(0), delayMs: 0, hourlyLimit: 10, total: 5 } });
    await prisma.batch.create({ data: { id: otherBatch, userId: other, subject: "Not yours", body: "b", startAt: t(0), delayMs: 0, hourlyLimit: 10, total: 1 } });

    const row = (batchId: string, userId: string, sequence: number, toEmail: string, status: "SCHEDULED" | "PROCESSING" | "SENT" | "FAILED", minutes: number) => ({
      batchId, userId, senderId, sequence, toEmail, status, scheduledAt: t(minutes), sentAt: status === "SENT" ? t(minutes) : null,
    });
    await prisma.email.createMany({
      data: [
        row(myBatch, me, 0, "later@x.com", "SCHEDULED", 30),
        row(myBatch, me, 1, "sooner@x.com", "SCHEDULED", 10),
        row(myBatch, me, 2, "sending@x.com", "PROCESSING", 20),
        row(myBatch, me, 3, "sent@x.com", "SENT", 5),
        row(myBatch, me, 4, "failed@x.com", "FAILED", 6),
        row(otherBatch, other, 0, "theirs@x.com", "SCHEDULED", 1),
      ],
    });
    // Make the FAILED one the most recently finished.
    await prisma.$executeRaw`UPDATE emails SET "updatedAt" = now() + interval '1 minute' WHERE "toEmail" = 'failed@x.com' AND "userId" = ${me}::uuid`;

    server = createApp().listen(0);
    baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
    ({ cookie } = await loginAs(redis, me));
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.user.deleteMany({ where: { id: { in: [me, other] } } });
    await prisma.sender.delete({ where: { id: senderId } });
    await emailQueue.close();
    await Promise.allSettled([emailQueueConnection.quit(), sessionRedis.quit(), redis.quit(), prisma.$disconnect(), es.close()]);
  });

  it("Scheduled tab: SCHEDULED + PROCESSING, soonest first, only my emails, with the batch subject", async () => {
    const { status, body } = await list("status=scheduled");
    expect(status).toBe(200);
    expect(body.total).toBe(3);
    expect(body.items.map((i) => i.to)).toEqual(["sooner@x.com", "sending@x.com", "later@x.com"]);
    expect(body.items.every((i) => i.subject === "Hello there")).toBe(true);
  });

  it("Sent tab: SENT + FAILED, most recently finished first", async () => {
    const { body } = await list("status=sent");
    expect(body.items.map((i) => [i.to, i.status])).toEqual([
      ["failed@x.com", "FAILED"],
      ["sent@x.com", "SENT"],
    ]);
  });

  it("pages with a stable order", async () => {
    const page1 = await list("status=scheduled&page=1&pageSize=2");
    const page2 = await list("status=scheduled&page=2&pageSize=2");
    expect(page1.body.items.map((i) => i.to)).toEqual(["sooner@x.com", "sending@x.com"]);
    expect(page2.body.items.map((i) => i.to)).toEqual(["later@x.com"]);
    expect(page2.body.total).toBe(3);
  });

  it("rejects bad input with 400 and no login with 401", async () => {
    expect((await list("status=all")).status).toBe(400);
    expect((await list("status=sent&pageSize=500")).status).toBe(400);
    expect((await list("status=sent", false)).status).toBe(401);
  });
});
