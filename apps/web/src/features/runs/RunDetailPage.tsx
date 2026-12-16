import type { LogEntry, RunDetail, RunStep, RunTestsTab } from "@starfield/contracts";
import { RunStatusUpdate, StepLogs } from "@starfield/contracts";
import {
  Badge,
  Button,
  Card,
  cn,
  FactsGrid,
  RunButton,
  SegmentedControl,
  Spinner,
  StatusBadge,
  StatusDot,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableCellStack,
  TableEmpty,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Toolbar,
  toast,
} from "@starfield/ui";
import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Check, Download, FileJson, Minus, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useOpenLineage } from "@/features/lineage/nav";
import { useProjectNav } from "@/features/shell/useProjectNav";
import { type TestModal, TestModals } from "@/features/tests/TestModals";
import { track } from "@/lib/analytics";
import {
  logStreamUrl,
  runArtifactsQuery,
  runDetailQuery,
  runModelsQuery,
  runSourcesQuery,
  runTestsQuery,
  stepLogsQuery,
  useRunAction,
  useRunStatus,
} from "@/lib/api/queries";
import { useCanEdit } from "@/lib/role";
import { runLabel, runStatus } from "@/lib/status";
import { LogViewer } from "./LogViewer";

type Tab = "logs" | "models" | "tests" | "sources" | "artifacts";

interface RunDetailProps {
  workspace: string;
  project: string;
  runId: string;
}

/**
 * Following a re-run keeps the route and changes only `runId`. The log buffer, the chosen step and
 * the stream fallback all belong to one run, so each run gets a page of its own.
 */
export function RunDetailPage(props: RunDetailProps) {
  return <RunPage key={`${props.workspace}/${props.project}/${props.runId}`} {...props} />;
}

