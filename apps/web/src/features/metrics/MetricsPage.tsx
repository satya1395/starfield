import {
  DEFAULT_AGENT_RULE,
  isHeldBack,
  type MetricHealthState,
  type MetricSummary,
} from "@starfield/contracts";
import {
  BarStrip,
  Button,
  Card,
  Drawer,
  EmptyState,
  PageHeader,
  SearchInput,
  SegmentedControl,
  StatTile,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Toolbar,
} from "@starfield/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { HeldBack } from "@/features/agents/AgentRule";
import { useOpenModel } from "@/features/lineage/nav";
import { useProjectNav } from "@/features/shell/useProjectNav";
import { metricsQuery, useActiveRuns } from "@/lib/api/queries";
import { metricLabel, metricStatus } from "@/lib/status";
import { useUrlFilter } from "@/lib/useUrlFilter";
import { MetricPanel } from "./MetricPanel";
import type { MetricSqlChoice } from "./MetricSqlSection";

/** The page's filter: one per tile; "tests" is a failed test or a test warning. */
export type MetricsFilter = "all" | "healthy" | "tests" | "old_data" | "broken";

const inFilter = (state: MetricHealthState, filter: MetricsFilter) =>
  filter === "all" ||
  (filter === "tests" ? state === "failed_test" || state === "test_warning" : state === filter);

/** One cell per finished run, oldest first, each titled with the run and the state after it. */
export function HealthStrip({
  metric,
  className = "w-[96px]",
}: {
  metric: Pick<MetricSummary, "history">;
  className?: string;
}) {
  if (metric.history.length === 0) return <span className="text-xs text-fg-subtle">No runs</span>;
  return (
    <BarStrip
      height="sm"
      className={className}
      label={`Last ${metric.history.length} runs · ${
        metric.history.filter((p) => p.state !== "healthy").length
      } not healthy`}
      items={metric.history.map((p) => ({
        status: metricStatus[p.state],
        title: `#${p.run} · ${metricLabel[p.state]}`,
      }))}
    />
  );
}

/** How often agents asked for a metric here in 7 days, and whether the rule holds it back now. */
function AgentsAsked({
  asked,
  held,
}: {
  asked: { questions: number; agents: number } | undefined;
  held: boolean;
}) {
  if (!asked && !held) return <span className="text-fg-subtle">—</span>;
  return (
    <span className="flex flex-col items-end gap-0.5">
      <span className="font-medium tabular-nums">{asked?.questions ?? 0}</span>
      {held ? (
        <HeldBack />
      ) : asked ? (
        <span className="text-xs text-fg-subtle">
          {asked.agents} {asked.agents === 1 ? "agent" : "agents"}
        </span>
      ) : null}
    </span>
  );
}

