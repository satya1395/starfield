import type { Meta, StoryObj } from "@storybook/react-vite";
import { Play } from "lucide-react";
import { Button } from "./button";
import { Alert, BarStrip, CodeBlock, FactsGrid, SplitButton, TableFooter } from "./composites";
import { DropdownMenuItem, DropdownMenuLabel } from "./dropdown-menu";
import { Field } from "./field";
import { Input } from "./input";
import { Card, Meter, StatTile } from "./misc";

const meta = {
  title: "Composites/Board pieces",
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const LONG_SQL = `SELECT
  DATE_TRUNC('month', order_date) AS metric_time__month
  , SUM(amount) AS gross_sales
FROM analytics.marts.orders
GROUP BY
  DATE_TRUNC('month', order_date)`;

const strip = "ggggwgfggggwg"
  .split("")
  .map((c) => ({ status: c === "g" ? "ok" : c === "w" ? "warn" : ("err" as const) }) as const);

export const CardWithFooter: Story = {
  render: () => (
    <Card
      title="Scheduled"
      actions={
        <Button variant="link" size="sm">
          + New job
        </Button>
      }
      footer={
        <>
          <span className="size-2 rounded-full bg-ok" />
          CI on pull requests to <span className="font-mono text-xs">main</span> · slim builds
        </>
      }
      className="w-[380px]"
    >
      <ul className="divide-y divide-border-subtle">
        {[
          ["hourly_freshness", "0 * * * *", "in 22 min", "15:00"],
          ["daily_build", "0 6 * * *", "Tomorrow", "06:00"],
        ].map(([job, cron, next, at]) => (
          <li key={job} className="flex items-center gap-3 px-4 py-2.5">
            <span className="flex flex-1 flex-col">
              <span className="font-mono text-sm">{job}</span>
              <span className="font-mono text-xs text-fg-subtle">{cron} · UTC</span>
            </span>
            <span className="flex flex-col items-end">
              <span className="text-sm font-medium">{next}</span>
              <span className="text-xs text-fg-subtle">{at}</span>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  ),
};

export const TileWithHeaderLink: Story = {
  render: () => (
    <div className="grid w-[900px] grid-cols-3 gap-4">
      <StatTile
        label="Last run"
        action={<span className="font-mono text-xs text-fg-subtle">#4812</span>}
        value="Failed"
        suffix="18 min ago"
        sub="daily_build · 142 models · 2 tests failed · 6m 41s"
        tone="err"
      >
        <BarStrip items={strip} label="Last 13 runs" />
      </StatTile>
      <StatTile
        label="Data tests"
        action={
          <Button variant="link" size="sm">
            All tests
          </Button>
        }
        value={
          <>
            316<span className="font-normal text-fg-subtle">/322</span>
          </>
        }
        suffix="passing"
        sub="Production · latest result of each test, any job"
      />
      <StatTile
        label="Compute"
        value="64"
        suffix="/ 100 min"
        progress={{ value: 0.64, tone: "accent" }}
        sub="Trial · 18 days left"
      />
    </div>
  ),
};

export const Split: Story = {
  render: () => (
    <SplitButton
      menu={
        <>
          <DropdownMenuLabel>daily_build</DropdownMenuLabel>
          <DropdownMenuItem>Run now</DropdownMenuItem>
          <DropdownMenuItem>Run with overrides…</DropdownMenuItem>
          <DropdownMenuItem>Choose another job…</DropdownMenuItem>
        </>
      }
    >
      <Play className="size-3.5" aria-hidden /> Run now
    </SplitButton>
  ),
};

export const Footer: Story = {
  render: () => (
    <div className="w-[600px] rounded-md border border-border">
      <TableFooter
        shown={14}
        total={142}
        noun="models"
        action={
          <Button variant="link" size="sm">
            Show all
          </Button>
        }
      />
    </div>
  ),
};

export const InlineAlert: Story = {
  render: () => (
    <div className="flex w-[640px] flex-col gap-3">
      <Alert
        title="Project not created"
        onDismiss={() => {}}
        action={
          <Button variant="link" size="sm">
            Billing
          </Button>
        }
      >
        Your trial includes 3 projects, and they are all in use. The sample project does not count.
      </Alert>
      <Alert tone="warn" title="Key pair expires in 6 days">
        Rotate the key in Workspace → Connections before Sep 10.
      </Alert>
      <Alert tone="ok">Key rotated. The new key is in use; the old one is revoked.</Alert>
      <Alert tone="neutral" title="No SQL for Staging yet">
        It appears after the next finished run in Staging.
      </Alert>
    </div>
  ),
};

export const Code: Story = {
  render: () => (
    <CodeBlock
      className="w-[560px]"
      copyText={`curl -X POST https://app.example.com/api/… -H 'Authorization: Bearer $TOKEN'`}
    >
      {`curl -X POST https://app.example.com/api/workspaces/acme/projects/analytics/jobs/daily_build/actions \\
  -H 'Authorization: Bearer $TOKEN' -d '{"action":"run"}'`}
    </CodeBlock>
  ),
};

/** Longer text starts cut to `maxLines`. Copy always takes all of it. */
export const LongCode: Story = {
  render: () => (
    <CodeBlock className="w-[560px]" maxLines={4} copyText={LONG_SQL}>
      {LONG_SQL}
    </CodeBlock>
  ),
};

export const Facts: Story = {
  render: () => (
    <div className="w-[520px]">
      <FactsGrid
        rows={[
          { label: "Job", value: "daily_build", mono: true },
          { label: "Schedule", value: "0 6 * * * · UTC", mono: true },
          { label: "Target", value: "prod · 8 threads", mono: true },
          { label: "Warehouse", value: "ACME_PROD · XS", mono: true },
        ]}
      />
      <div className="mt-6">
        <Field label="Workspace name" layout="row" hint="Shown in the sidebar and on invites.">
          {({ id }) => <Input id={id} defaultValue="Acme Data" className="w-[260px]" />}
        </Field>
      </div>
      <Meter value={0.42} tone="warn" className="mt-6 w-[200px]" />
    </div>
  ),
};
