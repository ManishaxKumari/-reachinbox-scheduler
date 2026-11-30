import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { cx } from "../../utils/cx";
import { AlertIcon, CheckIcon, CloseIcon, InfoIcon } from "./icons";

export type ToastTone = "success" | "error" | "info";

export interface ToastOptions {
  tone: ToastTone;
  title: string;
  description?: string;
  durationMs?: number;
}

interface ToastItem extends Required<Pick<ToastOptions, "tone" | "title" | "durationMs">> {
  id: number;
  description?: string;
}

interface ToastContextValue {
  toast: (options: ToastOptions) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const MAX_VISIBLE = 4;
const DEFAULT_DURATION_MS = 4500;
const ERROR_DURATION_MS = 7000; // errors stay a little longer: they usually need reading

// Wrap the app once; then any component can call useToast().toast({ tone, title }).
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback((options: ToastOptions) => {
    const item: ToastItem = {
      id: nextId.current++,
      tone: options.tone,
      title: options.title,
      description: options.description,
      durationMs: options.durationMs ?? (options.tone === "error" ? ERROR_DURATION_MS : DEFAULT_DURATION_MS),
    };
    // Newest at the bottom; drop the oldest when too many pile up.
    setItems((current) => [...current, item].slice(-MAX_VISIBLE));
  }, []);

  const value = useMemo(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-[min(380px,calc(100vw-32px))] flex-col gap-2">
        {items.map((item) => (
          <ToastCard key={item.id} item={item} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

const toneLook: Record<ToastTone, { icon: ReactNode; iconClass: string }> = {
  success: { icon: <CheckIcon />, iconClass: "bg-tone-green/15 text-[#7fd6a4]" },
  error: { icon: <AlertIcon />, iconClass: "bg-tone-red/15 text-[#f39087]" },
  info: { icon: <InfoIcon />, iconClass: "bg-tone-blue/15 text-[#8fb0ff]" },
};

function ToastCard({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  // Each toast removes itself after its duration.
  useEffect(() => {
    const timer = window.setTimeout(() => onDismiss(item.id), item.durationMs);
    return () => window.clearTimeout(timer);
  }, [item.id, item.durationMs, onDismiss]);

  const look = toneLook[item.tone];
  return (
    <div
      // Errors interrupt the screen reader (alert); the rest wait politely (status).
      role={item.tone === "error" ? "alert" : "status"}
      className="pointer-events-auto flex animate-toast-in items-start gap-3 rounded-2xl border border-ink-700 bg-ink-850 p-3.5 shadow-pop motion-reduce:animate-none"
    >
      <span className={cx("mt-0.5 grid size-7 shrink-0 place-items-center rounded-full", look.iconClass)}>{look.icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-base font-semibold text-ink-100">{item.title}</p>
        {item.description && <p className="mt-0.5 text-sm text-ink-400">{item.description}</p>}
      </div>
      <button
        type="button"
        onClick={() => onDismiss(item.id)}
        aria-label="Dismiss notification"
        className="grid size-7 shrink-0 place-items-center rounded-full text-ink-500 transition-colors hover:bg-ink-800 hover:text-ink-200"
      >
        <CloseIcon width={14} height={14} />
      </button>
    </div>
  );
}

export function useToast(): ToastContextValue {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast must be used inside <ToastProvider>");
  return context;
}
