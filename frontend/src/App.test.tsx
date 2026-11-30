import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api/client";
import { api } from "./api/endpoints";
import type { EmailListResponse } from "./api/types";
import { AppRoutes } from "./App";
import { ToastProvider } from "./components/ui";
import { AuthProvider } from "./features/auth/AuthProvider";

vi.mock("./api/endpoints", () => ({
  api: { me: vi.fn(), listEmails: vi.fn(), slackStatus: vi.fn(), logout: vi.fn() },
  authUrls: { googleLogin: "http://localhost:4000/auth/google", slackConnect: "http://localhost:4000/auth/slack" },
}));
const mocked = vi.mocked(api);

const page = (items: EmailListResponse["items"]): EmailListResponse => ({ items, total: items.length, page: 1, pageSize: 20 });
const email = (to: string, status: "SCHEDULED" | "SENT" | "FAILED") => ({
  id: to, to, subject: "Hello", status, scheduledAt: "2026-12-01T10:00:00.000Z",
  sentAt: status === "SENT" ? "2026-12-01T10:00:05.000Z" : null, previewUrl: null, lastError: status === "FAILED" ? "550 mailbox unavailable" : null,
});

function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider>
        <AuthProvider>
          <AppRoutes />
        </AuthProvider>
      </ToastProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocked.slackStatus.mockResolvedValue({ connected: false, teamName: null, channelName: null, connectedAt: null });
});

describe("app routing and dashboard", () => {
  it("sends a logged-out visitor to the login page with a Google button", async () => {
    mocked.me.mockRejectedValue(new ApiError(401, "UNAUTHENTICATED", "Login required"));
    renderAt("/dashboard");
    const google = await screen.findByRole("link", { name: "Continue with Google" });
    expect(google).toHaveAttribute("href", "http://localhost:4000/auth/google");
  });

  it("shows a friendly message after a failed Google login", async () => {
    mocked.me.mockRejectedValue(new ApiError(401, "UNAUTHENTICATED", "Login required"));
    renderAt("/login?error=google");
    expect(await screen.findByRole("alert")).toHaveTextContent("Google sign-in didn't finish");
  });

  it("shows the header and the Scheduled table for a logged-in user, then switches to Sent", async () => {
    mocked.me.mockResolvedValue({ id: "u1", name: "Ada Lovelace", email: "ada@example.com", avatarUrl: null });
    mocked.listEmails.mockImplementation(async ({ status }) =>
      status === "scheduled" ? page([email("lead1@example.com", "SCHEDULED")]) : page([email("done@example.com", "SENT"), email("bad@example.com", "FAILED")]),
    );
    renderAt("/dashboard");

    expect(await screen.findByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByText("ada@example.com")).toBeInTheDocument();
    expect(screen.getByText("AL")).toBeInTheDocument(); // initials, since there is no avatar
    expect(screen.getByRole("button", { name: "Log out" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Connect Slack" })).toBeInTheDocument();
    expect(await screen.findByText("lead1@example.com")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Scheduled" })).toHaveAttribute("aria-selected", "true");

    await userEvent.click(screen.getByRole("tab", { name: "Sent" }));
    const table = await screen.findByRole("table", { name: "Sent and failed emails" });
    expect(await within(table).findByText("done@example.com")).toBeInTheDocument();
    // "Sent" is also the column header, so check the badge inside each row.
    expect(within(screen.getByRole("row", { name: /done@example.com/ })).getByText("Sent")).toBeInTheDocument();
    expect(within(screen.getByRole("row", { name: /bad@example.com/ })).getByText("Failed")).toBeInTheDocument();
    expect(mocked.listEmails).toHaveBeenLastCalledWith({ status: "sent", page: 1, pageSize: 20 }, expect.any(AbortSignal));
  });

  it("shows an empty state with a Compose action, and an error toast when loading fails", async () => {
    mocked.me.mockResolvedValue({ id: "u1", name: "Ada", email: "a@x.com", avatarUrl: null });
    mocked.listEmails.mockResolvedValueOnce(page([]));
    renderAt("/dashboard");
    expect(await screen.findByText("Nothing scheduled")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Compose new email/ })).toHaveLength(2); // header + empty state

    mocked.listEmails.mockRejectedValueOnce(new ApiError(0, "NETWORK_ERROR", "Can't reach the server."));
    await userEvent.click(screen.getByRole("tab", { name: "Sent" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load sent emails");
  });

  it("when the session ends mid-use, goes to the login page instead of showing error toasts", async () => {
    mocked.me
      .mockResolvedValueOnce({ id: "u1", name: "Ada", email: "a@x.com", avatarUrl: null })
      .mockRejectedValue(new ApiError(401, "UNAUTHENTICATED", "Login required"));
    mocked.listEmails.mockRejectedValue(new ApiError(401, "UNAUTHENTICATED", "Login required"));
    renderAt("/dashboard");
    expect(await screen.findByRole("link", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't load/)).not.toBeInTheDocument();
  });
});

