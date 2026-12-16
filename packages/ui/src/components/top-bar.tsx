import { Bell, BookOpen, ChevronDown, Search } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cn } from "../lib/cn";
import { Kbd } from "./misc";
import { type Status, StatusDot } from "./status-dot";

export function TopBar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <header
      className={cn(
        "flex h-[var(--topbar-height)] items-center gap-3 border-b border-border bg-surface px-7",
        className,
      )}
    >
      {children}
    </header>
  );
}

export interface Crumb {
  /** Stable key when the label is not a plain string. */
  key?: string;
  label: ReactNode;
  onClick?: () => void;
  mono?: boolean;
}

export function Breadcrumbs({ items }: { items: Crumb[] }) {
  return (
    <nav
      aria-label="Breadcrumb"
      className="flex items-center gap-1.5 whitespace-nowrap text-fg-muted"
    >
      {items.map((c, i) => {
        const last = i === items.length - 1;
        const label =
          c.onClick && !last ? (
            <button
              type="button"
              onClick={c.onClick}
              className={cn("hover:text-fg", c.mono && "font-mono")}
            >
              {c.label}
            </button>
          ) : (
            <span
              aria-current={last ? "page" : undefined}
              className={cn(last && "font-medium text-fg", c.mono && "font-mono")}
            >
              {c.label}
            </span>
          );
        return (
          <span key={c.key ?? String(c.label)} className="flex items-center gap-1.5">
            {i > 0 ? (
              <span aria-hidden className="text-border-strong">
                /
              </span>
            ) : null}
            {label}
          </span>
        );
      })}
    </nav>
  );
}

export interface EnvironmentPillProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  name: string;
  /** Non-production scope renders amber. */
  production?: boolean;
  /** Static (inherited from a run) has no chevron and is not a button. */
  readOnly?: boolean;
  open?: boolean;
}

/** Environment scope control shown after the breadcrumb on environment-bound screens. */
export function EnvironmentPill({
  name,
  production = true,
  readOnly,
  open,
  className,
  ...props
}: EnvironmentPillProps) {
  const cls = cn(
    "ml-2 flex h-7 shrink-0 items-center gap-1.5 rounded-pill border px-2.5 text-sm font-medium whitespace-nowrap",
    production
      ? "border-border bg-surface text-fg"
      : "border-warn-border bg-warn-subtle text-warn-fg",
    open && "border-accent",
    className,
  );
  const status: Status = production ? "ok" : "warn";
  if (readOnly) {
    return (
      <span className={cn(cls, "bg-surface-subtle")}>
        <StatusDot status={status} className="size-[7px]" />
        {name}
        <span className="text-xs font-normal text-fg-subtle">run environment</span>
      </span>
    );
  }
  return (
    <button type="button" aria-haspopup="menu" aria-expanded={open} className={cls} {...props}>
      <StatusDot status={status} className="size-[7px]" />
      {production ? name : `Viewing ${name}`}
      <ChevronDown className="size-3" aria-hidden />
    </button>
  );
}

export function TopBarSearch({
  onClick,
  placeholder = "Search models, runs, tests…",
}: {
  onClick: () => void;
  placeholder?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-8 w-[280px] items-center gap-2 rounded-sm border border-border bg-surface px-2.5 text-left text-fg-subtle hover:border-border-strong"
    >
      <Search className="size-3.5" aria-hidden />
      <span className="flex-1 truncate">{placeholder}</span>
      <Kbd>⌘K</Kbd>
    </button>
  );
}

export function TopBarIconButton({
  unread,
  label,
  children,
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { unread?: boolean; label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      className={cn(
        "relative flex size-8 items-center justify-center rounded-sm text-fg-muted hover:bg-surface-inset hover:text-fg",
        className,
      )}
      {...props}
    >
      {children}
      {unread ? (
        <span
          aria-hidden
          className="absolute top-1.5 right-[7px] size-[7px] rounded-full border-[1.5px] border-surface bg-err"
        />
      ) : null}
    </button>
  );
}

export const TopBarBell = (
  props: Omit<Parameters<typeof TopBarIconButton>[0], "children" | "label">,
) => (
  <TopBarIconButton label="Notifications" {...props}>
    <Bell className="size-4" aria-hidden />
  </TopBarIconButton>
);

export const TopBarDocs = (props: ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button
    type="button"
    className="flex h-8 items-center gap-1.5 rounded-sm px-2.5 font-medium text-fg-muted hover:bg-surface-inset hover:text-fg"
    {...props}
  >
    <BookOpen className="size-4" aria-hidden /> Docs
  </button>
);