export function MetricsPage({
  workspace,
  project,
  env,
  status,
  q: urlQ,
  metric,
  sql,
  onSearch,
}: {
  workspace: string;
  project: string;
  env: string;
  status: MetricsFilter;
  q: string;
  metric: string | null;
  /** What the open panel's SQL is asked for. */
  sql: MetricSqlChoice;
  onSearch: (
    patch: {
      status?: MetricsFilter;
      q?: string;
      metric?: string | null;
    } & Partial<MetricSqlChoice>,
  ) => void;
}) {
  const { data } = useSuspenseQuery(metricsQuery(workspace, project, env));
  // Health changes when a run finishes: watch the small active-runs endpoint, which refetches the
  // list and an open panel ("metrics" keys) once the last run in flight is done.
  useActiveRuns(workspace, project, env);
  const go = useProjectNav(workspace, project);
  const openModel = useOpenModel(workspace, project);
  const [q, setQ] = useUrlFilter(urlQ, (next) => onSearch({ q: next }));

  const all = data.metrics;
  const count = (f: MetricsFilter) => all.filter((m) => inFilter(m.health.state, f)).length;
  const first = (f: MetricsFilter) => all.find((m) => inFilter(m.health.state, f));
  const needle = q.trim().toLowerCase();
  const rows = all.filter(
    (m) =>
      inFilter(m.health.state, status) &&
      (!needle ||
        m.name.toLowerCase().includes(needle) ||
        m.label.toLowerCase().includes(needle) ||
        m.models.some((x) => x.toLowerCase().includes(needle))),
  );
  const modelCount = new Set(all.flatMap((m) => m.models)).size;
  const envName = data.environment.name;
  const lastRun = data.lastRun;

  if (all.length === 0)
    return (
      <>
        <PageHeader title="Metrics" meta={<span className="text-fg-subtle">{envName}</span>} />
        <Card>
          <EmptyState
            title="This project defines no metrics yet."
            description="Metrics come from dbt's semantic layer: semantic models and metrics in the project's YAML. starfield reads them from the manifest of the next run, and shows here whether each one can be trusted right now."
          />
        </Card>
      </>
    );

  const tile = (f: MetricsFilter) => {
    const m = first(f);
    return m ? `${m.name}: ${m.health.reason ?? ""}` : "None";
  };

  return (
    <>
      <PageHeader
        title="Metrics"
        meta={
          <span className="text-fg-subtle">
            {all.length} metrics on {modelCount} {modelCount === 1 ? "model" : "models"} · {envName}
          </span>
        }
      />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Healthy"
          value={count("healthy")}
          suffix={`/ ${all.length}`}
          sub="built, and every test passed"
          onClick={() => onSearch({ status: "healthy" })}
        />
        <StatTile
          label="Test problems"
          value={count("tests")}
          sub={tile("tests")}
          tone={count("tests") ? "warn" : "default"}
          onClick={() => onSearch({ status: "tests" })}
        />
        <StatTile
          label="Old data"
          value={count("old_data")}
          sub={tile("old_data")}
          tone={count("old_data") ? "warn" : "default"}
          onClick={() => onSearch({ status: "old_data" })}
        />
        <StatTile
          label="Broken"
          value={count("broken")}
          sub={tile("broken")}
          tone={count("broken") ? "err" : "default"}
          onClick={() => onSearch({ status: "broken" })}
        />
      </div>
      <Card>
        <Toolbar>
          <SearchInput
            value={q}
            onValueChange={setQ}
            placeholder="Filter by metric or model"
            aria-label="Filter metrics"
            className="w-[220px]"
          />
          <SegmentedControl
            aria-label="Health"
            value={status}
            onValueChange={(v) => onSearch({ status: v as MetricsFilter })}
            options={[
              { value: "all", label: "All", count: count("all") },
              { value: "healthy", label: "Healthy", count: count("healthy"), countTone: "ok" },
              {
                value: "tests",
                label: "Test problems",
                count: count("tests"),
                countTone: count("tests") ? "warn" : "neutral",
              },
              {
                value: "old_data",
                label: "Old data",
                count: count("old_data"),
                countTone: count("old_data") ? "warn" : "neutral",
              },
              {
                value: "broken",
                label: "Broken",
                count: count("broken"),
                countTone: count("broken") ? "err" : "neutral",
              },
            ]}
          />
          <span className="flex-1" />
          {lastRun ? (
            <Button variant="link" size="sm" onClick={() => go(`runs/${lastRun.id}`)}>
              Last run #{lastRun.number}
            </Button>
          ) : (
            <span className="text-xs text-fg-subtle">No run in {envName} yet</span>
          )}
        </Toolbar>
        {rows.length === 0 ? (
          <EmptyState title="No metrics match these filters." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Metric</TableHead>
                <TableHead className="w-[160px]">Built on</TableHead>
                <TableHead className="w-[320px]">Now</TableHead>
                <TableHead className="w-[130px] text-right">Agents, 7 days</TableHead>
                <TableHead className="w-[120px]">Last runs</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((m) => (
                <TableRow
                  key={m.name}
                  clickable
                  selected={metric === m.name}
                  onClick={() => onSearch({ metric: m.name })}
                >
                  <TableCell>
                    <span className="flex flex-col">
                      <span className="font-mono text-sm font-medium">{m.name}</span>
                      <span className="text-xs text-fg-subtle">{m.description || m.label}</span>
                    </span>
                  </TableCell>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <span className="flex flex-wrap gap-x-2">
                      {m.models.map((x) => (
                        <Button key={x} variant="link" size="sm" onClick={() => openModel(x)}>
                          {x}
                        </Button>
                      ))}
                    </span>
                  </TableCell>
                  <TableCell>
                    <span className="flex flex-col gap-0.5">
                      <StatusText status={metricStatus[m.health.state]}>
                        {metricLabel[m.health.state]}
                      </StatusText>
                      {m.health.reason ? (
                        <span className="text-xs text-fg-subtle">{m.health.reason}</span>
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell className="text-right">
                    <AgentsAsked
                      asked={data.agents?.[m.name]}
                      held={isHeldBack(data.agentRule ?? DEFAULT_AGENT_RULE, m.health.state)}
                    />
                  </TableCell>
                  <TableCell>
                    <HealthStrip metric={m} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
      <Drawer open={metric !== null} onOpenChange={(o) => !o && onSearch({ metric: null })}>
        {metric !== null ? (
          <MetricPanel
            workspace={workspace}
            project={project}
            env={env}
            metric={metric}
            sql={sql}
            onSql={onSearch}
          />
        ) : null}
      </Drawer>
    </>
  );
}
