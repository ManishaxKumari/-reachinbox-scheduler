// Search end to end against the REAL Elasticsearch and Postgres (test database), through HTTP.
// Uses its own alias (ES_INDEX from the integration test env), so dev search data is never touched.
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import { env } from "../../src/config/env";
import { es } from "../../src/lib/elasticsearch";
import { prisma } from "../../src/lib/prisma";
import { redis } from "../../src/lib/redis";
import { loadEmailForIndex, loadEmailsPage } from "../../src/modules/search/documents";
import { createPhysicalIndex, emailIndexMappings, ensureSearchIndex, swapAlias } from "../../src/modules/search/esIndex";
import { bulkIndexEmails, indexBatch, indexEmail } from "../../src/modules/search/indexer";
import { sessionRedis } from "../../src/modules/auth/session";
import { emailQueue, emailQueueConnection } from "../../src/queue/emailQueue";
import { loginAs } from "./sessionHelper";

async function deleteTestIndices(): Promise<void> {
  const existing = await es.indices.get({ index: `${env.ES_INDEX}-*`, allow_no_indices: true, expand_wildcards: "all" });
  for (const index of Object.keys(existing)) await es.indices.delete({ index });
}

describe("search: index + GET /api/emails/search", () => {
  let baseUrl = "";
  let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
  const senderId = randomUUID();
  const otherUserId = randomUUID();
  const myBatch = randomUUID();
  const otherBatch = randomUUID();
  const ids = { lead1: randomUUID(), lead2: randomUUID(), other: randomUUID() };
  const myUserId = randomUUID();
  let cookie = ""; // session cookie of "me" (see sessionHelper.ts)

  const search = async (query: string) => {
    const response = await fetch(`${baseUrl}/api/emails/search?${query}`, { headers: { cookie } });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };

  beforeAll(async () => {
    await deleteTestIndices();
    await prisma.user.create({ data: { id: myUserId, googleId: `me-${myUserId}`, email: "me@test.local", name: "Me" } });
    ({ cookie } = await loginAs(redis, myUserId));
    await prisma.user.create({ data: { id: otherUserId, googleId: `other-${otherUserId}`, email: "o@test.local", name: "Other" } });
    await prisma.sender.create({
      data: { id: senderId, email: `s-${senderId}@test.local`, smtpHost: "h", smtpPort: 587, smtpUser: "u", smtpPassEnc: "x" },
    });
    const batch = (id: string, userId: string, subject: string) =>
      prisma.batch.create({
        data: { id, userId, subject, body: `<p class="greeting">Hello world from ${subject}</p>`, startAt: new Date(), delayMs: 0, hourlyLimit: 10, total: 1 },
      });
    await batch(myBatch, myUserId, "Quarterly update");
    await batch(otherBatch, otherUserId, "Quarterly secret");
    const email = (id: string, batchId: string, userId: string, sequence: number, toEmail: string) => ({
      id, batchId, userId, senderId, sequence, toEmail, scheduledAt: new Date(Date.now() + sequence * 1000),
    });
    await prisma.email.createMany({
      data: [
        email(ids.lead1, myBatch, myUserId, 0, "lead1@example.com"),
        email(ids.lead2, myBatch, myUserId, 1, "lead2@example.com"),
        email(ids.other, otherBatch, otherUserId, 0, "lead9@example.com"),
      ],
    });

    server = createApp().listen(0);
    baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.user.deleteMany({ where: { id: { in: [myUserId, otherUserId] } } }); // cascades to batches + emails
    await prisma.sender.delete({ where: { id: senderId } });
    await deleteTestIndices();
    await emailQueue.close();
    await Promise.allSettled([emailQueueConnection.quit(), sessionRedis.quit(), redis.quit(), prisma.$disconnect(), es.close()]);
  });

  it("creates the index + alias once, with the strict mapping", async () => {
    expect(await ensureSearchIndex(es, env.ES_INDEX)).toBe("created");
    expect(await ensureSearchIndex(es, env.ES_INDEX)).toBe("exists");
    const mapping = await es.indices.getMapping({ index: env.ES_INDEX });
    const properties = Object.values(mapping)[0]?.mappings.properties;
    expect(properties?.userId).toEqual({ type: "keyword" });
    expect(properties?.to).toEqual(emailIndexMappings.properties?.to);
  });

  it("indexes new batches and finds only the current user's emails", async () => {
    await indexBatch(myBatch);
    await indexBatch(otherBatch);
    await es.indices.refresh({ index: env.ES_INDEX }); // make new documents searchable now (normally ~1 s)

    const result = await search("q=quarterly");
    expect(result.status).toBe(200);
    expect(result.body.total).toBe(2); // "Quarterly secret" belongs to another user
    const items = result.body.items as { to: string; subject: string; status: string }[];
    expect(items.map((i) => i.to).sort()).toEqual(["lead1@example.com", "lead2@example.com"]);
    expect(items.every((i) => i.subject === "Quarterly update" && i.status === "SCHEDULED")).toBe(true);
  });

  it("matches recipient prefixes, body words, and ignores HTML tags", async () => {
    expect((await search("q=lea")).body.total).toBe(2); // prefix of lead1/lead2
    expect((await search("q=lead1")).body.total).toBe(1);
    expect((await search("q=hello")).body.total).toBe(2); // body text
    expect((await search("q=greeting")).body.total).toBe(0); // only in an HTML attribute, stripped
  });

  it("paginates", async () => {
    const page2 = await search("q=quarterly&page=2&pageSize=1");
    expect(page2.body).toMatchObject({ total: 2, page: 2, pageSize: 1 });
    expect(page2.body.items as unknown[]).toHaveLength(1);
  });

  it("rejects a bad query with 400", async () => {
    expect((await search("q=")).status).toBe(400);
  });

  it("follows status changes, and an older version arriving late cannot overwrite a newer one", async () => {
    const before = await loadEmailForIndex(ids.lead1); // snapshot while SCHEDULED
    await prisma.email.update({ where: { id: ids.lead1 }, data: { status: "SENT", sentAt: new Date() } });
    await indexEmail(ids.lead1);

    // Replay the old SCHEDULED snapshot, as if a slow update finally arrived.
    if (!before) throw new Error("missing row");
    const replay = await bulkIndexEmails(es, env.ES_INDEX, [before], true);
    expect(replay).toEqual({ indexed: 0, alreadyCurrent: 1, failed: 0 });

    await es.indices.refresh({ index: env.ES_INDEX });
    const items = (await search("q=lead1")).body.items as { status: string; sentAt: string | null }[];
    expect(items[0]?.status).toBe("SENT");
    expect(items[0]?.sentAt).not.toBeNull();
  });

  it("reindex: builds a new index from Postgres and swaps the alias atomically", async () => {
    const oldIndex = Object.keys(await es.indices.getAlias({ name: env.ES_INDEX }))[0];
    const newIndex = await createPhysicalIndex(es, env.ES_INDEX);
    const rows = [...(await loadEmailsPage({ batchId: myBatch }, undefined, 500)), ...(await loadEmailsPage({ batchId: otherBatch }, undefined, 500))];
    expect(await bulkIndexEmails(es, newIndex, rows, false)).toEqual({ indexed: 3, alreadyCurrent: 0, failed: 0 });

    expect(await swapAlias(es, env.ES_INDEX, newIndex)).toEqual([oldIndex]);
    expect(Object.keys(await es.indices.getAlias({ name: env.ES_INDEX }))).toEqual([newIndex]);
    expect(await es.indices.exists({ index: oldIndex ?? "" })).toBe(false);

    await es.indices.refresh({ index: env.ES_INDEX });
    expect((await search("q=quarterly")).body.total).toBe(2);
  });
});
