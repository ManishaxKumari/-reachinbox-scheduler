import type { ReactNode, TextareaHTMLAttributes } from "react";
import { cx } from "../../utils/cx";
import { controlClasses, Field } from "./Field";

export interface TextareaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "id"> {
  label: string;
  hint?: ReactNode;
  error?: string;
}

export function Textarea({ label, hint, error, className, rows = 5, ...rest }: TextareaProps) {
  return (
    <Field label={label} hint={hint} error={error} className={className}>
      {({ id, describedBy, invalid }) => (
        <textarea
          id={id}
          rows={rows}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          className={cx(controlClasses(invalid), "resize-y py-2.5 leading-relaxed")}
          {...rest}
        />
      )}
    </Field>
  );
}
