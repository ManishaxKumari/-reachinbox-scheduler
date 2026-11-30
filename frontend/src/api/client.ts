import type { z } from "zod";
import { type ApiErrorDetail, apiErrorBodySchema } from "./types";

// Backend base URL. Must use "localhost" like the app itself, so the session cookie is sent.
export const API_URL = (import.meta.env.VITE_API_URL ?? "http://localhost:4000").replace(/\/+$/, "");

// Every failure comes out as one error type, so callers can branch on `status` / `code`
// (e.g. 401 -> go to login) and show `message` in a toast.
export class ApiError extends Error {
  constructor(
    public readonly status: number, // HTTP status; 0 = no response at all (network down, CORS, timeout)
    public readonly code: string, // backend error code, e.g. "VALIDATION_ERROR", "UNAUTHENTICATED"
    message: string,
    public readonly details: ApiErrorDetail[] = [], // per-field validation messages, if any
  ) {
    super(message);
    this.name = "ApiError";
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }
}

type QueryValue = string | number | undefined;

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown; // sent as JSON
  query?: Record<string, QueryValue>;
  headers?: Record<string, string>;
  signal?: AbortSignal; // lets a component cancel a request it no longer needs
}

const REQUEST_TIMEOUT_MS = 15_000;

function buildUrl(path: string, query?: Record<string, QueryValue>): string {
  const url = new URL(`${API_URL}${path}`);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== "") url.searchParams.set(key, String(value));
  }
  return url.toString();
}

// Turns a non-2xx response into an ApiError, using the backend's error body when there is one.
async function toApiError(response: Response): Promise<ApiError> {
  const body: unknown = await response.json().catch(() => null);
  const parsed = apiErrorBodySchema.safeParse(body);
  if (parsed.success) {
    const { code, message, details } = parsed.data.error;
    return new ApiError(response.status, code, message, details);
  }
  return new ApiError(response.status, "HTTP_ERROR", `Request failed (${response.status})`);
}

async function send(path: string, options: RequestOptions): Promise<Response> {
  const headers: Record<string, string> = { accept: "application/json", ...options.headers };
  if (options.body !== undefined) headers["content-type"] = "application/json";

  // Abort on the caller's signal OR after the timeout, whichever comes first.
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    : AbortSignal.timeout(REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(buildUrl(path, options.query), {
      method: options.method ?? "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: "include", // send the httpOnly session cookie (cross-port: 5173 -> 4000)
      signal,
    });
  } catch (err) {
    if (options.signal?.aborted) throw err; // the caller cancelled on purpose: let them see AbortError
    throw new ApiError(0, "NETWORK_ERROR", "Can't reach the server. Check your connection and try again.");
  }

  if (!response.ok) throw await toApiError(response);
  return response;
}

// Request that returns JSON. The schema both validates the response and gives the result its type.
export async function request<S extends z.ZodType>(path: string, schema: S, options: RequestOptions = {}): Promise<z.output<S>> {
  const response = await send(path, options);
  const body: unknown = await response.json().catch(() => undefined);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    // The backend answered with something we don't understand: a bug, not a user mistake.
    console.error(`Unexpected response from ${path}`, parsed.error.issues);
    throw new ApiError(response.status, "INVALID_RESPONSE", "The server sent an unexpected response.");
  }
  return parsed.data;
}

// Request with no response body (204), e.g. logout or disconnect.
export async function requestNoContent(path: string, options: RequestOptions = {}): Promise<void> {
  await send(path, options);
}
