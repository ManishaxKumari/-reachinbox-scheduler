import { type Client, errors } from "@elastic/elasticsearch";
import { env } from "../../config/env";
import { es } from "../../lib/elasticsearch";
import { logger } from "../../lib/logger";
import { type EmailForIndex, loadEmailForIndex, loadEmailsPage, toSearchDoc, versionOf } from "./documents";
import { ensureSearchIndex } from "./esIndex";
import { ES_RETRY_DELAYS_MS, isRetryableEsError, withRetry } from "./retry";

// Search indexing is BEST-EFFORT and must never affect sending:
// - every public function here catches its own errors; nothing is thrown to the caller;
// - the *InBackground versions are not awaited, so a slow or dead Elasticsearch adds no latency;
// - failures are logged, retried a few times, and anything still missing is fixed by `npm run reindex`.

const BULK_PAGE_SIZE = 500;
const retryOptions = { delaysMs: ES_RETRY_DELAYS_MS, isRetryable: isRetryableEsError };

// 409 = ES already has this version or a newer one (e.g. two updates raced). Not an error.
function isVersionConflict(err: unknown): boolean {
  return err instanceof errors.ResponseError && err.statusCode === 409;
}

export interface BulkResult {
  indexed: number;
  alreadyCurrent: number; // 409: ES already had this version or newer
  failed: number;
}

// Writes many emails in one request. `target` is the alias (normal use, requireAlias) or a physical
// index (reindex script, while the new index is not behind the alias yet).
export async function bulkIndexEmails(
  client: Client,
  target: string,
  emails: readonly EmailForIndex[],
  requireAlias: boolean,
): Promise<BulkResult> {
  const result: BulkResult = { indexed: 0, alreadyCurrent: 0, failed: 0 };
  if (emails.length === 0) return result;

  const operations = emails.flatMap((email) => [
    { index: { _index: target, _id: email.id, version: versionOf(email), version_type: "external" as const } },
    toSearchDoc(email),
  ]);
  const response = await withRetry(() => client.bulk({ operations, require_alias: requireAlias }), retryOptions);

  for (const item of response.items) {
    const status = item.index?.status ?? 0;
    if (status >= 200 && status < 300) result.indexed++;
    else if (status === 409) result.alreadyCurrent++;
    else result.failed++;
  }
  return result;
}

// Index (or re-index) one email from its current row. Also used for every status change:
// re-reading the whole row is simpler and safer than sending partial updates that could arrive out of order.
export async function indexEmail(emailId: string): Promise<void> {
  try {
    const email = await loadEmailForIndex(emailId);
    if (!email) return; // row deleted: nothing to index
    await withRetry(
      () =>
        es.index({
          index: env.ES_INDEX,
          id: email.id,
          document: toSearchDoc(email),
          version: versionOf(email),
          version_type: "external",
          require_alias: true,
        }),
      retryOptions,
    );
  } catch (err) {
    if (isVersionConflict(err)) return; // a newer version is already indexed
    logger.warn({ err, emailId }, "Search indexing failed; `npm run reindex` will repair it");
  }
}

// Same operation; the separate name reads better at call sites that change an existing email.
export const updateEmail = indexEmail;

// Index every email of a new batch (bulk, page by page).
export async function indexBatch(batchId: string): Promise<void> {
  try {
    let afterId: string | undefined;
    for (;;) {
      const page = await loadEmailsPage({ batchId }, afterId, BULK_PAGE_SIZE);
      if (page.length === 0) break;
      const result = await bulkIndexEmails(es, env.ES_INDEX, page, true);
      if (result.failed > 0) logger.warn({ batchId, ...result }, "Some emails were not indexed");
      afterId = page[page.length - 1]?.id;
      if (page.length < BULK_PAGE_SIZE) break;
    }
  } catch (err) {
    logger.warn({ err, batchId }, "Batch search indexing failed; `npm run reindex` will repair it");
  }
}

// Called once at API and worker start: create the index + alias if missing. Elasticsearch may still
// be booting, so it retries for a few seconds; it never throws (search just stays unavailable until fixed).
export async function ensureSearchIndexOnStartup(): Promise<void> {
  try {
    const outcome = await withRetry(() => ensureSearchIndex(es, env.ES_INDEX), {
      delaysMs: [1000, 2000, 5000],
      isRetryable: isRetryableEsError,
    });
    logger.info({ alias: env.ES_INDEX, outcome }, "Search index ready");
  } catch (err) {
    logger.error({ err, alias: env.ES_INDEX }, "Search index not ready; search is unavailable, sending is unaffected");
  }
}

// Fire and forget. Safe because the functions above never reject.
export function indexEmailInBackground(emailId: string): void {
  void indexEmail(emailId);
}

export function indexBatchInBackground(batchId: string): void {
  void indexBatch(batchId);
}
