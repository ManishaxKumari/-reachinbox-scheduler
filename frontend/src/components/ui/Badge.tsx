import type { ReactNode } from "react";
import type { EmailStatus } from "../../api/types";
import { cx } from "../../utils/cx";

export type BadgeTone = "blue" | "green" | "red" | "amber" | "neutral";

// Soft tint + coloured dot, like the event chips in the reference: readable, never shouting.
const tones: Record<BadgeTone, { chip: string; dot: string }> = {
  blue: { chip: "bg-tone-blue/14 text-[#8fb0ff]", dot: "bg-tone-blue" },
  green: { chip: "bg-tone-green/14 text-[#7fd6a4]", dot: "bg-tone-green" },
  red: { chip: "bg-tone-red/14 text-[#f39087]", dot: "bg-tone-red" },
  amber: { chip: "bg-tone-amber/14 text-[#f0c57c]", dot: "bg-tone-amber" },
  neutral: { chip: "bg-ink-800 text-ink-300", dot: "bg-ink-400" },
};

export function Badge({ tone = "neutral", children }: { tone?: BadgeTone; children: ReactNode }) {
  const t = tones[tone];
  return (
    <span className={cx("inline-flex items-center gap-1.5 rounded-full py-0.5 pr-2.5 pl-2 text-xs font-semibold", t.chip)}>
      <span aria-hidden="true" className={cx("size-1.5 rounded-full", t.dot)} />
      {children}
    </span>
  );
}

// One place that decides how each email status looks and reads.
const statusLook: Record<EmailStatus, { tone: BadgeTone; label: string }> = {
  SCHEDULED: { tone: "blue", label: "Scheduled" },
  PROCESSING: { tone: "amber", label: "Sending" },
  SENT: { tone: "green", label: "Sent" },
  FAILED: { tone: "red", label: "Failed" },
};

export function StatusBadge({ status }: { status: EmailStatus }) {
  const { tone, label } = statusLook[status];
  return <Badge tone={tone}>{label}</Badge>;
}
