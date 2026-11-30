import { useEffect, useState } from "react";
import { ApiError } from "../../api/client";
import { api, authUrls } from "../../api/endpoints";
import type { SlackStatus } from "../../api/types";
import { Button, Modal, Spinner, useToast } from "../../components/ui";
import { useAuth } from "../auth/AuthProvider";

function SlackMark() {
  return (
    <svg viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" aria-hidden="true">
      <path d="M9.5 3v18M14.5 3v18M3 9.5h18M3 14.5h18" />
    </svg>
  );
}

// Header control: "Connect Slack", or the connected channel with a way to disconnect.
// `refreshKey` changes when the page comes back from Slack's OAuth, so the status is re-read.
export function SlackControl({ refreshKey }: { refreshKey: number }) {
  const { toast } = useToast();
  const { refresh: recheckLogin } = useAuth();
  const [status, setStatus] = useState<SlackStatus | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api.slackStatus(controller.signal).then(setStatus, (err: unknown) => {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError && err.isUnauthorized) return recheckLogin(); // session ended
      toast({ tone: "error", title: "Couldn't load Slack status", description: err instanceof ApiError ? err.message : undefined });
    });
    return () => controller.abort();
  }, [refreshKey, toast, recheckLogin]);

  async function disconnect() {
    setDisconnecting(true);
    try {
      await api.disconnectSlack();
      setStatus({ connected: false, teamName: null, channelName: null, connectedAt: null });
      setConfirmOpen(false);
      toast({ tone: "info", title: "Slack disconnected", description: "You won't get rate-limit alerts until you connect again." });
    } catch (err) {
      if (err instanceof ApiError && err.isUnauthorized) return recheckLogin();
      toast({ tone: "error", title: "Couldn't disconnect Slack", description: err instanceof ApiError ? err.message : undefined });
    } finally {
      setDisconnecting(false);
    }
  }

  if (!status) return <Spinner className="text-ink-500" />;

  if (!status.connected) {
    return (
      // Full-page trip to Slack's consent screen and back (OAuth), so a navigation, not fetch.
      <Button variant="secondary" size="sm" icon={<SlackMark />} onClick={() => window.location.assign(authUrls.slackConnect)}>
        Connect Slack
      </Button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setConfirmOpen(true)}
        title="Slack alerts are on. Click to disconnect."
        className="inline-flex h-8 items-center gap-2 rounded-full border border-tone-green/25 bg-tone-green/10 pr-3.5 pl-3 text-sm font-semibold text-[#7fd6a4] transition-colors hover:bg-tone-green/15"
      >
        <span aria-hidden="true" className="size-1.5 rounded-full bg-tone-green" />
        Slack{status.channelName ? ` · ${status.channelName}` : ""}
      </button>

      <Modal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="Disconnect Slack?"
        description={`Alerts currently go to ${status.channelName ?? "your channel"}${status.teamName ? ` in ${status.teamName}` : ""}.`}
        className="w-[min(420px,calc(100vw-32px))]"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmOpen(false)}>Keep it</Button>
            <Button variant="danger" loading={disconnecting} onClick={() => void disconnect()}>Disconnect</Button>
          </>
        }
      >
        <p className="text-sm text-ink-400">
          Emails keep sending as normal. You just won't hear about it on Slack when a sender reaches its hourly limit.
        </p>
      </Modal>
    </>
  );
}
