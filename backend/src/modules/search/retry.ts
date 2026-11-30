import { errors } from "@elastic/elasticsearch";

// Bounded retry: try up to delaysMs.length + 1 times, waiting delaysMs[i] before retry i+1,
// and only for errors that may go away on their own. Anything else fails at once.
export interface RetryOptions {
  delaysMs: readonly number[];
  isRetryable: (err: unknown) => boolean;
  sleep?: (ms: number) => Promise<void>; // injectable so tests don't really wait
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function withRetry<T>(fn: () => Promise<T>, options: RetryOptions): Promise<T> {
  const sleep = options.sleep ?? realSleep;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const delay = options.delaysMs[attempt];
      if (delay === undefined || !options.isRetryable(err)) throw err;
      await sleep(delay);
    }
  }
}

// Worth retrying: Elasticsearch unreachable or timed out, overloaded (429), or briefly unavailable (5xx).
// Not worth retrying: bad requests and mapping errors (4xx), which will fail the same way again.
export function isRetryableEsError(err: unknown): boolean {
  if (
    err instanceof errors.ConnectionError ||
    err instanceof errors.TimeoutError ||
    err instanceof errors.NoLivingConnectionsError
  ) {
    return true;
  }
  if (err instanceof errors.ResponseError) {
    const status = err.statusCode ?? 0;
    return status === 429 || status >= 500;
  }
  return false;
}

// 3 tries in total, about 1.2 s of waiting. Short on purpose: anything still missing after this
// is repaired by `npm run reindex`.
export const ES_RETRY_DELAYS_MS = [200, 1000] as const;
