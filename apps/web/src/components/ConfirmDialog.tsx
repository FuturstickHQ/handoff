import { useEffect, useRef, type ReactNode } from "react";
import { Button, cx } from "./ui";
import { IconAlert } from "./icons";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "danger" | "primary";
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  tone = "danger",
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const confirmRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    document.addEventListener("keydown", onKey);
    const timer = window.setTimeout(() => confirmRef.current?.focus(), 30);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.clearTimeout(timer);
    };
  }, [open, busy, onCancel]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center p-4 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <button
        type="button"
        aria-label="Close dialog"
        className="absolute inset-0 cursor-default bg-black/65 backdrop-blur-md"
        onClick={() => {
          if (!busy) onCancel();
        }}
      />
      <div className="card card-sheen animate-fade-up relative w-full max-w-md overflow-hidden p-6 sm:p-7">
        <div
          className={cx(
            "mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border text-xl shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]",
            tone === "danger"
              ? "border-danger/25 bg-danger-soft text-danger"
              : "border-accent/25 bg-accent-soft text-accent",
          )}
        >
          <IconAlert />
        </div>
        <h2 id="confirm-dialog-title" className="font-display text-xl font-semibold tracking-tight text-fg">
          {title}
        </h2>
        <div className="mt-2 text-sm leading-relaxed text-muted">{description}</div>
        <div className="mt-7 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button
            ref={confirmRef}
            variant={tone === "danger" ? "danger" : "primary"}
            onClick={onConfirm}
            loading={busy}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
