import { useEffect, useState } from "react";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import type { EmailListResponse, EmailTab } from "../api/types";

// While the tab is visible, re-fetch quietly so statuses move (Scheduled -> Sent) without a reload.
// This is UI polling only; email sending itself never relies on timers (BullMQ delayed jobs do that).
const REFRESH_EVERY_MS = 15_000;

export interface EmailListState {
  data: EmailListResponse | null;
  loading: boolean; // true while a page is loading for the first time (skeleton); quiet refreshes don't set it
  error: ApiError | null;
}

export function useEmailList(tab: EmailTab, page: number, pageSize: number, reloadKey: number): EmailListState {
  const [data, setData] = useState<EmailListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);

  useEffect(() => {
    const controller = new AbortController(); // cancels everything below when tab/page changes or we unmount

    const load = (showSkeleton: boolean) => {
      if (showSkeleton) setLoading(true);
      api.listEmails({ status: tab, page, pageSize }, controller.signal).then(
        (result) => {
          setData(result);
          setError(null);
          setLoading(false);
        },
        (err: unknown) => {
          if (controller.signal.aborted) return;
          setError(err instanceof ApiError ? err : new ApiError(0, "UNKNOWN", "Something went wrong."));
          setLoading(false);
        },
      );
    };

    load(true);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") load(false);
    }, REFRESH_EVERY_MS);

    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [tab, page, pageSize, reloadKey]);

  return { data, loading, error };
}
