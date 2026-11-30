import { type DragEvent, useId, useState } from "react";
import { Textarea } from "../../components/ui";
import { cx } from "../../utils/cx";
import { plural } from "../../utils/format";
import { type ParsedRecipients, parseRecipients } from "./recipients";

const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB is far more than 5,000 addresses need

function UploadIcon() {
  return (
    <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 16V4M7 9l5-5 5 5M5 15v3a2 2 0 002 2h10a2 2 0 002-2v-3" />
    </svg>
  );
}

export interface RecipientsFieldProps {
  parsed: ParsedRecipients;
  onChange: (parsed: ParsedRecipients) => void;
  error?: string;
}

// Upload a CSV/text file (drop or browse), or paste addresses. Parsing happens in the browser,
// and the count updates live, so you see exactly who will be emailed before scheduling.
export function RecipientsField({ parsed, onChange, error }: RecipientsFieldProps) {
  const inputId = useId();
  const statusId = useId();
  const [mode, setMode] = useState<"file" | "paste">("file");
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [pasted, setPasted] = useState("");

  async function readFile(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setFileProblem("That file is over 5 MB. Split it into smaller lists.");
      return;
    }
    try {
      const text = await file.text();
      setFileProblem(null);
      setFileName(file.name);
      onChange(parseRecipients(text));
    } catch {
      setFileProblem("That file couldn't be read. Is it a plain CSV or text file?");
    }
  }

  function onDrop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setDragging(false);
    void readFile(event.dataTransfer.files[0]);
  }

  const count = parsed.valid.length;
  const problem = fileProblem ?? error;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-ink-200" id={`${inputId}-label`}>Recipients</span>
        <button
          type="button"
          onClick={() => setMode(mode === "file" ? "paste" : "file")}
          className="text-xs font-semibold text-ink-400 underline decoration-ink-600 underline-offset-4 hover:text-ink-100"
        >
          {mode === "file" ? "Paste addresses instead" : "Upload a file instead"}
        </button>
      </div>

      {mode === "file" ? (
        <label
          htmlFor={inputId}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cx(
            "flex cursor-pointer items-center gap-3.5 rounded-xl border border-dashed px-4 py-4 transition-colors",
            dragging ? "border-ink-300 bg-ink-800" : "border-ink-600 bg-ink-850 hover:border-ink-500",
            problem && "border-tone-red/60",
          )}
        >
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-ink-800 text-ink-300"><UploadIcon /></span>
          <span className="min-w-0">
            <span className="block truncate text-base font-medium text-ink-100">
              {fileName ?? "Drop a CSV or text file, or browse"}
            </span>
            <span className="block text-xs text-ink-400">
              {fileName ? "Click to choose a different file" : "Any column works: we pick out the email addresses."}
            </span>
          </span>
          <input
            id={inputId}
            type="file"
            accept=".csv,.txt,text/csv,text/plain"
            aria-labelledby={`${inputId}-label`}
            aria-describedby={statusId}
            className="sr-only"
            onChange={(event) => {
              void readFile(event.target.files?.[0]);
              event.target.value = ""; // so choosing the same file again (after editing it) fires onChange
            }}
          />
        </label>
      ) : (
        <Textarea
          label="Paste addresses"
          className="[&>label]:sr-only"
          rows={5}
          value={pasted}
          placeholder={"ada@example.com\nGrace Hopper <grace@navy.example>, alan@turing.example"}
          onChange={(event) => {
            setPasted(event.target.value);
            onChange(parseRecipients(event.target.value));
          }}
        />
      )}

      {/* Live count, announced to screen readers as it changes. */}
      <p id={statusId} aria-live="polite" className="text-xs text-ink-400">
        <span className={cx("font-semibold", count > 0 ? "text-ink-100" : "text-ink-400")}>
          {plural(count, "email address", "email addresses")} detected
        </span>
        {parsed.duplicates > 0 && <> · {plural(parsed.duplicates, "duplicate")} removed</>}
        {parsed.invalid.length > 0 && (
          <>
            {" "}· <span className="text-[#f0c57c]">{parsed.invalid.length.toLocaleString()} invalid skipped</span>{" "}
            <span className="text-ink-500">({parsed.invalid.slice(0, 3).join(", ")}{parsed.invalid.length > 3 ? ", …" : ""})</span>
          </>
        )}
      </p>
      {problem && <p className="text-xs text-[#f07a70]">{problem}</p>}
    </div>
  );
}
