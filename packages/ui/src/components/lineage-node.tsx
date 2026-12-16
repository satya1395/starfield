import { cn } from "../lib/cn";
import { type Status, StatusDot } from "./status-dot";

export interface LineageNodeProps {
  /** dbt node name, shown in mono — the graph's vocabulary. */
  name: string;
  /** One line under the name: "table · 99 rows", "seed · 100 rows", "view". */
  meta: string;
  status: Status;
  /** Test summary pill, e.g. "4 ✓ 1 !". Omit when the node has no tests. */
  tests?: string;
  testsTone?: "ok" | "warn" | "err";
  selected?: boolean;
  /** Outside the current +model / model+ selection: still visible, out of the way. */
  dimmed?: boolean;
  onClick?: () => void;
  onDoubleClick?: () => void;
  className?: string;
}

const pill = {
  ok: "bg-ok-subtle text-ok-fg",
  warn: "bg-warn-subtle text-warn-fg",
  err: "bg-err-subtle text-err-fg",
};

/**
 * One box in the lineage graph: status, name, what it is, and how its tests went. Fixed size
 * (200×56) so the layout can place it without measuring, and a button so the graph is usable
 * from the keyboard.
 */
export function LineageNode({
  name,
  meta,
  status,
  tests,
  testsTone = "ok",
  selected,
  dimmed,
  onClick,
  onDoubleClick,
  className,
}: LineageNodeProps) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      className={cn(
        "flex h-14 w-50 items-center gap-2.5 rounded-md border bg-surface px-3 text-left transition-colors",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        selected
          ? "border-accent shadow-[0_0_0_3px_var(--color-accent-subtle)]"
          : "border-border hover:border-border-strong",
        dimmed && "opacity-40",
        className,
      )}
    >
      <StatusDot status={status} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-mono text-sm font-medium">{name}</span>
        <span className="truncate text-xs leading-4 text-fg-subtle">{meta}</span>
      </span>
      {tests ? (
        <span
          className={cn(
            "rounded-pill px-1.5 font-mono text-2xs leading-4 font-semibold",
            pill[testsTone],
          )}
        >
          {tests}
        </span>
      ) : null}
    </button>
  );
}
