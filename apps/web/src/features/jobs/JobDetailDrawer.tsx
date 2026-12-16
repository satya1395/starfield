import type { JobDetail } from "@starfield/contracts";
import {
  Badge,
  Button,
  DrawerContent,
  FactsGrid,
  Input,
  RunButton,
  StatusDot,
  Switch,
  toast,
} from "@starfield/ui";
import { Info } from "lucide-react";
import { useState } from "react";
import { useJobAction } from "@/lib/api/queries";
import { runLabel, runStatus } from "@/lib/status";
import { CommandEditor } from "./CommandEditor";
import { applyQuickOverrides, parseQuickOverrides } from "./commandLint";

export function JobDetailDrawer({
  workspace,
  project,
  job,
  canEdit,
  onEdit,
  onOverride,
  onClose,
  onOpenRun,
  onAllRuns,
}: {
  workspace: string;
  project: string;
  job: JobDetail;
  /** False for a project viewer: the whole action toolbar goes away. */
  canEdit: boolean;
  onEdit: () => void;
  onOverride: () => void;
  onClose: () => void;
  onOpenRun: (id: string) => void;
  onAllRuns: () => void;
}) {
  const act = useJobAction(workspace, project);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const run = () =>
    act.mutate(
      { id: job.id, action: "run" },
      {
        onSuccess: (r) =>
          toast.success(
            `Started ${job.name} #${r.run?.number ?? ""}`,
            r.run
              ? { action: { label: "Open run", onClick: () => onOpenRun(r.run?.id ?? "") } }
              : undefined,
          ),
      },
    );
  return (
    <DrawerContent
      title={job.name}
      subtitle={job.description}
      width={560}
      actions={
        <Badge tone={job.running ? "accent" : job.enabled ? "ok" : "neutral"}>
          {job.running ? "Running" : job.enabled ? "Active" : "Paused"}
        </Badge>
      }
      toolbar={
        canEdit ? (
          <div className="flex flex-wrap items-center gap-2 px-5 py-2.5">
            <RunButton
              intent="run"
              variant="primary"
              size="sm"
              disabled={job.running}
              loading={act.isPending}
              onClick={run}
            />
            <Button size="sm" disabled={job.running} onClick={onOverride}>
              Run with overrides
            </Button>
            <Button size="sm" onClick={onEdit}>
              Edit
            </Button>
            <Button
              size="sm"
              onClick={() =>
                act.mutate(
                  { id: job.id, action: job.enabled ? "pause" : "resume" },
                  { onSuccess: () => toast(`${job.enabled ? "Paused" : "Resumed"} ${job.name}`) },
                )
              }
            >
              {job.enabled ? "Pause" : "Resume"}
            </Button>
            <span className="flex-1" />
            {confirmDelete ? (
              <span className="flex items-center gap-1.5 text-sm">
                <span className="text-err-fg">Delete job?</span>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() =>
                    act.mutate(
                      { id: job.id, action: "delete" },
                      {
                        onSuccess: () => {
                          toast(`Deleted ${job.name}`);
                          onClose();
                        },
                      },
                    )
                  }
                >
                  Delete
                </Button>
                <Button size="sm" onClick={() => setConfirmDelete(false)}>
                  Keep
                </Button>
              </span>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                className="text-err-fg"
                onClick={() => setConfirmDelete(true)}
              >
                Delete
              </Button>
            )}
          </div>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-5 px-5 py-4">
        <div className="grid grid-cols-3 gap-2.5">
          {[
            {
              k: "Success · 30d",
              v: job.stats.successRate30d === null ? "—" : `${job.stats.successRate30d}%`,
            },
            { k: "Median duration", v: job.stats.avgDuration ?? "—" },
            { k: "Next run", v: job.enabled ? job.next : "Paused" },
          ].map((s) => (
            <div
              key={s.k}
              className="flex flex-col gap-0.5 rounded-md border border-border px-3 py-2.5"
            >
              <span className="text-xs text-fg-muted">{s.k}</span>
              <span className="text-md font-semibold">{s.v}</span>
            </div>
          ))}
        </div>
        <section className="flex flex-col gap-1.5">
          <h4 className="text-sm font-medium">Commands</h4>
          <ol className="flex flex-col gap-1">
            {job.commands.map((c, i) => (
              <li
                key={c}
                className="flex gap-3 rounded-sm bg-console px-3 py-1.5 font-mono text-xs text-console-fg-strong"
              >
                <span className="text-console-muted">{i + 1}</span>
                {c}
              </li>
            ))}
          </ol>
        </section>
        <section>
          <h4 className="mb-1.5 text-sm font-medium">Settings</h4>
          <FactsGrid
            labelWidth={120}
            rows={[
              {
                label: "Trigger",
                mono: true,
                value:
                  job.kind === "ci"
                    ? "GitHub pull_request → main"
                    : job.kind === "merge"
                      ? "GitHub push → main"
                      : `cron ${job.cron ?? ""} (UTC) · ${job.scheduleLabel}`,
              },
              { label: "Environment", mono: true, value: job.environmentName },
              { label: "Target", mono: true, value: job.target },
              { label: "Threads", mono: true, value: String(job.threads) },
              { label: "Timeout", mono: true, value: job.timeout },
              { label: "Notifications", mono: true, value: job.notifyLabel },
              {
                label: "dbt",
                mono: true,
                value: (
                  <span className="flex items-center gap-1.5">
                    {job.dbtVersion
                      ? `${job.dbtVersion} · dbt ${job.resolvedDbtVersion}`
                      : job.resolvedDbtVersion}
                    {job.dbtVersion ? <Badge tone="accent">Probe</Badge> : null}
                  </span>
                ),
              },
            ]}
          />
        </section>
        <section className="overflow-hidden rounded-md border border-border">
          <div className="flex items-center border-b border-border-subtle bg-surface-subtle px-3 py-2">
            <span className="flex-1 text-sm font-semibold">Recent runs</span>
            <Button variant="link" size="sm" onClick={onAllRuns}>
              All runs
            </Button>
          </div>
          {job.recent.length === 0 ? (
            <p className="px-3 py-3 text-sm text-fg-subtle">This job has not run yet.</p>
          ) : (
            <ol>
              {job.recent.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => onOpenRun(r.id)}
                    className="grid w-full grid-cols-[60px_minmax(0,1fr)_70px_110px] items-center gap-2.5 border-b border-border-subtle px-3 py-1.5 text-left text-sm last:border-0 hover:bg-hover"
                  >
                    <span className="font-mono text-fg-muted">#{r.number}</span>
                    <span className="flex min-w-0 items-center gap-1.5">
                      <StatusDot status={runStatus[r.status]} />
                      <span>{runLabel[r.status]}</span>
                      {r.overridden ? <Badge tone="accent">Overridden</Badge> : null}
                    </span>
                    <span className="font-mono">{r.duration}</span>
                    <span className="text-fg-muted">{r.when}</span>
                  </button>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </DrawerContent>
  );
}

/** "Run with overrides": quick selectors + editable step list for one run. */
export function OverrideDrawer({
  workspace,
  project,
  job,
  onClose,
  onOpenRun,
}: {
  workspace: string;
  project: string;
  job: JobDetail;
  onClose: () => void;
  onOpenRun: (id: string) => void;
}) {
  const act = useJobAction(workspace, project);
  const [commands, setCommands] = useState<string[]>([...job.commands]);
  const [quick, setQuick] = useState(() => parseQuickOverrides(job.commands));
  const setQ = (p: Partial<typeof quick>) => {
    const next = { ...quick, ...p };
    setQuick(next);
    setCommands(applyQuickOverrides(commands, next.select, next.exclude, next.fullRefresh));
  };
  const diff =
    commands.filter((c, i) => c !== job.commands[i]).length +
    Math.max(0, commands.length - job.commands.length);
  const reset = () => {
    setCommands([...job.commands]);
    setQuick(parseQuickOverrides(job.commands));
  };
  const start = (saveCommands = false) =>
    act.mutate(
      {
        id: job.id,
        action: "run",
        commands: commands.map((c) => c.trim()).filter(Boolean),
        ...(saveCommands ? { saveCommands: true } : {}),
      },
      {
        onSuccess: (r) => {
          toast.success(
            saveCommands
              ? `Started ${job.name} #${r.run?.number ?? ""} and saved the commands to the job`
              : `Started ${job.name} #${r.run?.number ?? ""} with overrides`,
            r.run
              ? { action: { label: "Open run", onClick: () => onOpenRun(r.run?.id ?? "") } }
              : undefined,
          );
          onClose();
        },
      },
    );
  return (
    <DrawerContent
      title="Run with overrides"
      subtitle={`${job.name} · one run only, the job definition is not changed`}
      width={560}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <span className="flex-1" />
          <Button disabled={diff === 0 || act.isPending} onClick={() => start(true)}>
            Run and save to job
          </Button>
          <RunButton
            intent="once"
            variant="primary"
            onClick={() => start(false)}
            loading={act.isPending}
          />
        </>
      }
    >
      <div className="flex flex-col gap-5 px-5 py-4">
        <section className="flex flex-col gap-3 rounded-md border border-border bg-surface-subtle p-3">
          <div>
            <h4 className="text-sm font-medium">Quick overrides</h4>
            <p className="text-xs text-fg-subtle">
              Applied to the first dbt run / dbt build step. Edit any row below for anything else.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-xs font-medium">
              Select
              <Input
                mono
                value={quick.select}
                placeholder="+orders  ·  tag:finance  ·  state:modified+"
                onChange={(e) => setQ({ select: e.target.value })}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium">
              Exclude
              <Input
                mono
                value={quick.exclude}
                placeholder="tag:nightly"
                onChange={(e) => setQ({ exclude: e.target.value })}
              />
            </label>
          </div>
          <div className="flex items-center gap-2 text-sm">
            <Switch
              checked={quick.fullRefresh}
              onCheckedChange={(v) => setQ({ fullRefresh: v })}
              aria-label="Full refresh"
            />
            <span>Full refresh</span>
          </div>
        </section>
        <section className="flex flex-col gap-2">
          <div className="flex items-center gap-2 text-xs text-fg-subtle">
            <span className="text-sm font-medium text-fg">Commands for this run</span>
            <span className="flex-1" />
            {diff === 0
              ? "Same as the job definition"
              : `${diff} of ${commands.length} steps differ from the job`}
            {diff > 0 ? (
              <Button variant="link" size="sm" onClick={reset}>
                Reset to job
              </Button>
            ) : null}
          </div>
          <CommandEditor value={commands} onChange={setCommands} original={job.commands} />
        </section>
        <p className="flex gap-2 rounded-md border border-border px-3 py-2 text-xs text-fg-muted">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          The run is recorded with an overridden badge and the exact commands used, so history stays
          honest. Environment, threads and notifications come from the job.
        </p>
      </div>
    </DrawerContent>
  );
}
