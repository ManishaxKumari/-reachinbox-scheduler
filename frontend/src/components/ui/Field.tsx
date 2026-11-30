import { type ReactNode, useId } from "react";
import { cx } from "../../utils/cx";

// Shared label / hint / error layout for Input and Textarea (and later the file picker).
// It hands the control the ids it needs, so screen readers announce the label, hint and error.
export interface FieldProps {
  label: string;
  hint?: ReactNode;
  error?: string;
  className?: string;
  children: (control: { id: string; describedBy: string | undefined; invalid: boolean }) => ReactNode;
}

export function Field({ label, hint, error, className, children }: FieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;

  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      <label htmlFor={id} className="text-sm font-medium text-ink-200">
        {label}
      </label>
      {children({ id, describedBy, invalid: Boolean(error) })}
      {error ? (
        <p id={errorId} className="text-xs text-[#f07a70]">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="text-xs text-ink-400">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

// The look shared by every text-like control.
export const controlClasses = (invalid: boolean) =>
  cx(
    "w-full rounded-lg border bg-ink-800 px-3.5 text-base text-ink-100 placeholder:text-ink-500",
    "transition-colors duration-150 outline-none",
    "focus:border-ink-400 focus:bg-ink-800 disabled:opacity-50",
    invalid ? "border-tone-red/70" : "border-ink-700 hover:border-ink-600",
  );
