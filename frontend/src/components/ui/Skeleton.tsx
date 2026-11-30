import { cx } from "../../utils/cx";

// Grey placeholder block shown while data loads. Give it the size of the content it stands in for,
// so the layout doesn't jump when the real content arrives.
export function Skeleton({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cx("block animate-pulse rounded-md bg-ink-800 motion-reduce:animate-none", className)}
    />
  );
}
