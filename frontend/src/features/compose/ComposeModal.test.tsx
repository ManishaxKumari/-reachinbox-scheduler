import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import { api } from "../../api/endpoints";
import { ToastProvider } from "../../components/ui";
import { ComposeModal } from "./ComposeModal";

vi.mock("../../api/endpoints", () => ({ api: { scheduleEmails: vi.fn() }, authUrls: {} }));
const scheduleEmails = vi.mocked(api.scheduleEmails);

function renderModal(onScheduled = vi.fn()) {
  render(
    <ToastProvider>
      <ComposeModal open onClose={vi.fn()} onScheduled={onScheduled} />
    </ToastProvider>,
  );
  return { onScheduled, user: userEvent.setup() };
}

async function fillValidForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Subject"), "Quick question");
  await user.type(screen.getByLabelText("Body"), "Hi there");
  await user.click(screen.getByRole("button", { name: "Paste addresses instead" }));
  await user.type(screen.getByLabelText("Paste addresses"), "a@x.com, B@x.com\nb@x.com bad@nope");
}

beforeEach(() => scheduleEmails.mockReset());

describe("ComposeModal", () => {
  it("keeps Schedule disabled until the form is valid, with a live recipient count", async () => {
    const { user } = renderModal();
    const schedule = screen.getByRole("button", { name: "Schedule" });
    expect(schedule).toBeDisabled();
    expect(screen.getByText("0 email addresses detected")).toBeInTheDocument();

    await fillValidForm(user);

    expect(screen.getByText("2 email addresses detected")).toBeInTheDocument();
    expect(screen.getByText(/1 duplicate removed/)).toBeInTheDocument();
    expect(screen.getByText(/1 invalid skipped/)).toBeInTheDocument();
    expect(schedule).toBeEnabled();
  });

  it("parses an uploaded CSV file", async () => {
    const { user } = renderModal();
    const file = new File(["name,email\nAda,ada@example.com\nAlan,alan@example.com\n"], "leads.csv", { type: "text/csv" });
    await user.upload(screen.getByLabelText("Recipients"), file);
    expect(await screen.findByText("2 email addresses detected")).toBeInTheDocument();
    expect(screen.getByText("leads.csv")).toBeInTheDocument();
  });

  it("schedules with one idempotency key, reused when retrying after a failure", async () => {
    scheduleEmails
      .mockRejectedValueOnce(new ApiError(0, "NETWORK_ERROR", "Can't reach the server."))
      .mockResolvedValueOnce({ batchId: "b1", total: 2 });
    const { user, onScheduled } = renderModal();
    await fillValidForm(user);

    await user.click(screen.getByRole("button", { name: "Schedule" }));
    expect(await screen.findByText("Couldn't schedule the emails")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Schedule" }));
    await waitFor(() => expect(onScheduled).toHaveBeenCalledWith({ batchId: "b1", total: 2 }));

    const [firstRequest, firstKey] = scheduleEmails.mock.calls[0] ?? [];
    const [, secondKey] = scheduleEmails.mock.calls[1] ?? [];
    expect(firstRequest).toMatchObject({ subject: "Quick question", body: "Hi there", recipients: ["a@x.com", "b@x.com"], delayMs: 5000, hourlyLimit: 100 });
    expect(firstKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(secondKey).toBe(firstKey); // same key: the server can't create a second batch
    expect(screen.getByText("2 emails scheduled")).toBeInTheDocument();
  });

  it("shows the server's field errors next to the fields", async () => {
    scheduleEmails.mockRejectedValueOnce(
      new ApiError(400, "VALIDATION_ERROR", "Invalid request", [{ path: "hourlyLimit", message: "Too small: expected number to be >0" }]),
    );
    const { user } = renderModal();
    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: "Schedule" }));
    expect(await screen.findByText("Too small: expected number to be >0")).toBeInTheDocument();
    expect(screen.getByLabelText("Hourly limit")).toHaveAttribute("aria-invalid", "true");
  });
});
