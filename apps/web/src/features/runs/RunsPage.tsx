import type { RunListItem, RunsQuery } from "@starfield/contracts";
import {
  Badge,
  Button,
  Card,
  cn,
  PageHeader,
  SearchInput,
  SegmentedControl,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableCellStack,
  TableEmpty,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  toast,
} from "@starfield/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ChevronDown, Download } from "lucide-react";
import { useEffect, useState } from "react";
import { Avatar } from "@/features/shared/Avatar";
import { FilterMenu } from "@/features/shared/FilterMenu";
import { useProjectNav } from "@/features/shell/useProjectNav";
import { track } from "@/lib/analytics";
import { runsQuery, useActiveRuns, useRunAction, useTriggerRun } from "@/lib/api/queries";
import { useCanEdit } from "@/lib/role";
import { runLabel, runStatus } from "@/lib/status";
import { RunNowMenu } from "./RunNowMenu";
import { RunsPerDay } from "./RunsPerDay";

export type RunsFilters = Omit<RunsQuery, "env" | "pageSize">;

export function RunsPage({
  workspace,
  project,
  env,
  filters,
  onFilters,
}: {
  workspace: string;
  project: string;
  env: string;
  filters: RunsFilters;
  onFilters: (patch: Partial<RunsFilters>) => void;
}) {
  const go = useProjectNav(workspace, project);
  const [pageSize, setPageSize] = useState(12);
  const query: RunsQuery = { ...filters, env, pageSize };
  const { data } = useSuspenseQuery(runsQuery(workspace, project, query));
  const active = useActiveRuns(workspace, project, env);
  const trigger = useTriggerRun(workspace, project);
  // A project viewer reads the run history; Run now and the per-row Cancel go away.
  const canEdit = useCanEdit(workspace, project);
  const mainJob = data.mainJob;

  // Debounced search box → URL.
  const [q, setQ] = useState(filters.q);
  useEffect(() => setQ(filters.q), [filters.q]);
  useEffect(() => {
    if (q === filters.q) return;
    const t = setTimeout(() => onFilters({ q, page: 1 }), 250);
    return () => clearTimeout(t);
  }, [q, filters.q, onFilters]);

  const set = (patch: Partial<RunsFilters>) => onFilters({ ...patch, page: 1 });
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const from = data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1;
  const to = Math.min(data.total, data.page * data.pageSize);
  const quick =
    filters.status === "failed" || filters.status === "running" ? filters.status : "all";
  const fmt = (ms: number | null) => {
    if (ms === null) return "—";
    const s = Math.round(ms / 1000);
    if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
    return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
  };
  const exportCsv = () => {
    const head = [
      "run",
      "job",
      "trigger",
      "status",
      "result",
      "duration",
      "started",
      "commit",
      "by",
    ];
    const esc = (v: string | number | null) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = data.items.map((r) =>
      [
        r.number,
        r.job,
        r.trigger,
        r.status,
        r.result,
        r.duration,
        r.when,
        r.commit,
        r.triggeredBy.name,
      ]
        .map(esc)
        .join(","),
    );
    const blob = new Blob([[head.join(","), ...lines].join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `runs-${project}-${env}-${filters.range}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <>
      <PageHeader
        title="Runs"
        meta={
          <span className="text-fg-subtle">
            {data.totalAll.toLocaleString()} total · {data.running} running
          </span>
        }
        actions={
          <>
            <Button size="xl" onClick={exportCsv}>
              <Download className="size-4" aria-hidden /> Export CSV
            </Button>
            {canEdit && mainJob ? (
              <RunNowMenu
                jobName={mainJob.name}
                running={active.runs.some((r) => r.jobId === mainJob.id)}
                pending={trigger.isPending}
                onChooseJob={() => go("jobs")}
                onRun={(commands) =>
                  trigger.mutate(
                    { jobId: mainJob.id, environmentSlug: env, commands },
                    {
                      onSuccess: (r) => {
                        toast.success(`Started ${mainJob.name} #${r.number}`, {
                          action: { label: "Open run", onClick: () => go(`runs/${r.id}`) },
                        });
                        track("run_started", { workspace, project });
                      },
                    },
                  )
                }
              />
            ) : null}
          </>
        }
      />

      {/* Filters sit above the summary as a bare row (board); the quick status segment on the right. */}
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput
          value={q}
          onValueChange={setQ}
          placeholder="Filter by run id, job or model…"
          className="w-[260px]"
          aria-label="Filter runs"
        />
        <FilterMenu
          label="Status"
          value={filters.status}
          onChange={(status) => set({ status })}
          options={[
            { value: "all", label: "All" },
            { value: "running", label: "Running" },
            { value: "succeeded", label: "Succeeded" },
            { value: "warning", label: "Warning" },
            { value: "failed", label: "Failed" },
            { value: "cancelled", label: "Cancelled" },
          ]}
        />
        <FilterMenu
          label="Job"
          mono
          value={filters.job}
          onChange={(job) => set({ job })}
          options={[
            { value: "all", label: "All jobs" },
            ...data.jobs.map((j) => ({ value: j, label: j })),
          ]}
        />
        <FilterMenu
          label="Trigger"
          value={filters.trigger}
          onChange={(trigger) => set({ trigger })}
          options={[
            { value: "all", label: "All" },
            { value: "scheduled", label: "Scheduled" },
            { value: "manual", label: "Manual" },
            { value: "ci", label: "CI" },
            { value: "merge", label: "Merge" },
          ]}
        />
        <FilterMenu
          label="Range"
          value={filters.range}
          onChange={(range) => set({ range })}
          options={[
            { value: "24h", label: "Last 24 hours" },
            { value: "7d", label: "Last 7 days" },
            { value: "30d", label: "Last 30 days" },
            { value: "90d", label: "Last 90 days" },
          ]}
        />
        <span className="flex-1" />
        <SegmentedControl<"all" | "failed" | "running">
          aria-label="Quick status filter"
          value={quick}
          onValueChange={(v) => set({ status: v })}
          options={[
            { value: "all", label: "All" },
            { value: "failed", label: "Failed" },
            { value: "running", label: "Running" },
          ]}
        />
      </div>

      <Card className="p-0">
        <div className="flex flex-wrap items-stretch">
          {(
            [
              {
                label: `Runs · ${filters.range}`,
                value: data.stats.count.toLocaleString(),
                sub: `${data.stats.perDayAvg}/day avg`,
              },
              {
                label: "Success rate",
                value: `${data.stats.successRate}%`,
                sub: `${data.stats.failed} failed · ${data.stats.warned} warning${data.stats.warned === 1 ? "" : "s"}`,
                tone: data.stats.failed ? "err" : "ok",
              },
              {
                label: "Median duration",
                value: fmt(data.stats.medianMs),
                sub: `p95 ${fmt(data.stats.p95Ms)}`,
              },
              {
                label: "Warehouse time",
                value: fmt(data.stats.runTimeMs),
                sub: "sum of run time in the range",
              },
            ] as { label: string; value: string; sub: string; tone?: "ok" | "err" }[]
          ).map((c) => (
            <div
              key={c.label}
              className="flex min-w-[150px] flex-1 flex-col gap-0.5 border-border-subtle px-4 py-3 not-last:border-r"
            >
              <span className="text-sm font-medium text-fg-muted">{c.label}</span>
              <span
                className={cn(
                  "text-2xl leading-7 font-semibold tracking-tight",
                  c.tone === "ok" && "text-ok-fg",
                  c.tone === "err" && "text-err-fg",
                )}
              >
                {c.value}
              </span>
              <span className="text-xs text-fg-subtle">{c.sub}</span>
            </div>
          ))}
          <div className="min-w-[280px] flex-[2] px-4 py-3">
            <RunsPerDay data={data.perDay} />
          </div>
        </div>
      </Card>

      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[64px]">Run</TableHead>
              <TableHead className="w-[260px]">Job</TableHead>
              <TableHead className="w-[260px]">Status</TableHead>
              <TableHead className="w-[84px]">Duration</TableHead>
              <TableHead className="w-[130px]">
                <span className="inline-flex items-center gap-1">
                  Started <ChevronDown className="size-3" aria-hidden />
                </span>
              </TableHead>
              <TableHead className="w-[90px]">Commit</TableHead>
              <TableHead className="w-[150px]">Triggered by</TableHead>
              {/* Unsized on purpose: the slack lands here, so Logs stays at the right edge
                  while Job keeps a readable width on wide monitors. */}
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.items.length === 0 ? (
              <TableEmpty colSpan={8}>No runs match these filters.</TableEmpty>
            ) : null}
            {data.items.map((r) => (
              <RunTableRow
                key={r.id}
                run={r}
                workspace={workspace}
                project={project}
                canEdit={canEdit}
                onOpen={() => go(`runs/${r.id}`)}
              />
            ))}
          </TableBody>
        </Table>
        <TableFooter
          shown={to - from + 1}
          total={data.total}
          noun="runs"
          className="bg-surface-subtle"
          pager={
            <>
              <span>Rows per page</span>
              <FilterMenu
                label=""
                value={String(pageSize)}
                onChange={(v) => {
                  setPageSize(Number(v));
                  onFilters({ page: 1 });
                }}
                options={[
                  { value: "12", label: "12" },
                  { value: "25", label: "25" },
                  { value: "50", label: "50" },
                ]}
              />
              <Button
                size="sm"
                disabled={data.page <= 1}
                onClick={() => onFilters({ page: data.page - 1 })}
              >
                Previous
              </Button>
              <Button
                size="sm"
                disabled={data.page >= pages}
                onClick={() => onFilters({ page: data.page + 1 })}
              >
                Next
              </Button>
            </>
          }
        />
      </Card>
    </>
  );
}

