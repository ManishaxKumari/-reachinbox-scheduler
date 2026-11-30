import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import type { EmailTab } from "../api/types";
import { AppHeader } from "../components/AppHeader";
import { Tabs } from "../components/Tabs";
import { Button, PlusIcon, type ToastOptions, useToast } from "../components/ui";
import { ComposeModal } from "../features/compose/ComposeModal";
import { EmailTable } from "../features/emails/EmailTable";

const TABS = [
  { id: "scheduled", label: "Scheduled" },
  { id: "sent", label: "Sent" },
] as const;

// What to say when Slack's OAuth sends the user back here with ?slack=...
const SLACK_RESULT: Record<string, ToastOptions> = {
  connected: { tone: "success", title: "Slack connected", description: "You'll get a message when a sender hits its hourly limit." },
  denied: { tone: "info", title: "Slack wasn't connected", description: "You cancelled on Slack's page. You can connect any time." },
  error: { tone: "error", title: "Couldn't connect Slack", description: "The link expired or Slack refused it. Please try again." },
};

export function DashboardPage() {
  const { toast } = useToast();
  // Tab and page live in the URL, so reload and the back button keep your place.
  const [params, setParams] = useSearchParams();
  const tab: EmailTab = params.get("tab") === "sent" ? "sent" : "scheduled";
  const page = Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1);

  const [reloadKey, setReloadKey] = useState(0);
  const [slackRefreshKey, setSlackRefreshKey] = useState(0);
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeSession, setComposeSession] = useState(0); // new key = fresh form

  const setTab = (next: EmailTab) => setParams({ tab: next });
  const onPageChange = useCallback(
    (next: number) => setParams((current) => ({ tab: current.get("tab") ?? "scheduled", page: String(next) })),
    [setParams],
  );

  // Coming back from Slack: show the result once, refresh the Slack status, clean the URL.
  useEffect(() => {
    const result = params.get("slack");
    if (!result) return;
    const message = SLACK_RESULT[result];
    if (message) toast(message);
    setSlackRefreshKey((n) => n + 1);
    setParams((current) => {
      current.delete("slack");
      return current;
    }, { replace: true });
  }, [params, setParams, toast]);

  function openCompose() {
    setComposeSession((n) => n + 1);
    setComposeOpen(true);
  }

  return (
    <div className="min-h-screen">
      <AppHeader slackRefreshKey={slackRefreshKey} />

      <main className="mx-auto max-w-6xl px-6 pt-10 pb-16">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-ink-100">Emails</h1>
            <p className="mt-1 text-sm text-ink-400">What's lined up to go out, and what already has.</p>
          </div>
          <Button icon={<PlusIcon />} onClick={openCompose}>Compose new email</Button>
        </div>

        <div className="mt-8 mb-4">
          <Tabs label="Email lists" items={TABS} value={tab} onChange={setTab} />
        </div>

        <EmailTable tab={tab} page={page} onPageChange={onPageChange} reloadKey={reloadKey} onCompose={openCompose} />
      </main>

      <ComposeModal
        key={composeSession}
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        onScheduled={() => {
          setComposeOpen(false);
          setParams({ tab: "scheduled" }); // show the new emails
          setReloadKey((n) => n + 1);
        }}
      />
    </div>
  );
}
