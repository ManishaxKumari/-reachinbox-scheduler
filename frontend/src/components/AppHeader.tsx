import { useState } from "react";
import { useNavigate } from "react-router";
import { Button, useToast } from "./ui";
import { Avatar } from "./Avatar";
import { Wordmark } from "./Wordmark";
import { useAuth, useCurrentUser } from "../features/auth/AuthProvider";
import { SlackControl } from "../features/slack/SlackControl";

export function AppHeader({ slackRefreshKey }: { slackRefreshKey: number }) {
  const user = useCurrentUser();
  const { logout } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [loggingOut, setLoggingOut] = useState(false);

  async function handleLogout() {
    setLoggingOut(true);
    await logout().catch(() => toast({ tone: "error", title: "Logout didn't reach the server", description: "You're signed out on this device." }));
    navigate("/login", { replace: true });
  }

  return (
    <header className="border-b border-ink-700/70 bg-ink-950/80 backdrop-blur supports-[backdrop-filter]:bg-ink-950/60">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-6">
        <Wordmark className="text-[28px]" />

        <div className="flex items-center gap-3">
          <SlackControl refreshKey={slackRefreshKey} />
          <span aria-hidden="true" className="mx-1 h-6 w-px bg-ink-700" />
          <div className="flex items-center gap-3">
            <Avatar name={user.name} src={user.avatarUrl} />
            <div className="hidden min-w-0 leading-tight sm:block">
              <p className="truncate text-sm font-semibold text-ink-100">{user.name}</p>
              <p className="truncate text-xs text-ink-400">{user.email}</p>
            </div>
          </div>
          <Button variant="ghost" size="sm" loading={loggingOut} onClick={() => void handleLogout()}>
            Log out
          </Button>
        </div>
      </div>
    </header>
  );
}
