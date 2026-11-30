import { type FormEvent, useId, useMemo, useState } from "react";
import { ApiError } from "../../api/client";
import { api } from "../../api/endpoints";
import type { ScheduleEmailsResponse } from "../../api/types";
import { Button, Input, Modal, Textarea, useToast } from "../../components/ui";
import { useAuth } from "../auth/AuthProvider";
import { formatWhen, plural } from "../../utils/format";
import { emptyRecipients, type ParsedRecipients } from "./recipients";
import { RecipientsField } from "./RecipientsField";
import { type ComposeErrors, type ComposeField, serverErrorsToFields, toLocalInputValue, validateCompose } from "./validateCompose";

const DEFAULT_START_OFFSET_MS = 5 * 60_000; // start in 5 minutes unless the user picks otherwise

export interface ComposeModalProps {
  open: boolean;
  onClose: () => void;
  onScheduled: (result: ScheduleEmailsResponse) => void;
}

// Mounted fresh for every "Compose" click (the parent changes its `key`), so the form and the
// idempotency key always start clean.
export function ComposeModal({ open, onClose, onScheduled }: ComposeModalProps) {
  const formId = useId();
  const { toast } = useToast();
  const { refresh: recheckLogin } = useAuth();

  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [recipients, setRecipients] = useState<ParsedRecipients>(emptyRecipients);
  const [startAt, setStartAt] = useState(() => toLocalInputValue(new Date(Date.now() + DEFAULT_START_OFFSET_MS)));
  const [delaySeconds, setDelaySeconds] = useState("5");
  const [hourlyLimit, setHourlyLimit] = useState("100");

  const [touched, setTouched] = useState<Set<ComposeField>>(new Set());
  const [serverErrors, setServerErrors] = useState<ComposeErrors>({});
  const [submitting, setSubmitting] = useState(false);
  // One key per compose session: a double click or a retry after a timeout can't create a second batch.
  const [idempotencyKey] = useState(() => crypto.randomUUID());

  const { errors, request } = useMemo(
    () => validateCompose({ subject, body, recipients: recipients.valid, startAt, delaySeconds, hourlyLimit }),
    [subject, body, recipients, startAt, delaySeconds, hourlyLimit],
  );

  // Show a field's error only after the user has left it (or tried to submit), not while they type.
  const errorFor = (field: ComposeField) => serverErrors[field] ?? (touched.has(field) ? errors[field] : undefined);
  const touch = (field: ComposeField) => setTouched((current) => new Set(current).add(field));
  const edit = (field: ComposeField) =>
    setServerErrors(({ [field]: _removed, ...rest }) => rest); // typing again clears the server's complaint

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!request) {
      setTouched(new Set(["subject", "body", "recipients", "startAt", "delaySeconds", "hourlyLimit"]));
      return;
    }
    setSubmitting(true);
    try {
      const result = await api.scheduleEmails(request, idempotencyKey);
      toast({
        tone: "success",
        title: `${plural(result.total, "email")} scheduled`,
        description: `First one goes out: ${formatWhen(request.startAt)}.`,
      });
      onScheduled(result);
    } catch (err) {
      if (err instanceof ApiError && err.isUnauthorized) {
        toast({ tone: "info", title: "Your session ended", description: "Sign in again to schedule these emails." });
        recheckLogin(); // ProtectedRoute takes the user to /login
        return;
      }
      if (err instanceof ApiError && err.code === "IDEMPOTENCY_KEY_REUSED") {
        // This compose session already scheduled a batch (e.g. a timed-out request that did succeed),
        // and the form was changed since. Don't send it again: point the user at what exists.
        toast({ tone: "info", title: "Already scheduled", description: err.message });
        onClose();
        return;
      }
      if (err instanceof ApiError && err.code === "VALIDATION_ERROR" && err.details.length > 0) {
        setServerErrors(serverErrorsToFields(err.details));
        toast({ tone: "error", title: "Some fields need another look", description: "The server didn't accept them." });
      } else {
        toast({ tone: "error", title: "Couldn't schedule the emails", description: err instanceof Error ? err.message : undefined });
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Compose new email"
      description="Each address gets its own email, spaced out from the start time."
      className="w-[min(640px,calc(100vw-32px))]"
      footer={
        <>
          <p className="mr-auto text-xs text-ink-400">
            {request ? `${plural(request.recipients.length, "email")} ready` : "Fill in every field to schedule"}
          </p>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} disabled={!request} loading={submitting}>Schedule</Button>
        </>
      }
    >
      <form id={formId} onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-5">
        <Input
          label="Subject"
          data-autofocus
          value={subject}
          placeholder="Quick question about your Q1 roadmap"
          maxLength={998}
          onChange={(e) => {
            setSubject(e.target.value);
            edit("subject");
          }}
          onBlur={() => touch("subject")}
          error={errorFor("subject")}
        />
        <Textarea
          label="Body"
          rows={6}
          value={body}
          placeholder="Hi there, …"
          hint="Plain text or simple HTML."
          onChange={(e) => {
            setBody(e.target.value);
            edit("body");
          }}
          onBlur={() => touch("body")}
          error={errorFor("body")}
        />
        <RecipientsField
          parsed={recipients}
          onChange={(parsed) => {
            setRecipients(parsed);
            touch("recipients");
            edit("recipients");
          }}
          error={errorFor("recipients")}
        />

        <div className="grid gap-4 sm:grid-cols-3">
          <Input
            label="Start time"
            type="datetime-local"
            value={startAt}
            onChange={(e) => {
              setStartAt(e.target.value);
              edit("startAt");
            }}
            onBlur={() => touch("startAt")}
            error={errorFor("startAt")}
          />
          <Input
            label="Delay between emails"
            type="number"
            inputMode="numeric"
            min={0}
            step={1}
            value={delaySeconds}
            hint="Seconds"
            onChange={(e) => {
              setDelaySeconds(e.target.value);
              edit("delaySeconds");
            }}
            onBlur={() => touch("delaySeconds")}
            error={errorFor("delaySeconds")}
          />
          <Input
            label="Hourly limit"
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={hourlyLimit}
            hint="Per sender; the server may cap it lower"
            onChange={(e) => {
              setHourlyLimit(e.target.value);
              edit("hourlyLimit");
            }}
            onBlur={() => touch("hourlyLimit")}
            error={errorFor("hourlyLimit")}
          />
        </div>
      </form>
    </Modal>
  );
}
