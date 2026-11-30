import { useState } from "react";
import { cx } from "../utils/cx";

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "")).toUpperCase() || "?";
}

// Google profile photo, or the person's initials if there is none or it fails to load.
export function Avatar({ name, src, className }: { name: string; src: string | null; className?: string }) {
  const [failed, setFailed] = useState(false);
  const base = cx("size-9 shrink-0 rounded-full border border-ink-700", className);

  if (!src || failed) {
    return (
      <span aria-hidden="true" className={cx(base, "grid place-items-center bg-ink-800 text-xs font-semibold text-ink-200")}>
        {initials(name)}
      </span>
    );
  }
  return (
    <img
      src={src}
      alt=""
      // Google's image server may refuse requests that send our page as the referrer.
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={cx(base, "object-cover")}
    />
  );
}
