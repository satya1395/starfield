import type { MetricDetail, MetricLineageStep } from "@starfield/contracts";
import {
  Alert,
  Button,
  DrawerContent,
  FactsGrid,
  Spinner,
  type Status,
  StatusBadge,
  StatusDot,
} from "@starfield/ui";
import { useQuery } from "@tanstack/react-query";
import { useOpenModel } from "@/features/lineage/nav";
import { useProjectNav } from "@/features/shell/useProjectNav";
import { metricDetailQuery } from "@/lib/api/queries";
import { relativeTime } from "@/lib/github";
import { metricLabel, metricStatus } from "@/lib/status";
import { HealthStrip } from "./MetricsPage";

const stepStatus: Record<MetricLineageStep["status"], Status> = {
  ok: "ok",
  warn: "warn",
  fail: "err",
  skipped: "neutral",
  unknown: "neutral",
};

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

/** A step's dot: a failed or warning test on it counts, not only whether it built. */
function dotOf(s: MetricLineageStep): Status {
  if (s.status === "fail" || s.problems.some((p) => p.status === "fail")) return "err";
  if (s.status === "warn" || s.problems.length) return "warn";
  return stepStatus[s.status];
}

/** What one step from source to metric did in its latest build, in a few words. */
function stepNote(s: MetricLineageStep): string {
  if (s.kind === "source")
    return s.loadedAt ? `loaded ${relativeTime(s.loadedAt)}` : "no freshness check yet";
  const problem = s.problems[0];
  if (problem)
    return `${problem.test} ${problem.status === "warn" ? "warned on" : "failed on"} ${problem.rows} rows`;
  if (s.status === "skipped") return "skipped in its latest run";
  if (s.status === "fail") return "failed in its latest run";
  if (s.status === "unknown") return "not built in this environment yet";
  const total = s.tests.passed + s.tests.warned + s.tests.failed;
  return total ? `${s.tests.passed} of ${total} tests pass` : "built · no tests";
}

/** The sentence at the top: what the number can be trusted for right now. */
function Verdict({ m, onRun }: { m: MetricDetail; onRun: (id: string) => void }) {
  const { health } = m;
  const status = metricStatus[health.state];
  const title =
    health.state === "healthy"
      ? "Current and tested."
      : health.state === "old_data" && health.trueUpTo
        ? `Right up to ${when(health.trueUpTo.at)} (run #${health.trueUpTo.number}).`
        : `${metricLabel[health.state]}.`;
  return (
    <Alert
      tone={status === "ok" ? "ok" : status === "err" ? "err" : "warn"}
      title={title}
      action={
        health.lastBuild ? (
          <Button size="sm" onClick={() => onRun(health.lastBuild?.id ?? "")}>
            Open run #{health.lastBuild.number}
          </Button>
        ) : undefined
      }
    >
      {health.reason}
      {health.state === "old_data" && health.lastBuild
        ? ` The latest build, run #${health.lastBuild.number}, stopped before it got here.`
        : null}
    </Alert>
  );
}

export function MetricPanel({
  workspace,
  project,
  env,
  metric,
}: {
  workspace: string;
  project: string;
  env: string;
  metric: string;
}) {
  const {
    data: m,
    isPending,
    isError,
  } = useQuery(metricDetailQuery(workspace, project, metric, env));
  const go = useProjectNav(workspace, project);
  const openModel = useOpenModel(workspace, project);

  if (isPending || isError || !m)
    return (
      <DrawerContent title={metric} width={520}>
        {isError ? (
          <p className="text-sm text-fg-muted">This metric could not be loaded.</p>
        ) : (
          <Spinner />
        )}
      </DrawerContent>
    );

  return (
    <DrawerContent
      title={m.label}
      subtitle={m.name}
      width={520}
      actions={
        <StatusBadge status={metricStatus[m.health.state]}>
          {metricLabel[m.health.state]}
        </StatusBadge>
      }
    >
      <div className="flex flex-col gap-5">
        {m.description ? <p className="text-sm text-fg-muted">{m.description}</p> : null}
        <Verdict m={m} onRun={(id) => go(`runs/${id}`)} />

        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">
            Comes from
          </h3>
          <ol className="flex flex-col">
            {m.lineage.map((s) => (
              <li
                key={s.name}
                className="flex items-baseline gap-2.5 border-b border-border-subtle py-1.5 last:border-b-0"
              >
                <StatusDot status={dotOf(s)} />
                {s.kind === "source" ? (
                  <span className="font-mono text-sm">{s.name}</span>
                ) : (
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto px-0 py-0 font-mono"
                    onClick={() => openModel(s.name)}
                  >
                    {s.name}
                  </Button>
                )}
                <span className="text-xs text-fg-subtle">{s.materialization}</span>
                <span className="ml-auto text-right text-xs text-fg-muted">{stepNote(s)}</span>
              </li>
            ))}
            <li className="flex items-baseline gap-2.5 py-1.5">
              <StatusDot status={metricStatus[m.health.state]} />
              <span className="font-mono text-sm font-medium">{m.name}</span>
              <span className="text-xs text-fg-subtle">metric</span>
            </li>
          </ol>
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">
            Definition
          </h3>
          <FactsGrid
            rows={[
              { label: "Formula", value: m.formula || "—", mono: true },
              ...(m.filter ? [{ label: "Filter", value: m.filter, mono: true }] : []),
              ...(m.inputs.length
                ? [{ label: "Built from", value: m.inputs.join(", "), mono: true }]
                : []),
              { label: "Time", value: m.timeDimension || "—", mono: true },
              {
                label: "Split by",
                value: m.dimensions.length ? m.dimensions.join(", ") : "—",
                mono: true,
              },
              { label: "Type", value: m.type },
              { label: "Owner", value: m.owner || "—" },
              { label: "File", value: m.file || "—", mono: true },
            ]}
          />
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">
            Last runs in {m.environment.name}
          </h3>
          <HealthStrip metric={m} className="w-full max-w-[280px]" />
        </section>
      </div>
    </DrawerContent>
  );
}
