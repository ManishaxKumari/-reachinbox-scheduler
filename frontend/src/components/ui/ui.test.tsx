import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { StatusBadge } from "./Badge";
import { Button } from "./Button";
import { type Column, DataTable } from "./DataTable";
import { Input } from "./Input";
import { Modal } from "./Modal";
import { ToastProvider, useToast } from "./Toast";

describe("Button", () => {
  it("is disabled and busy while loading, and does not fire clicks", async () => {
    const onClick = vi.fn();
    render(<Button loading onClick={onClick}>Schedule</Button>);
    const button = screen.getByRole("button", { name: "Schedule" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("defaults to type=button so it never submits a form by accident", () => {
    render(<Button>Go</Button>);
    expect(screen.getByRole("button")).toHaveAttribute("type", "button");
  });
});

describe("Input", () => {
  it("links the label and shows the error instead of the hint", () => {
    render(<Input label="Subject" hint="Shown to recipients" error="Subject is required" />);
    const input = screen.getByLabelText("Subject");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("Subject is required");
    expect(screen.queryByText("Shown to recipients")).not.toBeInTheDocument();
  });
});

describe("StatusBadge", () => {
  it.each([
    ["SCHEDULED", "Scheduled"],
    ["PROCESSING", "Sending"],
    ["SENT", "Sent"],
    ["FAILED", "Failed"],
  ] as const)("%s reads as %s", (status, label) => {
    render(<StatusBadge status={status} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });
});

interface Row {
  id: string;
  email: string;
}
const columns: Column<Row>[] = [
  { id: "email", header: "Email", cell: (row) => row.email },
  { id: "id", header: "Id", cell: (row) => row.id },
];

describe("DataTable", () => {
  it("shows skeleton rows while loading", () => {
    render(<DataTable caption="Emails" columns={columns} rows={[]} getRowKey={(r) => r.id} loading skeletonRows={3} />);
    expect(screen.getAllByTestId("skeleton-row")).toHaveLength(3);
    expect(screen.getByRole("table")).toHaveAttribute("aria-busy", "true");
  });

  it("shows the empty slot when there are no rows", () => {
    render(<DataTable caption="Emails" columns={columns} rows={[]} getRowKey={(r) => r.id} empty={<p>No emails yet</p>} />);
    expect(screen.getByText("No emails yet")).toBeInTheDocument();
  });

  it("renders one row per item with the column cells", () => {
    render(
      <DataTable
        caption="Emails"
        columns={columns}
        rows={[{ id: "1", email: "a@x.com" }, { id: "2", email: "b@x.com" }]}
        getRowKey={(r) => r.id}
        footer={<span>Page 1</span>}
      />,
    );
    expect(screen.getAllByRole("row")).toHaveLength(3); // header + 2
    expect(screen.getByText("b@x.com")).toBeInTheDocument();
    expect(screen.getByText("Page 1")).toBeInTheDocument();
    expect(screen.queryByTestId("skeleton-row")).not.toBeInTheDocument();
  });
});

describe("Toast", () => {
  function Trigger() {
    const { toast } = useToast();
    return <button onClick={() => toast({ tone: "error", title: "Couldn't load emails", durationMs: 1000 })}>fire</button>;
  }

  it("shows an error toast as an alert, then removes it after its duration", async () => {
    vi.useFakeTimers();
    render(<ToastProvider><Trigger /></ToastProvider>);
    act(() => screen.getByText("fire").click());
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load emails");
    act(() => vi.advanceTimersByTime(1001));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it("throws a clear error when used outside the provider", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Trigger />)).toThrow("useToast must be used inside <ToastProvider>");
  });
});

describe("Modal", () => {
  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>open</button>
        <Modal open={open} onClose={() => setOpen(false)} title="Compose new email" description="Send to a list">
          <p>form here</p>
        </Modal>
      </>
    );
  }

  it("opens with its title and closes from the close button", async () => {
    render(<Harness />);
    expect(screen.queryByText("form here")).not.toBeInTheDocument();
    await userEvent.click(screen.getByText("open"));
    expect(screen.getByText("form here")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Compose new email" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByText("form here")).not.toBeInTheDocument();
  });

  it("focuses the field marked data-autofocus when it opens (not the Close button)", () => {
    render(
      <Modal open onClose={() => {}} title="Compose">
        <Input label="Subject" data-autofocus />
      </Modal>,
    );
    expect(screen.getByLabelText("Subject")).toHaveFocus();
  });
});
