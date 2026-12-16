import type { JobSummary } from "@starfield/contracts";
import {
  Badge,
  Banner,
  Button,
  Card,
  cn,
  Drawer,
  DropdownMenuItem,
  EmptyState,
  History,
  PageHeader,
  SearchInput,
  SegmentedControl,
  SplitButton,
  StatTile,
  StatusText,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableCellStack,
  TableHead,
  TableHeader,
  TableRow,
  Toolbar,
  toast,
  WarehouseMark,
} from "@starfield/ui";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Play, Plus } from "lucide-react";
import { useState } from "react";
import { useProjectNav } from "@/features/shell/useProjectNav";
import { track } from "@/lib/analytics";
import { jobQuery, jobsQuery, projectQuery, useActiveRuns, useJobAction } from "@/lib/api/queries";
import { useCanEdit } from "@/lib/role";
import { runLabel, runStatus } from "@/lib/status";
import { JobDetailDrawer, OverrideDrawer } from "./JobDetailDrawer";
import { JobForm } from "./JobForm";

export type JobsMode = "detail" | "edit" | "override" | "new" | null;
type Segment = "all" | "scheduled" | "ci" | "paused";

export function JobsPage({
  workspace,
  project,
  env,
  jobId,
  mode,
  onMode,
}: {
  workspace: string;
  project: string;
  env: string;
  jobId: string | null;
  mode: JobsMode;
  onMode: (jobId: string | null, mode: JobsMode) => void;
}) {
  const { data } = useSuspenseQuery(jobsQuery(workspace, project, env));
  const { data: detail } = useSuspenseQuery(projectQuery(workspace, project));
  const active = useActiveRuns(workspace, project, env);
  // The drawer and the edit form load the job they show; the table row carries no drawer data.
  const { data: selectedJob } = useQuery(jobQuery(workspace, project, jobId));
  const go = useProjectNav(workspace, project);
  const act = useJobAction(workspace, project);
  // A project viewer gets the read-only screen: no New job, no row switch, no Run now, no Edit.
  const canEdit = useCanEdit(workspace, project);
  const [q, setQ] = useState("");
  const [segment, setSegment] = useState<Segment>("all");

  const envName = detail.environments.find((e) => e.slug === env)?.name ?? env;
  const needle = q.trim().toLowerCase();
  const rows = data.jobs.filter(
    (j) =>
      (!needle ||
        j.name.toLowerCase().includes(needle) ||
        j.description.toLowerCase().includes(needle)) &&
      (segment === "all" ||
        (segment === "scheduled" && j.kind === "schedule" && j.enabled) ||
        (segment === "ci" && j.kind !== "schedule") ||
        (segment === "paused" && !j.enabled)),
  );
  const count = (s: Segment) =>
    s === "all"
      ? data.jobs.length
      : data.jobs.filter((j) =>
          s === "scheduled"
            ? j.kind === "schedule" && j.enabled
            : s === "ci"
              ? j.kind !== "schedule"
              : !j.enabled,
        ).length;

  const selected = selectedJob ?? null;
  // A viewer only ever gets the read-only detail drawer, even from a hand-typed `?mode=edit`.
  const drawerMode = !canEdit && mode !== "detail" ? null : mode;
  const drawerOpen = drawerMode !== null && (drawerMode === "new" || jobId !== null);
  const close = () => onMode(null, null);
  const openRun = (id: string) => go(`runs/${id}`);
  // "Running" is live from the small active-runs poll, not from the list payload.
  const isRunning = (j: JobSummary) => j.running || active.runs.some((r) => r.jobId === j.id);

  const runNow = (j: JobSummary) =>
    act.mutate(
      { id: j.id, action: "run" },
      {
        onSuccess: (r) => {
          toast.success(
            `Started ${j.name} #${r.run?.number ?? ""}`,
            r.run
              ? { action: { label: "Open run", onClick: () => openRun(r.run?.id ?? "") } }
              : undefined,
          );
          track("run_started", { workspace, project });
        },
      },
    );

  return (
    <>
      <PageHeader
        title="Jobs"
        meta={
          <span className="text-fg-subtle">
            {data.jobs.length} jobs in {envName} · {data.jobs.filter((j) => j.enabled).length}{" "}
            active
          </span>
        }
        actions={
          canEdit ? (
            <Button variant="primary" onClick={() => onMode(null, "new")}>
              <Plus className="size-3.5" aria-hidden /> New job
            </Button>
          ) : undefined
        }
      />
      {data.schedulerPaused ? (
        <Banner tone="warn">
          Scheduler paused for this project · enabled jobs will not fire until it is resumed in
          project settings.
        </Banner>
      ) : null}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label={`Jobs · ${envName}`}
          value={data.jobs.length}
          sub={`${data.jobs.filter((j) => j.enabled).length} active · ${data.jobs.filter((j) => !j.enabled).length} paused`}
          onClick={() => setSegment("all")}
        />
        <StatTile
          label="Next scheduled run"
          value={data.stats.nextRun?.at ?? "—"}
          sub={data.stats.nextRun ? data.stats.nextRun.job : "No enabled scheduled job"}
          onClick={() => setSegment("scheduled")}
        />
        <StatTile
          label="Success rate · 30d"
          value={data.stats.successRate30d === null ? "—" : `${data.stats.successRate30d}%`}
          sub={
            data.stats.runs30d
              ? `${data.stats.failed30d} failed of ${data.stats.runs30d} runs`
              : "No runs in the last 30 days"
          }
          tone={data.stats.failed30d ? "warn" : "default"}
          onClick={() => go("runs", { search: { status: "failed" } })}
        />
        <StatTile
          label="Scheduled compute"
          value={data.stats.scheduledPerWeek ?? "—"}
          suffix={data.stats.scheduledPerWeek ? "/ wk" : undefined}
          sub="enabled cron jobs × their median duration"
        />
      </div>
      <Card>
        <Toolbar>
          <SearchInput
            value={q}
            onValueChange={setQ}
            placeholder="Filter jobs…"
            aria-label="Filter jobs"
            className="w-[280px]"
          />
          <SegmentedControl
            aria-label="Job kind"
            value={segment}
            onValueChange={(v) => setSegment(v as Segment)}
            options={[
              { value: "all", label: "All", count: count("all") },
              { value: "scheduled", label: "Scheduled", count: count("scheduled") },
              { value: "ci", label: "CI", count: count("ci") },
              { value: "paused", label: "Paused", count: count("paused") },
            ]}
          />
          <span className="flex-1" />
          <span className="text-xs text-fg-subtle">All times UTC</span>
        </Toolbar>
        {rows.length === 0 ? (
          <EmptyState
            title={data.jobs.length === 0 ? `No jobs in ${envName} yet.` : "No jobs match."}
            action={
              canEdit && data.jobs.length === 0 ? (
                <Button variant="link" onClick={() => onMode(null, "new")}>
                  + New job in this environment
                </Button>
              ) : undefined
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {canEdit ? <TableHead className="w-[48px]">On</TableHead> : null}
                <TableHead className="w-[300px]">Job</TableHead>
                <TableHead className="w-[150px]">Environment</TableHead>
                <TableHead className="w-[160px]">Schedule</TableHead>
                <TableHead className="w-[150px]">Last run</TableHead>
                <TableHead className="w-[96px]">Next run</TableHead>
                <TableHead className="w-[96px]">Last 7 runs</TableHead>
                {/* Unsized on purpose: the slack lands here, so the actions stay at the right
                    edge while Job keeps a readable width on wide monitors. */}
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((j) => (
                <TableRow
                  key={j.id}
                  clickable
                  selected={j.id === jobId}
                  onClick={() => onMode(j.id, "detail")}
                >
                  {canEdit ? (
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <Switch
                        checked={j.enabled}
                        aria-label={`${j.enabled ? "Pause" : "Resume"} ${j.name}`}
                        onCheckedChange={(on) =>
                          act.mutate(
                            { id: j.id, action: on ? "resume" : "pause" },
                            { onSuccess: () => toast(`${on ? "Resumed" : "Paused"} ${j.name}`) },
                          )
                        }
                      />
                    </TableCell>
                  ) : null}
                  <TableCell>
                    <TableCellStack primary={j.name} secondary={j.description} mono />
                  </TableCell>
                  <TableCell>
                    <span className="flex min-w-0 items-center gap-2">
                      <WarehouseMark warehouse={j.connectionType} size="sm" />
                      <span className="truncate" title={j.environmentName}>
                        {j.environmentName}
                      </span>
                      {j.dbtVersion ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            go("upgrade");
                          }}
                          title="Open the upgrade report"
                        >
                          <Badge tone="accent">Probe · dbt {j.resolvedDbtVersion}</Badge>
                        </button>
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell>
                    <TableCellStack
                      primary={
                        <span className="font-sans text-base font-normal">
                          {j.scheduleLabel}
                          {j.enabled ? "" : " · paused"}
                        </span>
                      }
                      secondary={
                        <span className="block max-w-[160px] truncate font-mono">
                          {j.cron ??
                            (j.kind === "merge"
                              ? "webhook: github push · main"
                              : "webhook: github pull_request")}
                        </span>
                      }
                    />
                  </TableCell>
                  <TableCell>
                    {isRunning(j) ? (
                      <StatusText status="running">Running</StatusText>
                    ) : j.lastRun ? (
                      <Link
                        to="/w/$workspace/p/$project/runs/$runId"
                        params={{ workspace, project, runId: j.lastRun.id }}
                        search={(prev) => prev}
                        className="group flex flex-col gap-0.5 rounded-sm"
                        title="Open run"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="flex items-center gap-1.5">
                          <StatusText status={runStatus[j.lastRun.status]}>
                            {runLabel[j.lastRun.status]}
                          </StatusText>
                          <span className="font-mono text-xs text-fg-muted group-hover:underline">
                            #{j.lastRun.number}
                          </span>
                        </span>
                        <span className="text-xs text-fg-subtle">
                          {j.lastRun.when} · {j.lastRun.duration}
                          {j.lastRun.overridden ? " · overridden" : ""}
                        </span>
                        <span
                          className={cn(
                            "truncate text-xs text-fg-subtle",
                            j.lastRun.status === "failed" && "text-err-fg",
                          )}
                        >
                          {j.lastRun.result}
                        </span>
                      </Link>
                    ) : (
                      <span className="text-fg-subtle">Never run</span>
                    )}
                  </TableCell>
                  <TableCell muted>{j.next}</TableCell>
                  <TableCell>
                    {j.history ? (
                      <History history={j.history.slice(-7)} className="w-[72px]" />
                    ) : (
                      <span className="text-xs text-fg-subtle">—</span>
                    )}
                  </TableCell>
                  {/* The column stays so the table keeps its widths; a viewer just gets no
                      controls in it. */}
                  <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                    {canEdit ? (
                      <span className="inline-flex items-center gap-1.5">
                        <SplitButton
                          variant="secondary"
                          size="sm"
                          disabled={isRunning(j)}
                          onClick={() => runNow(j)}
                          menuLabel="More run options"
                          menu={
                            <>
                              <DropdownMenuItem onSelect={() => runNow(j)}>
                                Run now
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                description="Change selectors or steps for one run"
                                onSelect={() => onMode(j.id, "override")}
                              >
                                Run with overrides…
                              </DropdownMenuItem>
                            </>
                          }
                        >
                          <Play className="size-3" aria-hidden /> Run now
                        </SplitButton>
                        <Button size="sm" onClick={() => onMode(j.id, "edit")}>
                          Edit
                        </Button>
                      </span>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      <Drawer open={drawerOpen} onOpenChange={(o) => !o && close()}>
        {drawerMode === "new" ? (
          <JobForm
            workspace={workspace}
            project={project}
            env={env}
            environments={detail.environments}
            projectLine={detail.dbtLine}
            job={null}
            existingNames={data.jobs.map((j) => j.name)}
            onClose={close}
            onSaved={(j) => onMode(j.id, "detail")}
          />
        ) : null}
        {drawerMode === "edit" && selected ? (
          <JobForm
            workspace={workspace}
            project={project}
            env={env}
            environments={detail.environments}
            projectLine={detail.dbtLine}
            job={selected}
            existingNames={data.jobs.map((j) => j.name)}
            onClose={() => onMode(selected.id, "detail")}
            onSaved={(j) => onMode(j.id, "detail")}
          />
        ) : null}
        {drawerMode === "detail" && selected ? (
          <JobDetailDrawer
            workspace={workspace}
            project={project}
            job={selected}
            canEdit={canEdit}
            onEdit={() => onMode(selected.id, "edit")}
            onOverride={() => onMode(selected.id, "override")}
            onClose={close}
            onOpenRun={openRun}
            onAllRuns={() => go("runs")}
          />
        ) : null}
        {drawerMode === "override" && selected ? (
          <OverrideDrawer
            workspace={workspace}
            project={project}
            job={selected}
            onClose={() => onMode(selected.id, "detail")}
            onOpenRun={openRun}
          />
        ) : null}
      </Drawer>
    </>
  );
}
