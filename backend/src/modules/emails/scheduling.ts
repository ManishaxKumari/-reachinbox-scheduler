// Pure scheduling math: no database, no Redis, so it is easy to unit test.

// If the requested start is already in the past, start now instead (never schedule "backwards").
export function computeBaseTime(startAt: Date, now: Date): Date {
  return startAt.getTime() < now.getTime() ? new Date(now.getTime()) : new Date(startAt.getTime());
}

// Recipient #index (0-based) is planned at base + index * delayMs.
export function scheduledAtFor(base: Date, index: number, delayMs: number): Date {
  return new Date(base.getTime() + index * delayMs);
}

// BullMQ delay = how long from now until the job may run. Overdue jobs run immediately (0).
export function computeDelayMs(scheduledAt: Date, nowMs: number): number {
  return Math.max(0, scheduledAt.getTime() - nowMs);
}

// Recipient #index gets sender #(index mod number of senders): 0,1,2,0,1,2,...
export function pickRoundRobin<T>(items: readonly T[], index: number): T {
  const item = items[index % items.length];
  if (item === undefined) throw new Error("pickRoundRobin needs a non-empty list");
  return item;
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error("chunk size must be a positive integer");
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}
