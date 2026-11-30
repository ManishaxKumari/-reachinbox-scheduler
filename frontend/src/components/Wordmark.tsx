import { cx } from "../utils/cx";

// The handwritten logo, like "Calmendar" in the reference.
export function Wordmark({ className }: { className?: string }) {
  return <span className={cx("font-hand leading-none text-ink-100 select-none", className)}>reachinbox</span>;
}
