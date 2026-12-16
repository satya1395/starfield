import type { Meta, StoryObj } from "@storybook/react-vite";
import { ConnectionStatus, type Warehouse, WarehouseMark, warehouseStyles } from "./warehouse-mark";

const meta = { title: "Data/Warehouse" } satisfies Meta;
export default meta;
type Story = StoryObj;

const warehouses: Warehouse[] = [
  "Snowflake",
  "BigQuery",
  "Databricks",
  "Redshift",
  "Postgres",
  "DuckDB",
];

export const Marks: Story = {
  render: () => (
    <div className="flex flex-col gap-4">
      {(["sm", "md", "lg"] as const).map((size) => (
        <div key={size} className="flex items-center gap-3">
          <span className="w-8 font-mono text-xs text-fg-subtle">{size}</span>
          {warehouses.map((w) => (
            <WarehouseMark key={w} warehouse={w} size={size} />
          ))}
          <WarehouseMark warehouse="DuckDB" motherduck size={size} />
        </div>
      ))}
      <div className="flex flex-wrap gap-4 text-xs text-fg-subtle">
        {Object.entries(warehouseStyles).map(([k, s]) => (
          <span key={k} className="flex items-center gap-1.5">
            <span className="size-3 rounded-sm" style={{ background: s.bg }} />
            {s.label}
          </span>
        ))}
      </div>
    </div>
  ),
};

export const Statuses: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      <ConnectionStatus status="connected" detail="Passed 2 min ago · adapter type: duckdb" />
      <ConnectionStatus
        status="failed"
        detail="FATAL: password authentication failed for user dbt"
      />
      <ConnectionStatus status="testing" />
      <ConnectionStatus status="untested" detail="Never tested" />
    </div>
  ),
};

export const ConnectionRow: Story = {
  render: () => (
    <div className="flex w-[520px] items-start gap-3 rounded-md border border-border px-4 py-3">
      <WarehouseMark warehouse="DuckDB" motherduck size="lg" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-mono text-sm font-semibold">motherduck</span>
        <span className="truncate font-mono text-xs text-fg-subtle">
          md:acme_analytics · password
        </span>
        <ConnectionStatus status="connected" detail="Passed 5 min ago" />
      </span>
    </div>
  ),
};
