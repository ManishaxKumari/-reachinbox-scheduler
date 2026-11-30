import type { estypes } from "@elastic/elasticsearch";
import { z } from "zod";

// Elasticsearch refuses from + size beyond 10,000 by default (index.max_result_window).
export const MAX_RESULT_WINDOW = 10_000;

export const searchQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(200),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .refine((v) => v.page * v.pageSize <= MAX_RESULT_WINDOW, {
    message: `page * pageSize must be at most ${MAX_RESULT_WINDOW}`,
    path: ["page"],
  });

export type SearchParams = z.output<typeof searchQuerySchema>;

// Pure function: easy to unit test and to explain.
export function buildSearchRequest(userId: string, params: SearchParams): estypes.SearchRequest {
  return {
    query: {
      bool: {
        // "bool_prefix" treats the last word as a prefix, so "lea" already finds "lead1@example.com"
        // while the user is typing. ^3 / ^2 make subject and recipient matches rank above body matches.
        must: [{ multi_match: { query: params.q, type: "bool_prefix", fields: ["subject^3", "to^2", "body"] } }],
        // filter (not must): exact, not scored, cached. This is the line that keeps users apart.
        filter: [{ term: { userId } }],
      },
    },
    sort: [{ _score: { order: "desc" } }, { scheduledAt: { order: "desc" } }],
    from: (params.page - 1) * params.pageSize,
    size: params.pageSize,
    track_total_hits: true, // exact total for pagination (default stops counting at 10,000)
  };
}
