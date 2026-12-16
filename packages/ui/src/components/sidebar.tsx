import { ChevronsUpDown, LogOut } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cn } from "../lib/cn";

/** Dark 232px rail. Composition: SidebarRoot > SidebarWorkspace, SidebarProjectSwitcher, SidebarNav > SidebarItem…, SidebarFooter. */
export function SidebarRoot({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <aside
      className={cn(
        "flex h-full w-[var(--sidebar-width)] shrink-0 flex-col gap-1 overflow-y-auto border-r border-sidebar-border bg-sidebar px-2.5 py-3 text-sidebar-fg",
        className,
      )}
      aria-label="Sidebar"
    >
      {children}
    </aside>
  );
}

/**
 * The starfield mark: five tiles forming an L, and a four-point star, in the current text colour.
 * Matches docs/img/starfield-logo.png.
 */
export function StarfieldMark({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden
      className={className}
    >
      <rect x="0.5" y="0.5" width="5.6" height="5.6" rx="1.4" />
      <rect x="0.5" y="9" width="5.6" height="5.6" rx="1.4" />
      <rect x="0.5" y="17.5" width="5.6" height="5.6" rx="1.4" />
      <rect x="9" y="17.5" width="5.6" height="5.6" rx="1.4" />
      <rect x="17.5" y="17.5" width="5.6" height="5.6" rx="1.4" />
      <path d="M15.9 0.4C16.6 5.3 18.6 7.3 23.5 8.2C18.6 9.1 16.6 11.1 15.9 16C15.2 11.1 13.2 9.1 8.3 8.2C13.2 7.3 15.2 5.3 15.9 0.4Z" />
    </svg>
  );
}

/** Brand row at the top of the rail: the mark, the lowercase wordmark, an optional trailing control. */
export function SidebarBrand({ trailing }: { trailing?: ReactNode }) {
  return (
    <div className="flex items-center gap-2 px-2 pt-1 pb-1.5 text-sidebar-fg-strong">
      <StarfieldMark />
      <span className="flex-1 text-md font-bold tracking-[-0.03em]">starfield</span>
      {trailing}
    </div>
  );
}

export function SidebarWorkspace({
  name,
  mark = name.charAt(0).toUpperCase(),
}: {
  name: string;
  mark?: string;
}) {
  return (
    <div className="flex items-center gap-2.5 px-2 pt-1.5 pb-0.5">
      <span
        aria-hidden
        className="flex size-[26px] shrink-0 items-center justify-center rounded-sm bg-accent text-sm font-semibold text-fg-on-accent"
      >
        {mark}
      </span>
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-base font-semibold text-sidebar-fg-strong">{name}</span>
        <span className="text-2xs font-medium tracking-wider text-sidebar-muted uppercase">
          Workspace
        </span>
      </div>
    </div>
  );
}

export interface SidebarProjectSwitcherProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  project: string;
  meta?: string;
  hotkey?: string;
  open?: boolean;
}

export function SidebarProjectSwitcher({
  project,
  meta,
  hotkey,
  open,
  className,
  ...props
}: SidebarProjectSwitcherProps) {
  return (
    <button
      type="button"
      aria-haspopup="menu"
      aria-expanded={open}
      className={cn(
        "my-1.5 flex w-full items-center gap-2 rounded-sm border bg-sidebar-inset px-2 py-1.5 text-left transition-colors hover:border-border-strong",
        open ? "border-accent" : "border-sidebar-border",
        className,
      )}
      {...props}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-mono text-sm font-medium text-sidebar-fg-strong">
          {project}
        </span>
        {meta ? <span className="truncate text-xs text-sidebar-muted">{meta}</span> : null}
      </span>
      {hotkey ? (
        <span className="rounded-xs border border-sidebar-border px-1 font-mono text-2xs text-sidebar-muted">
          {hotkey}
        </span>
      ) : null}
      <ChevronsUpDown className="size-3.5 text-sidebar-muted" aria-hidden />
    </button>
  );
}

export function SidebarNav({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <nav aria-label={label ?? "Primary"} className="flex flex-col gap-0.5">
      {children}
    </nav>
  );
}

export function SidebarSection({ children }: { children: ReactNode }) {
  return (
    <div className="px-2 pt-4 pb-1.5 text-xs font-medium tracking-wider text-sidebar-muted uppercase">
      {children}
    </div>
  );
}

export interface SidebarItemProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: ReactNode;
  active?: boolean;
  /** Small count pill (red) or a colored dot for attention. */
  badge?: number | string;
  dot?: "err" | "warn";
  asChild?: boolean;
}

export function SidebarItem({
  icon,
  active,
  badge,
  dot,
  className,
  children,
  ...props
}: SidebarItemProps) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex h-[34px] w-full items-center gap-2.5 rounded-sm px-2 text-left text-base transition-colors",
        active
          ? "bg-sidebar-active font-medium text-sidebar-fg-strong"
          : "text-sidebar-fg hover:bg-sidebar-active/70 hover:text-sidebar-fg-strong",
        className,
      )}
      {...props}
    >
      {active ? (
        // The 3px ink bar sits flush to the frame edge, outside the tinted row (Guidelines).
        <span
          aria-hidden
          className="absolute top-[7px] bottom-[7px] -left-[14px] w-[3px] rounded-r-[2px] bg-sidebar-fg-strong"
        />
      ) : null}
      <span className="[&>svg]:size-4" aria-hidden>
        {icon}
      </span>
      <span className="flex-1 truncate">{children}</span>
      {badge !== undefined ? (
        <span className="rounded-pill bg-err px-1.5 font-mono text-xs leading-4 text-white">
          {badge}
        </span>
      ) : dot ? (
        <span
          aria-hidden
          className={cn("size-1.5 rounded-full", dot === "err" ? "bg-err" : "bg-warn")}
        />
      ) : null}
    </button>
  );
}

export function SidebarFooter({ children }: { children: ReactNode }) {
  return (
    <div className="mt-auto flex flex-col gap-1 border-t border-sidebar-border pt-2.5">
      {children}
    </div>
  );
}

export function SidebarUser({
  name,
  role,
  initials,
  onSignOut,
}: {
  name: string;
  role: string;
  initials: string;
  onSignOut?: () => void;
}) {
  return (
    <div className="flex items-center gap-2 px-2 py-1.5">
      <span
        aria-hidden
        className="flex size-7 items-center justify-center rounded-full bg-sidebar-avatar text-xs font-bold text-sidebar-fg-strong"
      >
        {initials}
      </span>
      <span className="flex-1 truncate font-semibold">{name}</span>
      <span className="text-xs text-sidebar-muted">{role}</span>
      {onSignOut ? (
        <button
          type="button"
          aria-label="Sign out"
          title="Sign out"
          onClick={onSignOut}
          className="flex size-5 items-center justify-center rounded-xs text-sidebar-muted hover:bg-sidebar-active/70 hover:text-sidebar-fg-strong"
        >
          <LogOut className="size-3.5" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
