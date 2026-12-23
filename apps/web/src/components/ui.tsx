import type { ComponentPropsWithRef, HTMLAttributes, ReactNode } from "react";

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/* ─────────────────────────── Button ─────────────────────────── */

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "outline";
export type ButtonSize = "sm" | "md" | "lg";

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    "bg-accent text-accent-ink shadow-[0_10px_30px_-12px_var(--c-accent)] hover:brightness-105 active:brightness-95",
  secondary: "bg-surface-2 text-fg border border-line hover:border-line-strong",
  ghost: "bg-transparent text-muted hover:text-fg hover:bg-surface-2",
  danger: "bg-danger-soft text-danger border border-danger/25 hover:border-danger/45",
  outline: "bg-transparent text-fg border border-line-strong hover:bg-surface-2",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: "h-9 px-3.5 text-[0.85rem] gap-1.5 rounded-xl",
  md: "h-11 px-5 text-[0.95rem] gap-2 rounded-2xl",
  lg: "h-13 px-6 text-base gap-2.5 rounded-2xl",
};

export interface ButtonStyleOptions {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  className?: string;
}

export function buttonClasses(options: ButtonStyleOptions = {}): string {
  const { variant = "primary", size = "md", fullWidth = false, className } = options;
  return cx(
    "inline-flex items-center justify-center font-medium tracking-[-0.01em] transition-all duration-150 select-none",
    "disabled:opacity-45 disabled:pointer-events-none disabled:saturate-50",
    VARIANT_CLASSES[variant],
    SIZE_CLASSES[size],
    fullWidth && "w-full",
    className,
  );
}

export interface ButtonProps extends ComponentPropsWithRef<"button">, ButtonStyleOptions {
  loading?: boolean;
  icon?: ReactNode;
}

export function Button({
  variant,
  size,
  fullWidth,
  className,
  loading = false,
  icon,
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={buttonClasses({ variant, size, fullWidth, className })}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <Spinner className="h-4 w-4" /> : icon}
      {children}
    </button>
  );
}

/* ─────────────────────────── Spinner ─────────────────────────── */

export function Spinner({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg className={cx("animate-spin-slow", className)} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

/* ─────────────────────────── Card ─────────────────────────── */

export function Card({
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { children: ReactNode }) {
  return (
    <div className={cx("card", className)} {...rest}>
      {children}
    </div>
  );
}

/* ─────────────────────────── Badge ─────────────────────────── */

export type BadgeTone = "neutral" | "accent" | "ok" | "warn" | "danger" | "violet";

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: "bg-surface-2 text-muted border-line",
  accent: "bg-accent-soft text-accent border-accent/25",
  ok: "bg-accent-soft text-ok border-ok/25",
  warn: "bg-warn/10 text-warn border-warn/25",
  danger: "bg-danger-soft text-danger border-danger/25",
  violet: "bg-violet/10 text-violet border-violet/25",
};

export function Badge({
  tone = "neutral",
  children,
  className,
  dot = false,
  title,
}: {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
  dot?: boolean;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cx(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium tracking-[-0.005em] whitespace-nowrap",
        TONE_CLASSES[tone],
        className,
      )}
    >
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />}
      {children}
    </span>
  );
}

/* ─────────────────────────── ProgressBar ─────────────────────────── */

export function ProgressBar({
  value,
  indeterminate = false,
  className,
  label,
}: {
  /** 0-100, or null for indeterminate. */
  value: number | null;
  indeterminate?: boolean;
  className?: string;
  label?: string;
}) {
  const indeterminateNow = indeterminate || value === null;
  const width = indeterminateNow ? 40 : Math.max(0, Math.min(100, value ?? 0));
  return (
    <div
      className={cx("progress-track h-2 w-full", className)}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminateNow ? undefined : Math.round(width)}
    >
      <div
        className={cx("progress-fill", indeterminateNow && "is-indeterminate")}
        style={{ width: `${width}%` }}
      />
    </div>
  );
}

/* ─────────────────────────── Alert / Notice ─────────────────────────── */

export type NoticeTone = "info" | "danger" | "warn" | "ok";

const NOTICE_CLASSES: Record<NoticeTone, string> = {
  info: "border-line bg-surface-2/70 text-muted",
  danger: "border-danger/25 bg-danger-soft text-danger",
  warn: "border-warn/25 bg-warn/10 text-warn",
  ok: "border-ok/25 bg-accent-soft text-ok",
};

export function Notice({
  tone = "info",
  icon,
  children,
  className,
  action,
}: {
  tone?: NoticeTone;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
  action?: ReactNode;
}) {
  return (
    <div
      className={cx(
        "flex items-start gap-3 rounded-2xl border px-4 py-3 text-sm leading-relaxed",
        NOTICE_CLASSES[tone],
        className,
      )}
      role={tone === "danger" ? "alert" : "status"}
    >
      {icon && <span className="mt-0.5 shrink-0 text-base">{icon}</span>}
      <div className="min-w-0 flex-1">{children}</div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/* ─────────────────────────── Section heading ─────────────────────────── */

export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p
      className={cx(
        "text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-faint",
        className,
      )}
    >
      {children}
    </p>
  );
}
