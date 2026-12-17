import { ChevronDown, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "../lib/cn";
import { Button, type ButtonProps } from "./button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "./dropdown-menu";
import type { Status } from "./status-dot";

// The composites the board repeats on every screen, built once here so screens stop
// hand-rolling them differently: a bar strip of run results, a split button, a table footer,
// an inline alert, a code block, and a facts grid.

// --- BarStrip -----------------------------------------------------------------

export interface BarStripItem {
  /** Colour by status; `neutral` draws an empty slot. */
  status: Status;
  title?: string;
  onClick?: () => void;
}

const barFill: Record<Status, string> = {
  ok: "bg-ok",
  warn: "bg-warn",
  err: "bg-err",
  neutral: "bg-surface-inset",
  running: "bg-accent",
};

/**
 * One cell per run, oldest first, newest at the right. Fixed-height bars, so a strip of 14 and
 * a strip of 30 read the same; each cell can open its run.
 */
export function BarStrip({
  items,
  height = "md",
  className,
  label,
}: {
  items: BarStripItem[];
  height?: "sm" | "md";
  className?: string;
  /** Accessible summary, e.g. "Last 14 runs · 2 failed". */
  label?: string;
}) {
  const h = height === "sm" ? "h-3.5" : "h-[14px]";
  // Cells shrink to fit the box, never the other way round: 30 runs in a 100px cell is still one
  // strip, not a spill into the next column. Dense strips use 1px gaps.
  return (
    <span
      className={cn(
        "flex items-end overflow-hidden",
        items.length > 20 ? "gap-px" : "gap-[2px]",
        h,
        className,
      )}
      aria-label={label ?? `${items.length} runs`}
    >
      {items.map((it, i) => {
        const cls = cn("h-full min-w-0 flex-1 rounded-[2px]", barFill[it.status]);
        return it.onClick ? (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: positional bars
            key={i}
            type="button"
            title={it.title}
            onClick={it.onClick}
            className={cn(cls, "hover:opacity-80")}
          />
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: positional bars
          <span key={i} title={it.title} className={cn(cls, "min-w-1")} />
        );
      })}
    </span>
  );
}

const historyStatus: Record<string, Status> = { g: "ok", w: "warn", f: "err", ".": "neutral" };

/** A "ggwf.." run-history string (g ok · w warn · f fail · . none) as a `BarStrip`. */
export function History({ history, className }: { history: string; className?: string }) {
  return (
    <BarStrip
      height="sm"
      className={cn("w-[72px]", className)}
      label={`${history.replace(/\./g, "").length} runs`}
      items={history.split("").map((c) => ({ status: historyStatus[c] ?? "neutral" }))}
    />
  );
}

// --- SplitButton --------------------------------------------------------------

export interface SplitButtonProps extends Omit<ButtonProps, "children"> {
  children: ReactNode;
  /** The menu body: DropdownMenuItem / DropdownMenuLabel elements. */
  menu: ReactNode;
  menuLabel?: string;
  menuWidth?: number;
}

/** Primary action plus a caret that opens related actions ("Run now" · overrides, other jobs). */
export function SplitButton({
  children,
  menu,
  menuLabel = "More actions",
  menuWidth = 240,
  variant = "primary",
  size = "lg",
  className,
  disabled,
  loading,
  ...props
}: SplitButtonProps) {
  return (
    <div className={cn("inline-flex", className)}>
      <Button
        variant={variant}
        size={size}
        className="rounded-r-none"
        disabled={disabled}
        loading={loading}
        {...props}
      >
        {children}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant={variant}
            size={size}
            aria-label={menuLabel}
            disabled={disabled}
            className={cn(
              "rounded-l-none px-1.5",
              variant === "primary" ? "border-l border-l-[rgba(255,255,255,0.25)]" : "border-l-0",
            )}
          >
            <ChevronDown className="size-3.5" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" style={{ width: menuWidth }}>
          {menu}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

// --- TableFooter ----------------------------------------------------------------

/**
 * "Showing 14 of 142 models." with an optional action ("Show all") and pager. Same row on
 * every table the board paginates; sits inside a Card as its footer or below a Table.
 */
export function TableFooter({
  shown,
  total,
  noun,
  action,
  pager,
  className,
}: {
  shown: number;
  total: number;
  noun: string;
  action?: ReactNode;
  pager?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-3 border-t border-border-subtle px-4 py-2 text-sm text-fg-muted",
        className,
      )}
    >
      <span>
        Showing {shown} of {total} {noun}.
      </span>
      {action}
      <span className="flex-1" />
      {pager}
    </div>
  );
}

// --- Alert ------------------------------------------------------------------------

/**
 * Inline, dismissible notice at the point of action: a refusal, a failure, a warning that stays
 * until the reader closes it. Toasts are for confirmations; this is for what needs reading.
 */
export function Alert({
  tone = "err",
  title,
  children,
  action,
  onDismiss,
  className,
}: {
  /** "neutral" is for what is simply so, with nothing wrong: no accent bar, not announced. */
  tone?: "err" | "warn" | "ok" | "accent" | "neutral";
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  className?: string;
}) {
  const cls = {
    err: "bg-err-subtle border-err-border text-err-fg border-l-err",
    warn: "bg-warn-subtle border-warn-border text-warn-fg border-l-warn",
    ok: "bg-ok-subtle border-ok-border text-ok-fg border-l-ok",
    accent: "bg-accent-subtle border-accent-border text-accent-fg border-l-accent",
    neutral: "bg-canvas border-border text-fg",
  }[tone];
  return (
    <div
      role={tone === "neutral" ? "note" : "alert"}
      className={cn(
        "flex items-start gap-3 rounded-md border px-3.5 py-3 text-sm",
        tone !== "neutral" && "border-l-[3px]",
        cls,
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {title ? <span className="font-semibold">{title}</span> : null}
        {children ? <span>{children}</span> : null}
      </div>
      {action}
      {onDismiss ? (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onDismiss}
          className="-m-1 rounded-xs p-1 opacity-70 hover:opacity-100"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

/** Keeps a dismissible message in state: `[message, show, clear]`. */
export function useAlert(): [string | null, (m: string) => void, () => void] {
  const [message, setMessage] = useState<string | null>(null);
  return [message, setMessage, () => setMessage(null)];
}

// --- CodeBlock ----------------------------------------------------------------------

/** Mono block on the console ramp: a curl to copy, an ALTER USER to paste. */
export function CodeBlock({
  children,
  className,
  copyText,
  maxLines,
}: {
  children: ReactNode;
  className?: string;
  /** Text with more lines than this starts cut to it, with a button that shows the rest. */
  maxLines?: number;
  /** When set, a Copy button puts this text on the clipboard. */
  copyText?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [all, setAll] = useState(false);
  const lines = maxLines && typeof children === "string" ? children.split("\n") : [];
  const cut = !all && maxLines !== undefined && lines.length > maxLines;
  return (
    <div className={cn("relative rounded-md bg-console text-console-fg", className)}>
      <pre className="overflow-x-auto px-4 py-3 font-mono text-sm leading-5 whitespace-pre-wrap">
        {cut ? lines.slice(0, maxLines).join("\n") : children}
      </pre>
      {cut ? (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="w-full rounded-b-md border-t border-console-border px-4 py-2 text-left text-xs font-medium text-console-fg-strong hover:bg-console-line-hover"
        >
          Show all {lines.length} lines
        </button>
      ) : null}
      {copyText ? (
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(copyText).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
          className="absolute top-2 right-2 rounded-xs border border-console-border px-1.5 text-xs text-console-fg-strong hover:bg-console-line-hover"
        >
          {copied ? "Copied" : "Copy"}
        </button>
      ) : null}
    </div>
  );
}

// --- FactsGrid ---------------------------------------------------------------------

/** Label / value rows in a fixed label column (run config, repository facts, access). */
export function FactsGrid({
  rows,
  labelWidth = 110,
  className,
}: {
  rows: { label: string; value: ReactNode; mono?: boolean }[];
  labelWidth?: number;
  className?: string;
}) {
  return (
    <dl
      className={cn("grid items-baseline gap-x-3 gap-y-1.5 text-sm", className)}
      style={{ gridTemplateColumns: `${labelWidth}px minmax(0, 1fr)` }}
    >
      {rows.map((r) => (
        <div key={r.label} className="contents">
          <dt className="text-fg-subtle">{r.label}</dt>
          <dd className={cn("min-w-0 text-fg", r.mono && "font-mono text-xs")}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
