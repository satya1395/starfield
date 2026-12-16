import type { Meta, StoryObj } from "@storybook/react-vite";
import { LineageNode } from "./lineage-node";

const meta = {
  title: "Data/LineageNode",
  component: LineageNode,
  args: { name: "orders", meta: "table · 99 rows", status: "ok" as const },
} satisfies Meta<typeof LineageNode>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Built: Story = { args: { tests: "5 ✓" } };
export const TestWarning: Story = {
  args: { status: "warn", tests: "4 ✓ 1 !", testsTone: "warn" },
};
export const Failed: Story = {
  args: { status: "err", meta: "table", tests: "3 ✓ 2 ✕", testsTone: "err" },
};
export const Seed: Story = { args: { name: "raw_orders", meta: "seed · 99 rows" } };
export const Selected: Story = { args: { tests: "5 ✓", selected: true } };
export const Dimmed: Story = { args: { tests: "5 ✓", dimmed: true } };

export const Graph: Story = {
  render: () => (
    <div className="flex items-center gap-16">
      <LineageNode name="raw_orders" meta="seed · 99 rows" status="ok" />
      <LineageNode name="stg_orders" meta="view" status="ok" tests="3 ✓" />
      <LineageNode
        name="orders"
        meta="table · 99 rows"
        status="warn"
        tests="4 ✓ 1 !"
        testsTone="warn"
        selected
      />
    </div>
  ),
};
