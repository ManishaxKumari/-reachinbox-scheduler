import { useEffect, useRef } from "react";
import type { EmailTab } from "../../api/types";
import { Pagination } from "../../components/Pagination";
import { Button, DataTable, EmptyState, PlusIcon, useToast } from "../../components/ui";
import { useEmailList } from "../../hooks/useEmailList";
import { useAuth } from "../auth/AuthProvider";
import { scheduledColumns } from "../scheduled/scheduledColumns";
import { sentColumns } from "../sent/sentColumns";

export const PAGE_SIZE = 20;

// Everything that differs between the two tabs, in one place.
const tabConfig = {
  scheduled: {
    columns: scheduledColumns,
    caption: "Scheduled emails",
    emptyTitle: "Nothing scheduled",
    emptyText: "Upload a list of leads and pick a start time. Emails wait here until they're sent.",
    showCompose: true,
  },
  sent: {
    columns: sentColumns,
    caption: "Sent and failed emails",
    emptyTitle: "Nothing sent yet",
    emptyText: "Emails show up here once they've gone out, along with any that failed and why.",
    showCompose: false,
  },
} as const;

export interface EmailTableProps {
  tab: EmailTab;
  page: number;
  onPageChange: (page: number) => void;
  reloadKey: number;
  onCompose: () => void;
}

export function EmailTable({ tab, page, onPageChange, reloadKey, onCompose }: EmailTableProps) {
  const { toast } = useToast();
  const { refresh: recheckLogin } = useAuth();
  const { data, loading, error } = useEmailList(tab, page, PAGE_SIZE, reloadKey);
  const config = tabConfig[tab];

  // One toast when loading starts failing, not one per background refresh while the API is down.
  const wasFailing = useRef(false);
  useEffect(() => {
    if (error?.isUnauthorized) {
      // The session ended (expired, logged out elsewhere): re-check, and ProtectedRoute sends us to /login.
      recheckLogin();
      return;
    }
    if (error && !wasFailing.current) {
      toast({ tone: "error", title: `Couldn't load ${tab} emails`, description: error.message });
    }
    wasFailing.current = Boolean(error);
  }, [error, tab, toast, recheckLogin]);

  // If emails moved away (e.g. the last scheduled one on page 3 was sent), step back to a page that exists.
  useEffect(() => {
    if (data && data.items.length === 0 && data.total > 0 && page > 1) {
      onPageChange(Math.ceil(data.total / PAGE_SIZE));
    }
  }, [data, page, onPageChange]);

  return (
    <div id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`}>
      <DataTable
        caption={config.caption}
        columns={config.columns}
        rows={data?.items ?? []}
        getRowKey={(row) => row.id}
        loading={loading}
        empty={
          error ? (
            <EmptyState title="Couldn't load emails" description={error.message} />
          ) : (
            <EmptyState
              title={config.emptyTitle}
              description={config.emptyText}
              action={config.showCompose ? <Button icon={<PlusIcon />} onClick={onCompose}>Compose new email</Button> : undefined}
            />
          )
        }
        footer={
          data && data.total > 0 ? (
            <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} onPageChange={onPageChange} disabled={loading} />
          ) : undefined
        }
      />
    </div>
  );
}
