import type { EmailListItem } from "../../api/types";
import { type Column, StatusBadge } from "../../components/ui";
import { recipientColumn, subjectColumn, TimeCell } from "../emails/cells";

function SentStatus({ row }: { row: EmailListItem }) {
  return (
    <div className="flex items-center gap-2.5">
      {/* For failures, the reason is one hover away (and read by screen readers). */}
      <span title={row.status === "FAILED" && row.lastError ? row.lastError : undefined}>
        <StatusBadge status={row.status} />
        {row.status === "FAILED" && row.lastError && <span className="sr-only">: {row.lastError}</span>}
      </span>
      {row.previewUrl && (
        <a
          href={row.previewUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs font-semibold text-ink-400 underline decoration-ink-600 underline-offset-4 transition-colors hover:text-ink-100"
        >
          View<span className="sr-only"> the email sent to {row.to} (opens Ethereal)</span>
        </a>
      )}
    </div>
  );
}

// Sent tab: email, subject, sent time, sent/failed badge (+ Ethereal preview link).
export const sentColumns: Column<EmailListItem>[] = [
  recipientColumn,
  subjectColumn,
  { id: "sentAt", header: "Sent", cell: (row) => <TimeCell iso={row.sentAt} />, className: "w-44", skeletonClassName: "w-24" },
  { id: "status", header: "Status", cell: (row) => <SentStatus row={row} />, className: "w-40", skeletonClassName: "w-24" },
];
