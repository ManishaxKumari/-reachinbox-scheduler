import type { ReactNode } from "react";
import { InboxIcon } from "./icons";

export interface EmptyStateProps {
  title: string;
  description?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode; // e.g. a "Compose" button, so an empty screen always offers a next step
}

export function EmptyState({ title, description, icon = <InboxIcon width={20} height={20} />, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <div className="mb-4 grid size-11 place-items-center rounded-xl border border-ink-700 bg-ink-850 text-ink-400 shadow-card">
        {icon}
      </div>
      <p className="text-md font-semibold text-ink-100">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-ink-400">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
