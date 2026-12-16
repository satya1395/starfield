import {
  DBT_DEFAULT_LINE,
  DBT_LINE_ORDER,
  type DbtLine,
  dbtVersionOf,
  type EnvironmentSummary,
  type JobDetail,
  type JobInput,
  type JobTrigger,
} from "@starfield/contracts";
import { Button, Chip, DrawerContent, Field, Input, SwitchRow, toast } from "@starfield/ui";
import { useState } from "react";
import { track } from "@/lib/analytics";
import { useSaveJob } from "@/lib/api/queries";
import { dbtLineLabel } from "@/lib/dbt";
import { ChannelPicker } from "./ChannelPicker";
import { CommandEditor } from "./CommandEditor";

const triggerHints: Record<JobTrigger, string> = {
  hourly: "Runs at the top of every hour (UTC).",
  daily: "Runs every day at 06:00 UTC.",
  weekly: "Runs Sundays at 02:00 UTC.",
  cron: "Standard 5-field cron, evaluated in UTC.",
  pr: "Runs on every pull request to main, in the CI environment: one schema per pull request on production's connection, deferred to production artifacts.",
  merge: "Runs when main receives a merge, at that commit, with a check on it.",
};
const triggerCron: Record<JobTrigger, string | null> = {
  hourly: "0 * * * *",
  daily: "0 6 * * *",
  weekly: "0 2 * * 0",
  cron: null,
  pr: null,
  merge: null,
};

function toInput(job: JobDetail | null, env: string): JobInput {
  return job
    ? {
        name: job.name,
        description: job.description === "No description" ? "" : job.description,
        commands: [...job.commands],
        trigger: job.trigger,
        cron: job.cron,
        environmentSlug: job.environmentSlug,
        notifyChannelIds: [...job.notifyChannelIds],
        generateDocs: job.generateDocs,
        defer: job.defer,
        threads: job.threads,
        timeout: job.timeout,
        dbtVersion: job.dbtVersion,
      }
    : {
        name: "",
        description: "",
        commands: ["dbt build"],
        trigger: "daily",
        dbtVersion: null,
        cron: "0 6 * * *",
        environmentSlug: env,
        notifyChannelIds: ["ch_slack_data"],
        generateDocs: false,
        defer: false,
        threads: 8,
        timeout: "45 min",
      };
}

function schedulePreview(d: JobInput) {
  const n = d.commands.filter((c) => c.trim()).length;
  const s =
    d.trigger === "pr"
      ? "on PR"
      : d.trigger === "merge"
        ? "on merge"
        : d.trigger === "cron"
          ? d.cron?.trim() || "cron not set"
          : d.trigger === "hourly"
            ? "every hour"
            : d.trigger === "daily"
              ? "every day at 06:00 UTC"
              : "Sundays at 02:00 UTC";
  return `${n} command${n === 1 ? "" : "s"} · ${s}`;
}

