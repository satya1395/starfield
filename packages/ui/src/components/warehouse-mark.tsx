import { cn } from "../lib/cn";
import { Spinner } from "./misc";
import { StatusBadge } from "./status-badge";

/** Warehouse kinds the platform connects to (mirrors `ConnectionType` in contracts). */
export type Warehouse =
  | "Snowflake"
  | "BigQuery"
  | "Databricks"
  | "Redshift"
  | "Postgres"
  | "DuckDB";

export interface WarehouseStyle {
  /** Short mark drawn in the tile. */
  mark: string;
  bg: string;
  fg: string;
  /** Human label, e.g. for tooltips and pickers. */
  label: string;
}

/**
 * One visual identity per warehouse, used by every place a connection appears (lists, pickers,
 * drawers, environment cards). DuckDB has two faces: a local file, or MotherDuck.
 */
export const warehouseStyles: Record<Warehouse | "MotherDuck", WarehouseStyle> = {
  Snowflake: { mark: "❄", bg: "#29b5e8", fg: "#ffffff", label: "Snowflake" },
  BigQuery: { mark: "BQ", bg: "#4285f4", fg: "#ffffff", label: "BigQuery" },
  Databricks: { mark: "DB", bg: "#ff3621", fg: "#ffffff", label: "Databricks" },
  Redshift: { mark: "RS", bg: "#8c4fff", fg: "#ffffff", label: "Redshift" },
  Postgres: { mark: "PG", bg: "#336791", fg: "#ffffff", label: "Postgres" },
  DuckDB: { mark: "DK", bg: "#fff100", fg: "#1f1f1f", label: "DuckDB" },
  MotherDuck: { mark: "MD", bg: "#ffde59", fg: "#1f1f1f", label: "MotherDuck" },
};

/** Picks the face for a connection: a DuckDB connection whose target is `md:` is MotherDuck. */
export function warehouseStyle(
  warehouse: Warehouse,
  opts?: { motherduck?: boolean },
): WarehouseStyle {
  return warehouse === "DuckDB" && opts?.motherduck
    ? warehouseStyles.MotherDuck
    : warehouseStyles[warehouse];
}

/** Props for `PickerItem.icon/iconBg/iconFg` so pickers render the same mark. */
export function warehousePickerIcon(warehouse: Warehouse, opts?: { motherduck?: boolean }) {
  const s = warehouseStyle(warehouse, opts);
  return { icon: s.mark, iconBg: s.bg, iconFg: s.fg };
}

const sizes = {
  sm: "size-6 text-2xs",
  md: "size-8 text-2xs",
  lg: "size-[34px] text-xs",
} as const;

export interface WarehouseMarkProps {
  warehouse: Warehouse;
  /** Show the MotherDuck face for a DuckDB connection backed by `md:`. */
  motherduck?: boolean;
  size?: keyof typeof sizes;
  className?: string;
}

/** Square tile with the warehouse's mark and colour; `title` carries the full name. */
export function WarehouseMark({
  warehouse,
  motherduck,
  size = "md",
  className,
}: WarehouseMarkProps) {
  const s = warehouseStyle(warehouse, { motherduck });
  return (
    <span
      role="img"
      aria-label={s.label}
      title={s.label}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-sm font-bold leading-none",
        sizes[size],
        className,
      )}
      style={{ background: s.bg, color: s.fg }}
    >
      {s.mark}
    </span>
  );
}

export type ConnectionHealth = "connected" | "failed" | "testing" | "untested";

export interface ConnectionStatusProps {
  status: ConnectionHealth;
  /** Shown after the badge (last test message, time). */
  detail?: string;
  /**
   * Let the detail wrap onto further lines instead of truncating. A table row truncates (the
   * full text is the title); the drawer wraps, because a failed test's message is the diagnosis
   * and it is often longer than the drawer is wide.
   */
  wrap?: boolean;
  className?: string;
}

/** Outcome of the last connection test, rendered the same way everywhere. */
export function ConnectionStatus({ status, detail, wrap, className }: ConnectionStatusProps) {
  return (
    <span
      className={cn(
        "inline-flex min-w-0 gap-2 text-xs",
        wrap ? "items-start" : "items-center",
        className,
      )}
    >
      {status === "testing" ? (
        <span className="flex shrink-0 items-center gap-1.5 text-fg-subtle">
          <Spinner /> Testing…
        </span>
      ) : status === "connected" ? (
        <StatusBadge status="ok">Connected</StatusBadge>
      ) : status === "failed" ? (
        <StatusBadge status="err">Test failed</StatusBadge>
      ) : (
        <StatusBadge status="neutral">Untested</StatusBadge>
      )}
      {detail && status !== "testing" ? (
        <span
          title={wrap ? undefined : detail}
          className={cn(
            "min-w-0",
            wrap ? "break-words whitespace-pre-wrap" : "truncate",
            status === "failed" ? "text-err-fg" : "text-fg-subtle",
          )}
        >
          {detail}
        </span>
      ) : null}
    </span>
  );
}
