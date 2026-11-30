import { Client } from "@elastic/elasticsearch";
import { env } from "../config/env";

// One client per process (it keeps its own connection pool), like Prisma.
// - requestTimeout: a slow or hung Elasticsearch must never hold anything up for long.
// - maxRetries 0: retries are done by our own bounded retry (search/retry.ts), so we control them.
export const es = new Client({
  node: env.ES_URL,
  requestTimeout: 5_000,
  maxRetries: 0,
});