/** Create/edit job drawer content. One scrolling column, no tabs. */
export function JobForm({
  workspace,
  project,
  env,
  environments,
  job,
  existingNames,
  projectLine = DBT_DEFAULT_LINE,
  onClose,
  onSaved,
}: {
  workspace: string;
  project: string;
  env: string;
  environments: EnvironmentSummary[];
  job: JobDetail | null;
  existingNames: string[];
  /** The project's pinned line, for the "Follow the project" chip. Callers that only have the
   * resolved version string (not the line) can leave this out; it falls back to the default. */
  projectLine?: DbtLine;
  onClose: () => void;
  onSaved: (job: JobDetail) => void;
}) {
  const [d, setD] = useState<JobInput>(() => toInput(job, env));
  const [touched, setTouched] = useState(false);
  const save = useSaveJob(workspace, project);
  const patch = (p: Partial<JobInput>) => setD((x) => ({ ...x, ...p }));

  const nameTaken = existingNames.some((n) => n === d.name.trim() && n !== job?.name);
  const nameError =
    touched && (!d.name.trim() || nameTaken) ? "Name is required and must be unique." : undefined;
  const commands = d.commands.map((c) => c.trim()).filter(Boolean);
  const valid = d.name.trim() && !nameTaken && commands.length > 0;

  const setTrigger = (t: JobTrigger) => {
    const next: Partial<JobInput> = {
      trigger: t,
      cron: t === "cron" ? (d.cron ?? "") : triggerCron[t],
    };
    if (t === "pr") Object.assign(next, { environmentSlug: "ci", defer: true, dbtVersion: null });
    else if (d.environmentSlug === "ci") next.environmentSlug = "prod";
    patch(next);
  };
  // A pull-request job builds only into the CI environment, and nothing else builds there.
  const envAllowed = (e: EnvironmentSummary) =>
    d.trigger === "pr" ? e.kind === "ci" : e.kind !== "ci";

  return (
    <DrawerContent
      title={job ? `Edit ${job.name}` : "New job"}
      width={560}
      footer={
        <>
          <span className="flex-1 text-sm text-fg-subtle">{schedulePreview(d)}</span>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={save.isPending}
            onClick={() => {
              setTouched(true);
              if (!valid) return;
              save.mutate(
                { id: job?.id ?? null, input: { ...d, commands, threads: Number(d.threads) } },
                {
                  onSuccess: (saved) => {
                    toast.success(`${job ? "Saved" : "Created"} ${saved.name}`);
                    if (!job) track("job_created", { workspace, project });
                    onSaved(saved);
                  },
                  onError: (e) => toast.error(e.message),
                },
              );
            }}
          >
            {job ? "Save changes" : "Create job"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5 px-5 py-4">
        <Field label="Name" error={nameError} required>
          {({ id }) => (
            <Input
              id={id}
              mono
              value={d.name}
              placeholder="e.g. nightly_marts"
              onChange={(e) => patch({ name: e.target.value })}
              onBlur={() => setTouched(true)}
            />
          )}
        </Field>
        <Field label="Description">
          {({ id }) => (
            <Input
              id={id}
              value={d.description}
              placeholder="What this job is for"
              onChange={(e) => patch({ description: e.target.value })}
            />
          )}
        </Field>
        <div className="flex flex-col gap-1.5">
          <CommandEditor value={d.commands} onChange={(commands) => patch({ commands })} />
          <p className="text-xs text-fg-subtle">
            Each command is a step with its own status and logs. Runs stop at the first failing
            step.
          </p>
        </div>
        <Field label="Trigger" hint={triggerHints[d.trigger]}>
          {() => (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ["hourly", "Hourly"],
                    ["daily", "Daily 06:00"],
                    ["weekly", "Weekly"],
                    ["cron", "Custom cron"],
                    ["pr", "Pull request"],
                    ["merge", "On merge to main"],
                  ] as const
                ).map(([v, label]) => (
                  <Chip key={v} selected={d.trigger === v} onClick={() => setTrigger(v)}>
                    {label}
                  </Chip>
                ))}
              </div>
              {d.trigger === "cron" ? (
                <Input
                  mono
                  value={d.cron ?? ""}
                  placeholder="0 6 * * *"
                  aria-label="Cron expression"
                  onChange={(e) => patch({ cron: e.target.value })}
                  className="w-[200px]"
                />
              ) : null}
            </div>
          )}
        </Field>
        <Field
          label="Environment"
          hint={
            d.trigger === "pr"
              ? "Pull requests build into a schema of their own, pr_<number>, on production's connection. Nothing they build feeds lineage."
              : undefined
          }
        >
          {() => (
            <div className="flex flex-wrap gap-1.5">
              {environments.map((e) => (
                <Chip
                  key={e.id}
                  selected={d.environmentSlug === e.slug}
                  disabled={!envAllowed(e)}
                  onClick={() => patch({ environmentSlug: e.slug })}
                >
                  {e.kind === "ci" ? "CI · per pull request" : e.name}
                </Chip>
              ))}
            </div>
          )}
        </Field>
        <Field
          label="dbt version"
          hint={
            d.trigger === "pr"
              ? "Pull-request jobs build on the project's line."
              : d.dbtVersion
                ? "Builds with this line instead of the project's pin. Needs an environment that does not contribute to lineage."
                : "Follows the project's pin. Pick a line to probe an upgrade in an environment that does not contribute to lineage."
          }
        >
          {() => (
            <div className="flex flex-wrap gap-1.5">
              <Chip
                selected={d.dbtVersion === null}
                disabled={d.trigger === "pr"}
                onClick={() => patch({ dbtVersion: null })}
              >
                Follow the project · {dbtVersionOf(projectLine)}
              </Chip>
              {DBT_LINE_ORDER.map((line) => (
                <Chip
                  key={line}
                  mono
                  selected={d.dbtVersion === line}
                  disabled={d.trigger === "pr"}
                  onClick={() => patch({ dbtVersion: line })}
                >
                  {dbtLineLabel(line)}
                </Chip>
              ))}
            </div>
          )}
        </Field>
        <Field label="Notify on failure">
          {() => (
            <ChannelPicker
              workspace={workspace}
              value={d.notifyChannelIds}
              onChange={(ids) => patch({ notifyChannelIds: ids })}
            />
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Threads">
            {() => (
              <div className="flex gap-1.5">
                {[4, 8, 12, 16].map((n) => (
                  <Chip
                    key={n}
                    mono
                    selected={d.threads === n}
                    onClick={() => patch({ threads: n })}
                  >
                    {n}
                  </Chip>
                ))}
              </div>
            )}
          </Field>
          <Field label="Timeout">
            {({ id }) => (
              <Input
                id={id}
                mono
                value={d.timeout}
                onChange={(e) => patch({ timeout: e.target.value })}
                className="w-[120px]"
              />
            )}
          </Field>
        </div>
        <div className="flex flex-col gap-1 rounded-md border border-border">
          <SwitchRow
            label="Generate docs"
            description="Adds dbt docs generate as the last step"
            checked={d.generateDocs}
            onCheckedChange={(v) => patch({ generateDocs: v })}
          />
          <SwitchRow
            label="Defer to production"
            description="Build only modified models, reuse the rest"
            checked={d.defer}
            onCheckedChange={(v) => patch({ defer: v })}
          />
        </div>
      </div>
    </DrawerContent>
  );
}
