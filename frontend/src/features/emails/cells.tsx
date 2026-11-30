import type { Column } from "../../components/ui";
import type { EmailListItem } from "../../api/types";
import { formatExact, formatWhen } from "../../utils/format";

// Column pieces shared by the Scheduled and Sent tables (each table picks the ones it needs).

export const recipientColumn: Column<EmailListItem> = {
  id: "to",
  header: "Email",
  cell: (row) => <span className="block max-w-[260px] truncate font-medium text-ink-100" title={row.to}>{row.to}</span>,
  skeletonClassName: "w-44",
};

export const subjectColumn: Column<EmailListItem> = {
  id: "subject",
  header: "Subject",
  cell: (row) => <span className="block max-w-[340px] truncate text-ink-300" title={row.subject}>{row.subject}</span>,
  skeletonClassName: "w-60",
};

export function TimeCell({ iso }: { iso: string | null }) {
  if (!iso) return <span className="text-ink-500">—</span>;
  return (
    <time dateTime={iso} title={formatExact(iso)} className="whitespace-nowrap text-ink-400 tabular-nums">
      {formatWhen(iso)}
    </time>
  );
}
