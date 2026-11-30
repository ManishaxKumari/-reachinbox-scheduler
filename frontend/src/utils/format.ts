// Human dates for the tables: "Today, 14:30", "Tomorrow, 09:00", "Yesterday, 18:40",
// "Thu 3 Dec, 14:30", and the year only when it isn't this year. Shown in the viewer's own time zone.

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const DAY_MS = 24 * 60 * 60 * 1000;

export function formatWhen(iso: string, now: Date = new Date(), locale?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";

  const time = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  const dayDiff = Math.round((startOfDay(date) - startOfDay(now)) / DAY_MS);
  if (dayDiff === 0) return `Today, ${time}`;
  if (dayDiff === 1) return `Tomorrow, ${time}`;
  if (dayDiff === -1) return `Yesterday, ${time}`;

  const day = date.toLocaleDateString(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
  return `${day}, ${time}`;
}

// Full timestamp for tooltips, e.g. "1 December 2026 at 14:30:05 GMT+5:30".
export function formatExact(iso: string, locale?: string): string {
  return new Date(iso).toLocaleString(locale, { dateStyle: "long", timeStyle: "long" });
}

// "1 email" / "48 emails"
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}
