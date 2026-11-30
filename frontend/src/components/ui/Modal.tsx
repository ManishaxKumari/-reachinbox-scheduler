import { type ReactNode, useEffect, useId, useRef } from "react";
import { cx } from "../../utils/cx";
import { CloseIcon } from "./icons";

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}

// Built on the native <dialog>: the browser gives us focus trapping, Esc to close, the backdrop,
// and "inert" content behind it, with no extra library and correct accessibility by default.
export function Modal({ open, onClose, title, description, children, footer, className }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  // Keep the dialog in sync with the `open` prop.
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      // jsdom (tests) has no showModal(); setting the attribute is enough there.
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
      // showModal() focuses the first focusable element (our Close button). React's autoFocus runs
      // before that and gets overridden, so a field that should start focused is marked
      // data-autofocus and focused here, after the dialog is open.
      dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    } else if (!open && dialog.open) {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      // Esc: let React state decide (instead of the browser closing it behind our back).
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // A click on the dialog element itself (not its content) means the backdrop was clicked.
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className={cx(
        "m-auto w-[min(560px,calc(100vw-32px))] max-h-[calc(100vh-48px)] overflow-hidden p-0",
        "rounded-3xl border border-ink-700 bg-ink-900 text-ink-300 shadow-pop",
        "backdrop:bg-black/70 backdrop:backdrop-blur-[2px] open:animate-modal-in motion-reduce:open:animate-none",
        className,
      )}
    >
      {open && (
        <div className="flex max-h-[inherit] flex-col">
          <header className="flex items-start justify-between gap-4 px-6 pt-5 pb-4">
            <div>
              <h2 id={titleId} className="text-lg font-semibold text-ink-100">
                {title}
              </h2>
              {description && (
                <p id={descriptionId} className="mt-0.5 text-sm text-ink-400">
                  {description}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="-mr-1.5 grid size-8 place-items-center rounded-full text-ink-400 transition-colors hover:bg-ink-800 hover:text-ink-100"
            >
              <CloseIcon />
            </button>
          </header>
          <div className="overflow-y-auto px-6 pb-6">{children}</div>
          {footer && (
            <footer className="flex items-center justify-end gap-2 border-t border-ink-700/70 bg-ink-900 px-6 py-4">
              {footer}
            </footer>
          )}
        </div>
      )}
    </dialog>
  );
}
