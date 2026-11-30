import type { InputHTMLAttributes, ReactNode } from "react";
import { cx } from "../../utils/cx";
import { controlClasses, Field } from "./Field";

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "id"> {
  label: string;
  hint?: ReactNode;
  error?: string;
}

export function Input({ label, hint, error, className, ...rest }: InputProps) {
  return (
    <Field label={label} hint={hint} error={error} className={className}>
      {({ id, describedBy, invalid }) => (
        <input
          id={id}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          className={cx(controlClasses(invalid), "h-10")}
          {...rest}
        />
      )}
    </Field>
  );
}
