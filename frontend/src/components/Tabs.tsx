import { type KeyboardEvent, useRef } from "react";
import { cx } from "../utils/cx";

export interface TabItem<Id extends string> {
  id: Id;
  label: string;
}

// Pill segmented control, like Month / Week / Day in the reference: the active tab is the white pill.
// Follows the ARIA tabs pattern: arrow keys move between tabs, only the active one is in the Tab order.
export function Tabs<Id extends string>({
  items,
  value,
  onChange,
  label,
}: {
  items: readonly TabItem<Id>[];
  value: Id;
  onChange: (id: Id) => void;
  label: string;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  function onKeyDown(event: KeyboardEvent, index: number) {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + items.length) % items.length;
    const item = items[next];
    if (!item) return;
    onChange(item.id);
    refs.current[next]?.focus();
  }

  return (
    <div role="tablist" aria-label={label} className="inline-flex gap-1 rounded-full border border-ink-700 bg-ink-900 p-1">
      {items.map((item, index) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            ref={(el) => {
              refs.current[index] = el;
            }}
            type="button"
            role="tab"
            id={`tab-${item.id}`}
            aria-selected={active}
            aria-controls={`panel-${item.id}`}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(item.id)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={cx(
              "h-8 rounded-full px-4 text-sm transition-colors duration-150",
              active ? "bg-ink-100 font-semibold text-ink-950" : "font-medium text-ink-400 hover:text-ink-100",
            )}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
