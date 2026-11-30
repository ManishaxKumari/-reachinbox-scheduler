import type { EmailListItem } from "../../api/types";
import { type Column, StatusBadge } from "../../components/ui";
import { recipientColumn, subjectColumn, TimeCell } from "../emails/cells";

// Scheduled tab: email, subject, scheduled time, status (Scheduled, or Sending while a worker has it).
export const scheduledColumns: Column<EmailListItem>[] = [
  recipientColumn,
  subjectColumn,
  { id: "scheduledAt", header: "Scheduled for", cell: (row) => <TimeCell iso={row.scheduledAt} />, className: "w-44", skeletonClassName: "w-24" },
  { id: "status", header: "Status", cell: (row) => <StatusBadge status={row.status} />, className: "w-32", skeletonClassName: "w-20" },
];
