import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Badge, Chip } from "./chip";
import { Field } from "./field";
import { Input, SearchInput, Textarea } from "./input";
import { SegmentedControl } from "./segmented";
import { StatusBadge, StatusText } from "./status-badge";
import { Switch, SwitchRow } from "./switch";

const meta = { title: "Primitives/Inputs" } satisfies Meta;
export default meta;
type Story = StoryObj;

export const TextInputs: Story = {
  render: () => (
    <div className="flex w-[360px] flex-col gap-4">
      <Field label="Name" hint="Lowercase letters, digits and dashes.">
        {({ id, describedBy }) => (
          <Input id={id} aria-describedby={describedBy} placeholder="e.g. nightly_marts" mono />
        )}
      </Field>
      <Field label="Schema" error="Schema is required." required>
        {({ id, describedBy, invalid }) => (
          <Input
            id={id}
            aria-describedby={describedBy}
            aria-invalid={invalid}
            mono
            defaultValue=""
          />
        )}
      </Field>
      <Field label="Commands" hint="One command per line.">
        {({ id, describedBy }) => (
          <Textarea
            id={id}
            aria-describedby={describedBy}
            mono
            defaultValue={"dbt build --exclude tag:nightly\ndbt docs generate"}
          />
        )}
      </Field>
    </div>
  ),
};

function SearchDemo() {
  const [q, setQ] = useState("");
  return (
    <SearchInput
      value={q}
      onValueChange={setQ}
      placeholder="Filter by job, model or run id…"
      trailing="⌘F"
      className="w-[280px]"
    />
  );
}
export const SearchField: Story = { render: () => <SearchDemo /> };

function SegmentedDemo() {
  const [v, setV] = useState<"all" | "failed" | "scheduled" | "ci">("all");
  return (
    <SegmentedControl
      aria-label="Run filter"
      value={v}
      onValueChange={setV}
      options={[
        { value: "all", label: "All", count: 1284 },
        { value: "failed", label: "Failed", count: 9, countTone: "err" },
        { value: "scheduled", label: "Scheduled" },
        { value: "ci", label: "CI" },
      ]}
    />
  );
}
export const Segmented: Story = { render: () => <SegmentedDemo /> };

function ChipsDemo() {
  const [sel, setSel] = useState<string[]>(["error"]);
  const toggle = (id: string) =>
    setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-1.5">
        {["Any severity", "error", "warning"].map((id) => (
          <Chip key={id} selected={sel.includes(id)} onClick={() => toggle(id)}>
            {id}
          </Chip>
        ))}
      </div>
      <div className="flex gap-1.5">
        <Chip onRemove={() => {}}>#data-alerts</Chip>
        <Chip onRemove={() => {}} mono>
          snowflake-prod
        </Chip>
      </div>
      <div className="flex gap-2">
        <Badge tone="accent">Overridden</Badge>
        <Badge tone="err">New</Badge>
        <Badge tone="warn">Flaky</Badge>
        <Badge>Muted</Badge>
      </div>
    </div>
  );
}
export const ChipsAndBadges: Story = { render: () => <ChipsDemo /> };

export const StatusBadges: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2">
        <StatusBadge status="ok">Succeeded</StatusBadge>
        <StatusBadge status="warn">Warning</StatusBadge>
        <StatusBadge status="err">Failed</StatusBadge>
        <StatusBadge status="running">Running</StatusBadge>
        <StatusBadge status="neutral">Cancelled</StatusBadge>
      </div>
      <div className="flex gap-4">
        <StatusText status="ok">Fresh</StatusText>
        <StatusText status="warn">Stale</StatusText>
        <StatusText status="err">Error</StatusText>
      </div>
    </div>
  ),
};

function SwitchDemo() {
  const [on, setOn] = useState(true);
  return (
    <div className="flex flex-col gap-3">
      <Switch aria-label="Enabled" checked={on} onCheckedChange={setOn} />
      <SwitchRow
        label="Notify on failure"
        description="Slack #data-alerts"
        checked={on}
        onCheckedChange={setOn}
      />
      <SwitchRow label="Defer to production" description="Build only modified models" disabled />
    </div>
  );
}
export const Switches: Story = { render: () => <SwitchDemo /> };
