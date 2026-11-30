import { errors } from "@elastic/elasticsearch";
import { Router } from "express";
import { env } from "../../config/env";
import { es } from "../../lib/elasticsearch";
import { AppError } from "../../lib/errors";
import { getUserId } from "../auth/requireAuth";
import type { EmailSearchDoc } from "./documents";
import { buildSearchRequest, searchQuerySchema } from "./query";

export interface SearchResultItem {
  id: string;
  to: string;
  subject: string;
  status: string;
  scheduledAt: string;
  sentAt: string | null;
  previewUrl: string | null;
}

export interface SearchResponse {
  items: SearchResultItem[];
  total: number;
  page: number;
  pageSize: number;
}

function isSearchUnavailable(err: unknown): boolean {
  return (
    err instanceof errors.ConnectionError ||
    err instanceof errors.TimeoutError ||
    err instanceof errors.NoLivingConnectionsError ||
    (err instanceof errors.ResponseError && ((err.statusCode ?? 0) >= 500 || err.statusCode === 404))
  );
}

export const searchRouter = Router();

// GET /api/emails/search?q=lead&page=1&pageSize=20
searchRouter.get("/", async (req, res) => {
  const params = searchQuerySchema.parse(req.query); // ZodError -> 400 via the central error handler
  const userId = getUserId(req);

  let response;
  try {
    response = await es.search<EmailSearchDoc>({ index: env.ES_INDEX, ...buildSearchRequest(userId, params) });
  } catch (err) {
    // Search is the only feature that depends on Elasticsearch: say so clearly instead of a generic 500.
    if (isSearchUnavailable(err)) throw new AppError(503, "SEARCH_UNAVAILABLE", "Search is temporarily unavailable");
    throw err;
  }

  const total = typeof response.hits.total === "number" ? response.hits.total : (response.hits.total?.value ?? 0);
  const items: SearchResultItem[] = response.hits.hits.flatMap((hit) => {
    const doc = hit._source;
    if (!doc) return [];
    return [{
      id: doc.emailId,
      to: doc.to,
      subject: doc.subject,
      status: doc.status,
      scheduledAt: doc.scheduledAt,
      sentAt: doc.sentAt,
      previewUrl: doc.previewUrl,
    }];
  });

  const body: SearchResponse = { items, total, page: params.page, pageSize: params.pageSize };
  res.json(body);
});