function RunPage({ workspace, project, runId }: RunDetailProps) {
  const { data } = useSuspenseQuery(runDetailQuery(workspace, project, runId));
  const go = useProjectNav(workspace, project);
  const openLineage = useOpenLineage(workspace, project);
  const action = useRunAction(workspace, project, runId);
  // A project viewer reads the run; cancel and every re-run are hidden.
  const canEdit = useCanEdit(workspace, project);
  const [tab, setTab] = useState<Tab>("logs");
  const [step, setStep] = useState(
    () => data.steps.find((s) => s.state === "fail" || s.state === "run")?.index ?? 1,
  );
  const [flash, setFlash] = useState(0);
  const [modal, setModal] = useState<TestModal>(null);

  const run = data.run;
  const running = run.status === "running" || run.status === "queued";
  const failed = run.status === "failed" || run.status === "cancelled";
  // While the run moves, only the small status endpoint is polled.
  const live = useRunStatus(workspace, project, runId, running);
  const steps: RunStep[] = live
    ? data.steps.map((s) => {
        const u = live.steps.find((x) => x.index === s.index);
        return u ? { ...s, ...u } : s;
      })
    : data.steps;

  const logs = useStepLogs(workspace, project, runId, step, data.retries, steps);

  // Follow the running step while a re-run streams.
  const runningStep = steps.find((s) => s.state === "run")?.index;
  useEffect(() => {
    if (runningStep) setStep(runningStep);
  }, [runningStep]);

  const passedSteps = steps.filter((s) => s.state === "pass").length;

  // A re-run is a new queued run, so the page follows it: staying here would show the
  // original run, unchanged, while the work happens somewhere else.
  const act = (a: Parameters<typeof action.mutate>[0], msg: string) =>
    action.mutate(a, {
      onSuccess: (res) => {
        toast.info(msg);
        if (a !== "cancel") track("rerun_requested", { workspace, project, action: a });
        if (res.runId && res.runId !== runId) go(`runs/${res.runId}`);
      },
    });

  const failStep = steps.find((s) => s.state === "fail")?.index;
  // Download logs: every line loaded for the current step, as plain text.
  const downloadLogs = () => {
    const text = logs.entries
      .flatMap((e) => ("collapsed" in e ? e.lines : [e]))
      .map((l) => `${l.t} ${l.level} ${l.msg}`)
      .join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    a.download = `${runId}-step-${step}.log`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const jumpToError = () => {
    setTab("logs");
    if (failStep) setStep(failStep);
    setFlash((n) => n + 1);
  };

  return (
    <>
      <div className="flex flex-wrap items-start gap-4">
        <div className="flex min-w-[320px] flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-baseline gap-2.5">
            <h1 className="font-mono text-[21px] font-medium">#{run.number}</h1>
            <span className="font-mono text-lg text-fg-muted">{run.job}</span>
            <StatusBadge status={runStatus[run.status]}>{runLabel[run.status]}</StatusBadge>
            {run.overridden ? <Badge tone="accent">Overridden</Badge> : null}
          </div>
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-fg-muted">
            <span>{run.trigger}</span>
            <Dot />
            <span>Started {data.startedAt}</span>
            <Dot />
            <span>{run.when}</span>
            <Dot />
            <span>
              {running
                ? `Running · step ${runningStep ?? 1} of ${steps.length}`
                : `Ran ${data.wallDuration ?? run.duration}`}
            </span>
            <Dot />
            <span>{data.environment.name}</span>
            {data.commit.sha ? (
              <>
                <Dot />
                <span className="font-mono text-xs">{data.commit.sha}</span>
                <span>{data.commit.message}</span>
              </>
            ) : null}
            <Dot />
            <span>
              Retried {data.retries} time{data.retries === 1 ? "" : "s"}
            </span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="xl" onClick={downloadLogs}>
            <Download className="size-4" aria-hidden /> Download logs
          </Button>
          {!canEdit ? null : running ? (
            <Button
              size="xl"
              variant="danger"
              loading={action.isPending}
              onClick={() => act("cancel", "Run cancelled")}
            >
              Cancel run
            </Button>
          ) : failed ? (
            <>
              <Button size="xl" onClick={() => act("rerun_all", "Running the job again")}>
                <RefreshCw className="size-4" aria-hidden /> Re-run all
              </Button>
              <RunButton
                intent="from-failure"
                variant="primary"
                size="xl"
                loading={action.isPending}
                onClick={() => {
                  const from =
                    steps.find((s) => s.state === "fail" || s.state === "cancel")?.index ?? 1;
                  act("rerun_from_failure", `Running from step ${from}`);
                }}
              />
            </>
          ) : (
            <RunButton
              intent="again"
              variant="primary"
              size="xl"
              loading={action.isPending}
              onClick={() => act("rerun_all", "Running the job again")}
            />
          )}
        </div>
      </div>

      <StatusBanner
        banner={data.banner}
        actions={
          run.status === "failed" ? (
            <>
              <Button variant="link" size="sm" onClick={jumpToError}>
                Jump to first error
              </Button>
              <Button
                variant="link"
                size="sm"
                className="text-fg-muted"
                onClick={() => go("alerts")}
              >
                Notify a channel
              </Button>
            </>
          ) : null
        }
      />

      <Timeline
        steps={steps}
        step={step}
        startedAt={data.startedAt}
        endedAt={data.endedAt}
        wall={data.wallDuration}
        threads={data.config.target.match(/\d+ threads/)?.[0] ?? null}
        slowest={data.slowest}
        onStep={(n) => {
          setStep(n);
          setTab("logs");
        }}
      />

      <div className="grid gap-4 xl:grid-cols-[300px_minmax(0,1fr)]">
        <div className="flex flex-col gap-4">
          <Card
            title="Steps"
            meta={
              <span className="text-xs">
                {passedSteps} of {steps.length} passed
              </span>
            }
          >
            <ol>
              {steps.map((s) => (
                <li key={s.index}>
                  <button
                    type="button"
                    onClick={() => {
                      setStep(s.index);
                      setTab("logs");
                    }}
                    className={cn(
                      "flex w-full items-start gap-2.5 px-4 py-2 text-left hover:bg-hover",
                      s.state === "fail" && "bg-err-subtle/60 shadow-[inset_3px_0_0_var(--err)]",
                      step === s.index && s.state !== "fail" && "bg-selected",
                      step === s.index && "font-medium",
                    )}
                  >
                    <StepGlyph state={s.state} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex items-baseline gap-2">
                        <span
                          className={cn(
                            "truncate font-mono text-sm",
                            step === s.index && "font-semibold",
                          )}
                        >
                          {s.name}
                        </span>
                        <span className="ml-auto font-mono text-xs text-fg-subtle">
                          {s.duration ?? ""}
                        </span>
                      </span>
                      <span
                        className={cn(
                          "text-xs",
                          s.state === "fail" ? "text-err-fg" : "text-fg-subtle",
                        )}
                      >
                        {s.sub}
                      </span>
                      {s.state === "run" && s.progress !== null ? (
                        <span className="mt-1 h-1 w-full overflow-hidden rounded-pill bg-surface-inset">
                          <span
                            className="block h-full bg-accent transition-[width]"
                            style={{ width: `${s.progress}%` }}
                          />
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </Card>
          <Card
            title="Run config"
            actions={
              data.config.jobId ? (
                <Button variant="link" size="sm" onClick={() => go(`jobs/${data.config.jobId}`)}>
                  Edit job
                </Button>
              ) : null
            }
          >
            <FactsGrid
              labelWidth={96}
              className="px-4 py-3"
              rows={(
                [
                  ["Job", data.config.job],
                  ["Schedule", data.config.schedule],
                  ["Target", data.config.target],
                  ["Warehouse", data.config.warehouse],
                  ["dbt", data.config.dbt],
                  ["Command", data.config.command],
                  [
                    "Artifacts",
                    data.artifactNames.length
                      ? data.artifactNames.join(" · ") +
                        (data.counts.artifacts > data.artifactNames.length
                          ? ` · +${data.counts.artifacts - data.artifactNames.length}`
                          : "")
                      : `${data.counts.artifacts} file${data.counts.artifacts === 1 ? "" : "s"}`,
                  ],
                ] as const
              ).map(([label, v]) => ({
                label,
                mono: true,
                value: (
                  <span className="block truncate" title={v}>
                    {v}
                  </span>
                ),
              }))}
            />
          </Card>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <Card>
            <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
              <TabsList trailing="Log retention 90 days">
                <TabsTrigger value="logs">Logs</TabsTrigger>
                <TabsTrigger value="models" count={data.counts.models}>
                  Models
                </TabsTrigger>
                <TabsTrigger
                  value="tests"
                  count={data.counts.tests}
                  countTone={data.counts.testsFailed ? "err" : "neutral"}
                >
                  Tests
                </TabsTrigger>
                <TabsTrigger value="sources" count={data.counts.sources}>
                  Sources
                </TabsTrigger>
                <TabsTrigger value="artifacts" count={data.counts.artifacts}>
                  Artifacts
                </TabsTrigger>
              </TabsList>
              <TabsContent value="logs">
                <LogViewer
                  entries={logs.entries}
                  streaming={logs.streaming}
                  flashFirstError={flash}
                  steps={steps.map((s) => ({ index: s.index, name: s.name, state: s.state }))}
                  step={step}
                  onStep={setStep}
                />
              </TabsContent>
              <TabsContent value="models">
                <ModelsTab
                  workspace={workspace}
                  project={project}
                  runId={runId}
                  enabled={tab === "models"}
                  live={running}
                  onLineage={openLineage}
                />
              </TabsContent>
              <TabsContent value="tests">
                <TestsTab
                  workspace={workspace}
                  project={project}
                  runId={runId}
                  enabled={tab === "tests"}
                  running={running}
                  canEdit={canEdit}
                  setModal={setModal}
                  onLineage={openLineage}
                  onRerunFailed={() => act("rerun_failed_tests", "Running the failed tests again")}
                />
              </TabsContent>
              <TabsContent value="sources">
                <SourcesTab
                  workspace={workspace}
                  project={project}
                  runId={runId}
                  enabled={tab === "sources"}
                  live={running}
                />
              </TabsContent>
              <TabsContent value="artifacts">
                <ArtifactsTab
                  workspace={workspace}
                  project={project}
                  runId={runId}
                  enabled={tab === "artifacts"}
                  live={running}
                />
              </TabsContent>
            </Tabs>
          </Card>
        </div>
      </div>

      <TestModals
        workspace={workspace}
        project={project}
        modal={modal}
        onClose={() => setModal(null)}
      />
    </>
  );
}

/**
 * One step's log, buffered per (attempt, step) so switching steps never re-downloads a line.
 *
 * While the step is live the lines arrive over server-sent events and the polling query
 * is disabled; the stream's first `log` event backfills everything after the cursor the buffer
 * already holds, so a step switch mid-run starts the new stream at 0 and gets the step whole.
 * If the stream cannot be opened or closes for good — an old proxy, a blocked `text/event-stream`,
 * an expired session — `fallback` flips and the 700 ms poll takes over from the same cursor.
 */
function useStepLogs(
  workspace: string,
  project: string,
  runId: string,
  step: number,
  retries: number,
  steps: RunStep[],
) {
  const qc = useQueryClient();
  const [buffers, setBuffers] = useState<Record<string, { entries: LogEntry[]; since: number }>>(
    {},
  );
  const [fallback, setFallback] = useState(false);
  const key = `${retries}:${step}`;
  const buffer = buffers[key];
  const streaming = steps.find((s) => s.index === step)?.state === "run";
  // Read at stream-open time only; it must not be a dependency, or every line would reconnect.
  const sinceRef = useRef(0);
  sinceRef.current = buffer?.since ?? 0;

  const append = useCallback(
    (data: StepLogs, bufferKey: string) => {
      if (data.step !== step) return;
      setBuffers((current) => {
        const held = current[bufferKey];
        if (held && held.since >= data.nextSince) return current;
        const entries =
          data.from === 0 ? data.entries : [...(held?.entries ?? []), ...data.entries];
        return { ...current, [bufferKey]: { entries, since: data.nextSince } };
      });
    },
    [step],
  );

  const sse = streaming && !fallback && typeof EventSource !== "undefined";
  const { data } = useQuery(
    stepLogsQuery(workspace, project, runId, step, buffer?.since ?? 0, streaming, !sse),
  );
  useEffect(() => {
    if (data) append(data, key);
  }, [data, append, key]);

  useEffect(() => {
    if (!sse) return;
    const source = new EventSource(
      logStreamUrl(workspace, project, runId, step, sinceRef.current),
      {
        withCredentials: true,
      },
    );
    let failures = 0;
    const onLog = (e: MessageEvent) => {
      failures = 0;
      const parsed = StepLogs.safeParse(JSON.parse(e.data));
      if (parsed.success) append(parsed.data, key);
    };
    const onStep = (e: MessageEvent) => {
      const parsed = RunStatusUpdate.safeParse(JSON.parse(e.data));
      // Straight into the cache the status poll writes, so the Steps card follows the stream.
      if (parsed.success)
        qc.setQueryData(["run-status", workspace, project, runId], parsed.data as RunStatusUpdate);
    };
    const onDone = () => {
      // The server closes after `done`; closing here too stops EventSource reconnecting.
      source.close();
      qc.invalidateQueries({ queryKey: ["run", workspace, project, runId] });
      qc.invalidateQueries({ queryKey: ["run-status", workspace, project, runId] });
    };
    source.addEventListener("log", onLog as EventListener);
    source.addEventListener("step", onStep as EventListener);
    source.addEventListener("done", onDone);
    source.onerror = () => {
      // A dropped connection reconnects itself with `Last-Event-ID`; one that is closed for good,
      // or that keeps failing, means SSE does not work here and the poll is the answer.
      failures += 1;
      if (source.readyState === EventSource.CLOSED || failures >= 3) {
        source.close();
        setFallback(true);
      }
    };
    return () => source.close();
  }, [sse, key, step, workspace, project, runId, append, qc]);

  return { entries: buffer?.entries ?? [], streaming };
}

function Dot() {
  return (
    <span aria-hidden className="text-border-strong">
      ·
    </span>
  );
}

function StatusBanner({
  banner,
  actions,
}: {
  banner: RunDetail["banner"];
  actions?: React.ReactNode;
}) {
  const tone = {
    err: "border-err-border bg-err-subtle",
    warn: "border-warn-border bg-warn-subtle",
    ok: "border-ok-border bg-ok-subtle",
    neutral: "border-border bg-surface",
    accent: "border-accent-border bg-accent-subtle",
  }[banner.tone];
  const ring = (cls: string, glyph: string) => (
    <span
      aria-hidden
      className={cn(
        "flex size-[18px] items-center justify-center rounded-full text-2xs font-bold text-white",
        cls,
      )}
    >
      {glyph}
    </span>
  );
  const glyph = {
    err: ring("bg-err", "!"),
    warn: ring("bg-warn", "!"),
    ok: <Check className="size-4 text-ok" aria-hidden />,
    neutral: <Minus className="size-4 text-fg-subtle" aria-hidden />,
    accent: <Spinner size={14} />,
  }[banner.tone];
  return (
    <section className={cn("flex flex-wrap items-start gap-3 rounded-md border px-4 py-3", tone)}>
      <span className="mt-0.5">{glyph}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">{banner.title}</span>
        <span className="text-sm text-fg-muted">{banner.body}</span>
      </div>
      {actions ? <div className="flex items-center gap-3">{actions}</div> : null}
    </section>
  );
}

/** Where the time went: one bar per step, proportional to its duration. */
const fmtMs = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
};

function Timeline({
  steps,
  step,
  onStep,
  startedAt,
  endedAt,
  wall,
  threads,
  slowest,
}: {
  steps: RunStep[];
  step: number;
  onStep: (n: number) => void;
  startedAt?: string | null;
  endedAt?: string | null;
  wall?: string | null;
  threads?: string | null;
  slowest?: { name: string; ms: number } | null;
}) {
  const segments = steps.filter(
    (s) => s.seconds > 0 && (s.state === "pass" || s.state === "fail" || s.state === "run"),
  );
  if (segments.length === 0) return null;
  // Opacity steps of the ok colour: the sequential chart tokens are near-invisible on the warm
  // dark cards, and this reads the same in every theme.
  const ramp = ["bg-ok/45", "bg-ok/65", "bg-ok/85", "bg-ok"];
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3 text-sm">
        <span className="font-semibold">Timeline</span>
        {startedAt ? (
          <span className="font-mono text-xs text-fg-muted">
            {startedAt}
            {endedAt ? ` → ${endedAt}` : ""}
          </span>
        ) : null}
        {wall ? <span className="text-fg-subtle">· {wall} wall</span> : null}
        {threads ? <span className="text-fg-subtle">· {threads}</span> : null}
        {slowest ? (
          <span className="ml-auto text-fg-subtle">
            Slowest model: <span className="font-mono text-fg">{slowest.name}</span>{" "}
            <span className="font-mono">{fmtMs(slowest.ms)}</span>
          </span>
        ) : null}
      </div>
      <ol className="flex gap-[3px] px-4 py-3">
        {segments.map((s, i) => (
          <li key={s.index} style={{ flexGrow: Math.max(s.seconds, 6) }} className="min-w-0">
            <button
              type="button"
              onClick={() => onStep(s.index)}
              className="flex w-full flex-col gap-1 text-left"
            >
              <span
                className={cn(
                  "block h-2 w-full rounded-xs",
                  s.state === "fail"
                    ? "bg-err"
                    : s.state === "run"
                      ? "bg-accent animate-pulse"
                      : ramp[Math.min(i, ramp.length - 1)],
                )}
              />
              <span
                className={cn("truncate text-2xs", step === s.index ? "text-fg" : "text-fg-subtle")}
              >
                {s.name} · {s.duration ?? "…"}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function StepGlyph({ state }: { state: RunStep["state"] }) {
  const base = "mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-full";
  switch (state) {
    case "pass":
      return (
        <span className={cn(base, "bg-ok text-white")}>
          <Check className="size-3" strokeWidth={3} aria-hidden />
        </span>
      );
    case "fail":
      return (
        <span className={cn(base, "bg-err text-white")}>
          <X className="size-3" strokeWidth={3} aria-hidden />
        </span>
      );
    case "run":
      return (
        <span className={base}>
          <StatusDot status="running" className="size-3.5" />
        </span>
      );
    case "cancel":
      return (
        <span className={cn(base, "bg-neutral text-white")}>
          <Minus className="size-3" strokeWidth={3} aria-hidden />
        </span>
      );
    default:
      return <span className={cn(base, "border border-dashed border-border-strong")} />;
  }
}

type TabProps = {
  workspace: string;
  project: string;
  runId: string;
  enabled: boolean;
  live: boolean;
};

const emptyTab = (what: string) => (
  <p className="px-4 py-10 text-center text-sm text-fg-subtle">No {what} recorded for this run.</p>
);

const modelStatus = {
  success: "ok",
  error: "err",
  skipped: "neutral",
  running: "running",
} as const;

function ModelsTab({
  workspace,
  project,
  runId,
  enabled,
  live,
  onLineage,
}: TabProps & { onLineage: (m: string) => void }) {
  const { data } = useQuery(runModelsQuery(workspace, project, runId, enabled, live));
  const [filter, setFilter] = useState<"all" | "slowest">("all");
  const models = data?.rows ?? [];
  if (data && models.length === 0) return emptyTab("models");
  const rows = filter === "slowest" ? models.slice(0, 6) : models;
  const max = Math.max(...models.map((m) => m.seconds), 1);
  return (
    <>
      <Toolbar>
        <SegmentedControl
          aria-label="Model filter"
          value={filter}
          onValueChange={(v) => setFilter(v as typeof filter)}
          options={[
            { value: "all", label: "All" },
            { value: "slowest", label: "Slowest" },
          ]}
        />
        <span className="text-xs text-fg-subtle">
          {models.length} models · {data?.succeeded ?? 0} succeeded · {data?.errors ?? 0} errors ·{" "}
          {data?.skipped ?? 0} skipped
        </span>
      </Toolbar>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Model</TableHead>
            <TableHead className="w-[110px]">Status</TableHead>
            <TableHead className="w-[110px]">Materialized</TableHead>
            <TableHead className="w-[120px]">Duration</TableHead>
            <TableHead className="w-[90px]">Rows</TableHead>
            <TableHead className="w-[90px]" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((m) => (
            <TableRow key={m.name}>
              <TableCell>
                <TableCellStack primary={m.name} secondary={m.path} mono />
              </TableCell>
              <TableCell>
                <StatusText status={modelStatus[m.status]}>
                  {m.status === "success"
                    ? "Success"
                    : m.status === "error"
                      ? "Error"
                      : m.status === "skipped"
                        ? "Skipped"
                        : "Running"}
                </StatusText>
              </TableCell>
              <TableCell muted>{m.materialized}</TableCell>
              <TableCell>
                <span className="flex flex-col gap-1">
                  <span className="font-mono text-sm">{m.duration}</span>
                  <span className="h-[3px] w-full overflow-hidden rounded-pill bg-surface-inset">
                    <span
                      className="block h-full bg-chart-1"
                      style={{ width: `${(m.seconds / max) * 100}%` }}
                    />
                  </span>
                </span>
              </TableCell>
              <TableCell mono muted>
                {m.rows ?? "—"}
              </TableCell>
              <TableCell className="text-right">
                <Button size="sm" onClick={() => onLineage(m.name)}>
                  Lineage
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}

function TestActions({
  test,
  setModal,
  onLineage,
}: {
  test: RunTestsTab["rows"][number];
  setModal: (m: TestModal) => void;
  onLineage: (model: string) => void;
}) {
  return (
    <span className="flex items-center gap-1.5">
      {test.kind !== "pass" ? (
        <Button
          size="sm"
          onClick={() => setModal({ kind: "rows", test: test.name, total: test.rows })}
        >
          Preview rows
        </Button>
      ) : null}
      <Button size="sm" onClick={() => setModal({ kind: "sql", test: test.name })}>
        SQL
      </Button>
      <Button size="sm" onClick={() => onLineage(test.model)}>
        Lineage
      </Button>
    </span>
  );
}

function TestsTab({
  workspace,
  project,
  runId,
  enabled,
  running,
  canEdit,
  onRerunFailed,
  setModal,
  onLineage,
}: Omit<TabProps, "live"> & {
  running: boolean;
  /** False for a project viewer: re-running the failed tests is a run mutation. */
  canEdit: boolean;
  onRerunFailed: () => void;
  setModal: (m: TestModal) => void;
  onLineage: (model: string) => void;
}) {
  const { data } = useQuery(runTestsQuery(workspace, project, runId, enabled, running));
  const [filter, setFilter] = useState<"all" | "fail" | "warn" | "pass" | null>(null);
  const counts = data?.counts ?? { failed: 0, warned: 0, passed: 0, skipped: 0 };
  // A failed run opens on its failures; everything else opens on the full list.
  const active = filter ?? (counts.failed > 0 ? "fail" : "all");
  const tests = data?.rows ?? [];
  if (data && tests.length === 0) return emptyTab("tests");
  const rows = active === "all" ? tests : tests.filter((t) => t.kind === active);
  const kindStatus = { fail: "err", warn: "warn", pass: "ok", skip: "neutral" } as const;
  const kindText = {
    fail: "text-err-fg",
    warn: "text-warn-fg",
    pass: "text-ok-fg",
    skip: "text-fg-subtle",
  } as const;
  return (
    <>
      <Toolbar>
        <SegmentedControl
          aria-label="Test result filter"
          value={active}
          onValueChange={(v) => setFilter(v as typeof filter)}
          options={[
            { value: "all", label: "All", count: tests.length },
            {
              value: "fail",
              label: "Failed",
              count: counts.failed,
              countTone: counts.failed ? "err" : "neutral",
            },
            {
              value: "warn",
              label: "Warnings",
              count: counts.warned,
              countTone: counts.warned ? "warn" : "neutral",
            },
            { value: "pass", label: "Passed", count: counts.passed, countTone: "ok" },
          ]}
        />
        <span className="flex-1" />
        {canEdit ? (
          <RunButton
            intent="failed-tests"
            size="sm"
            disabled={running || counts.failed === 0}
            onClick={onRerunFailed}
          />
        ) : null}
      </Toolbar>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Test</TableHead>
            <TableHead className="w-[160px]">Model</TableHead>
            <TableHead className="w-[90px]">Result</TableHead>
            <TableHead className="w-[70px]">Time</TableHead>
            <TableHead className="w-[250px]" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? <TableEmpty colSpan={5}>No tests in this filter.</TableEmpty> : null}
          {rows.map((t) => (
            <TableRow key={t.name}>
              <TableCell>
                <StatusText status={kindStatus[t.kind]} className="font-mono text-sm font-normal">
                  {t.name}
                </StatusText>
              </TableCell>
              <TableCell mono muted>
                {t.model}
              </TableCell>
              <TableCell className={cn("font-mono text-sm font-medium", kindText[t.kind])}>
                {t.result}
              </TableCell>
              <TableCell mono muted>
                {t.time}
              </TableCell>
              <TableCell className="text-right">
                <TestActions test={t} setModal={setModal} onLineage={onLineage} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}

function SourcesTab({ workspace, project, runId, enabled, live }: TabProps) {
  const { data } = useQuery(runSourcesQuery(workspace, project, runId, enabled, live));
  const rows = data?.rows ?? [];
  if (data && rows.length === 0) return emptyTab("source freshness results");
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Source</TableHead>
          <TableHead className="w-[110px]">Freshness</TableHead>
          <TableHead className="w-[120px]">Last loaded</TableHead>
          <TableHead className="w-[130px]">Threshold</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((s) => (
          <TableRow key={s.name}>
            <TableCell>
              <TableCellStack primary={s.name} secondary={s.loader} mono />
            </TableCell>
            <TableCell>
              <StatusText
                status={s.state === "fresh" ? "ok" : s.state === "stale" ? "warn" : "err"}
              >
                {s.state === "fresh" ? "Fresh" : s.state === "stale" ? "Stale" : "Error"}
              </StatusText>
            </TableCell>
            <TableCell muted>{s.lastLoaded}</TableCell>
            <TableCell mono muted>
              {s.threshold}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ArtifactsTab({ workspace, project, runId, enabled, live }: TabProps) {
  const { data } = useQuery(runArtifactsQuery(workspace, project, runId, enabled, live));
  const rows = data?.rows ?? [];
  if (data && rows.length === 0) return emptyTab("artifacts");
  return (
    <ul className="divide-y divide-border-subtle">
      {rows.map((a) => (
        <li key={a.name} className="flex items-center gap-3 px-4 py-2.5">
          <span className="flex size-8 items-center justify-center rounded-sm bg-surface-inset text-fg-subtle">
            <FileJson className="size-4" aria-hidden />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="font-mono text-sm font-medium">{a.name}</span>
            <span className="text-xs text-fg-subtle">{a.description}</span>
          </span>
          <span className="font-mono text-xs text-fg-subtle">{a.size ?? "—"}</span>
          {a.available && a.url ? (
            <Button size="sm" asChild>
              <a href={a.url} download={a.name}>
                Download
              </a>
            </Button>
          ) : a.available ? null : (
            <span className="text-sm text-fg-subtle">Not generated</span>
          )}
        </li>
      ))}
    </ul>
  );
}