function RunTableRow({
  run,
  workspace,
  project,
  canEdit,
  onOpen,
}: {
  run: RunListItem;
  workspace: string;
  project: string;
  /** False for a project viewer: the row offers Logs only, never Cancel. */
  canEdit: boolean;
  onOpen: () => void;
}) {
  const action = useRunAction(workspace, project, run.id);
  const running = run.status === "running";
  const failing = run.status === "failed";
  return (
    <TableRow
      clickable
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen();
      }}
      className={cn(running && "bg-surface-subtle")}
    >
      <TableCell mono muted>
        #{run.number}
      </TableCell>
      <TableCell>
        <TableCellStack
          primary={
            <span className="flex items-center gap-1.5">
              {run.job}
              {run.overridden ? <Badge tone="accent">Overridden</Badge> : null}
            </span>
          }
          secondary={run.trigger}
          mono
        />
      </TableCell>
      <TableCell>
        <div className="flex flex-col gap-0.5">
          <StatusText status={runStatus[run.status]}>{runLabel[run.status]}</StatusText>
          {running && run.progress ? (
            <span className="flex items-center gap-2">
              <span className="h-1 w-[110px] overflow-hidden rounded-pill bg-surface-inset">
                <span
                  className="block h-full bg-accent"
                  style={{ width: `${run.progress.pct}%` }}
                />
              </span>
              <span className="text-xs text-fg-subtle">{run.progress.label}</span>
            </span>
          ) : (
            <ResultLine
              result={run.failedStep ? `${run.failedStep} · ${run.result}` : run.result}
              failing={failing}
            />
          )}
        </div>
      </TableCell>
      <TableCell mono>{run.duration ?? "—"}</TableCell>
      <TableCell muted>{run.when}</TableCell>
      <TableCell mono muted>
        {run.commit ?? "—"}
      </TableCell>
      <TableCell>
        <span className="flex items-center gap-2 text-sm">
          <Avatar initials={run.triggeredBy.initials} name={run.triggeredBy.name} />
          <span className="truncate">{run.triggeredBy.name}</span>
        </span>
      </TableCell>
      <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
        {running && canEdit ? (
          <Button
            size="sm"
            variant="secondary"
            className="text-err-fg"
            loading={action.isPending}
            onClick={() =>
              action.mutate("cancel", { onSuccess: () => toast(`Cancelled #${run.number}`) })
            }
          >
            Cancel
          </Button>
        ) : (
          <Button size="sm" onClick={onOpen}>
            Logs
          </Button>
        )}
      </TableCell>
    </TableRow>
  );
}

/** The result line under a status: only the failing fragment is tinted (board). */
function ResultLine({ result, failing }: { result: string; failing: boolean }) {
  if (!failing) return <span className="text-xs text-fg-subtle">{result}</span>;
  const parts = result.split(" · ");
  return (
    <span className="text-xs text-fg-subtle">
      {parts.map((p, i) => (
        <span key={p} className={cn(/fail|error/i.test(p) && "font-medium text-err-fg")}>
          {i > 0 ? " · " : ""}
          {p}
        </span>
      ))}
    </span>
  );
}
