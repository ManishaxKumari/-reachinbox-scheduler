import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "../../utils/cx";
import { Spinner } from "./Spinner";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean; // shows a spinner and blocks clicks, but keeps the label so the width doesn't jump
  icon?: ReactNode;
}

// Primary = the warm off-white pill from the reference ("active" tab / "Add new"), the one thing that
// should catch the eye. Everything else stays quiet on the dark background.
const variants: Record<ButtonVariant, string> = {
  primary: "bg-ink-100 text-ink-950 hover:bg-white",
  secondary: "bg-ink-800 text-ink-100 border border-ink-700 hover:bg-ink-700/70 hover:border-ink-600",
  ghost: "text-ink-300 hover:bg-ink-800 hover:text-ink-100",
  danger: "bg-tone-red/15 text-[#f07a70] border border-tone-red/30 hover:bg-tone-red/25",
};

const sizes: Record<ButtonSize, string> = {
  sm: "h-8 px-3.5 text-sm gap-1.5",
  md: "h-10 px-5 text-base gap-2",
};

export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  icon,
  disabled,
  className,
  children,
  type = "button", // never "submit" by accident inside a form
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        "inline-flex select-none items-center justify-center rounded-full font-semibold whitespace-nowrap",
        "transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-45",
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {loading ? <Spinner /> : icon}
      {children}
    </button>
  );
}
