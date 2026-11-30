// Rebuilds the search index from Postgres (the source of truth). Use after an Elasticsearch outage,
// data loss, or a mapping change. Zero downtime for searches:
//   1. create a new, empty index (not yet behind the alias)
//   2. copy every email from Postgres into it, 500 per bulk request
//   3. atomically move the alias to the new index, delete the old one
//   4. re-send emails that changed while steps 2-3 ran (their writes went to the old index)
// Usage: npm run reindex
import { env } from "../src/config/env";
import { es } from "../src/lib/elasticsearch";
import { prisma } from "../src/lib/prisma";
import { redis } from "../src/lib/redis";
import { loadEmailsPage, loadEmailsUpdatedSince } from "../src/modules/search/documents";
import { createPhysicalIndex, swapAlias } from "../src/modules/search/esIndex";
import { type BulkResult, bulkIndexEmails } from "../src/modules/search/indexer";

const PAGE_SIZE = 500;

function add(total: BulkResult, part: BulkResult): void {
  total.indexed += part.indexed;
  total.alreadyCurrent += part.alreadyCurrent;
  total.failed += part.failed;
}

async function main(): Promise<void> {
  const startedAt = new Date();
  const alias = env.ES_INDEX;

  const newIndex = await createPhysicalIndex(es, alias);
  console.log(`1. created ${newIndex}`);

  const copied: BulkResult = { indexed: 0, alreadyCurrent: 0, failed: 0 };
  let afterId: string | undefined;
  for (;;) {
    const page = await loadEmailsPage({}, afterId, PAGE_SIZE);
    if (page.length === 0) break;
    add(copied, await bulkIndexEmails(es, newIndex, page, false));
    afterId = page[page.length - 1]?.id;
    if (page.length < PAGE_SIZE) break;
  }
  // Make everything just written searchable before searches are switched over to it.
  await es.indices.refresh({ index: newIndex });
  console.log(`2. copied from Postgres: ${JSON.stringify(copied)}`);

  const removed = await swapAlias(es, alias, newIndex);
  console.log(`3. alias "${alias}" -> ${newIndex} (removed old: ${removed.join(", ") || "none"})`);

  // Catch-up: anything updated since we started may have been written to the old index only.
  // External versions make this safe: ES keeps whichever copy is newest.
  const caughtUp: BulkResult = { indexed: 0, alreadyCurrent: 0, failed: 0 };
  let changedCount = 0;
  let afterChanged: string | undefined;
  for (;;) {
    const page = await loadEmailsUpdatedSince(startedAt, afterChanged, PAGE_SIZE); // paged: bounded memory
    if (page.length === 0) break;
    add(caughtUp, await bulkIndexEmails(es, alias, page, true));
    changedCount += page.length;
    afterChanged = page[page.length - 1]?.id;
    if (page.length < PAGE_SIZE) break;
  }
  console.log(`4. catch-up for ${changedCount} changed email(s): ${JSON.stringify(caughtUp)}`);

  await es.indices.refresh({ index: alias });
  const count = await es.count({ index: alias });
  const dbCount = await prisma.email.count();
  console.log(`done: search has ${count.count} documents, Postgres has ${dbCount} emails`);
  process.exitCode = copied.failed + caughtUp.failed === 0 && count.count === dbCount ? 0 : 1;
}

main()
  .catch((err: unknown) => {
    console.error("Reindex failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.allSettled([prisma.$disconnect(), redis.quit(), es.close()]);
  });
