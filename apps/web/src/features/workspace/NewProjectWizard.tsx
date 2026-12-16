import type { GithubRepo, JobTrigger, NewProjectInput } from "@starfield/contracts";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Chip,
  cn,
  Field,
  Input,
  PageHeader,
  SearchInput,
  Spinner,
  SwitchRow,
  toast,
  useAlert,
} from "@starfield/ui";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Check, Lock } from "lucide-react";
import { useEffect, useState } from "react";
import { ChannelPicker } from "@/features/jobs/ChannelPicker";
import { CommandEditor } from "@/features/jobs/CommandEditor";
import { ConnectionPicker, TeamPicker } from "@/features/shared/pickers";
import { track } from "@/lib/analytics";
import {
  getStartedQuery,
  githubDbtProbeQuery,
  githubReposQuery,
  planQuery,
  projectExistsQuery,
  teamsQuery,
  useCreateProject,
} from "@/lib/api/queries";
import { githubManageUrl, relativeTime } from "@/lib/github";

type EnvKey = "production" | "staging" | "ci";
interface EnvDraft {
  on: boolean;
  connectionId: string;
  schema: string;
  threads: number;
}
const envMeta: Record<EnvKey, { name: string; hint: string }> = {
  production: { name: "Production", hint: "Scheduled jobs build here" },
  staging: { name: "Staging", hint: "Optional pre-release builds" },
  ci: {
    name: "Create the CI environment",
    hint: "One schema per pull request on Production's connection · pull-request jobs build here · not counted in your plan",
  },
};
const cronFor: Record<JobTrigger, string | null> = {
  hourly: "0 * * * *",
  daily: "0 6 * * *",
  weekly: "0 2 * * 0",
  cron: null,
  pr: null,
  merge: null,
};
const scheduleText = (t: JobTrigger, cron: string) =>
  t === "hourly"
    ? "Every hour"
    : t === "daily"
      ? "Daily at 06:00 UTC"
      : t === "weekly"
        ? "Sundays at 02:00 UTC"
        : cron || "cron not set";

export function NewProjectWizard({ workspace }: { workspace: string }) {
  const navigate = useNavigate();
  const create = useCreateProject(workspace);

  // Connections load only when the picker on step 2 is reached.
  const [step, setStep] = useState(1);
  const [maxStep, setMaxStep] = useState(1);
  const [repo, setRepo] = useState<GithubRepo | null>(null);
  // The search box is debounced 250 ms before it becomes a request.
  const [repoQ, setRepoQ] = useState("");
  const [debouncedRepoQ, setDebouncedRepoQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedRepoQ(repoQ), 250);
    return () => clearTimeout(t);
  }, [repoQ]);
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  // No literal defaults: everything starts empty and is filled from what the workspace has.
  const [ownerTeamId, setOwner] = useState("");
  const [branch, setBranch] = useState("main");
  const [subdirectory, setSubdir] = useState("/");
  // The probe re-runs on branch/subdirectory edits, debounced the same way as the search box;
  // picking a repository updates these immediately (see pickRepo) so the probe runs at once.
  const [debouncedBranch, setDebouncedBranch] = useState(branch);
  const [debouncedSubdir, setDebouncedSubdir] = useState(subdirectory);
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedBranch(branch);
      setDebouncedSubdir(subdirectory);
    }, 250);
    return () => clearTimeout(t);
  }, [branch, subdirectory]);
  const [envs, setEnvs] = useState<Record<EnvKey, EnvDraft>>({
    production: { on: true, connectionId: "", schema: "ANALYTICS", threads: 8 },
    staging: { on: false, connectionId: "", schema: "ANALYTICS_STAGING", threads: 4 },
    ci: { on: true, connectionId: "", schema: "pr_{number}", threads: 4 },
  });
  const [jobOn, setJobOn] = useState(true);
  const [jobName, setJobName] = useState("daily_build");
  const [commands, setCommands] = useState(["dbt build"]);
  const [trigger, setTrigger] = useState<JobTrigger>("daily");
  const [cron, setCron] = useState("0 6 * * *");
  const [channelIds, setChannels] = useState<string[]>([]);
  const [extras, setExtras] = useState({ runNow: true, docs: true });
  const [phase, setPhase] = useState<"form" | "done">("form");

  const { data: plan } = useQuery(planQuery(workspace));
  const { data: started } = useQuery(getStartedQuery(workspace));
  const { data: teams } = useQuery(teamsQuery(workspace));
  const installed = started?.github.installed ?? false;
  const {
    data: repoPage,
    isFetching: reposFetching,
    isLoading: reposLoading,
  } = useQuery(githubReposQuery(workspace, debouncedRepoQ, installed));
  const repos = repoPage?.repos ?? [];
  const { data: probe, isFetching: probing } = useQuery(
    githubDbtProbeQuery(workspace, repo?.fullName ?? "", debouncedBranch, debouncedSubdir),
  );
  // The trial's environments are counted across the workspace (CI ones excluded). Production
  // always takes one; Staging is offered while there is room for a second.
  const envRoom =
    plan?.environments.limit == null
      ? Number.POSITIVE_INFINITY
      : plan.environments.limit - plan.environments.used;
  const prodOnly = envRoom <= 1;
  const envOn = (k: EnvKey) =>
    k === "production" || (k === "ci" ? envs.ci.on : !prodOnly && envs[k].on);
  // The workspace's default team owns the project unless another is picked.
  const owner = ownerTeamId || teams?.[0]?.id || "";
  const notInstalled = started !== undefined && !installed;
  const nameShaped = /^[a-z0-9][a-z0-9-]{1,39}$/.test(name);
  // One indexed select instead of the 15 KB projects overview.
  const { data: taken } = useQuery(projectExistsQuery(workspace, name, nameShaped));
  const nameValid = nameShaped && taken?.exists === false;
  const step1Ready = probe?.found === true && nameValid;
  const step1Hint = !repo
    ? "Select a repository with a dbt project"
    : probing
      ? "Looking for dbt_project.yml…"
      : !probe?.found
        ? "This repository has no dbt project"
        : !nameShaped
          ? "Lowercase letters, digits and dashes"
          : taken?.exists
            ? "A project with that name already exists"
            : taken === undefined
              ? "Checking the name…"
              : "Ready · editable later under the project's Repository screen";
  const commandsClean = commands.map((c) => c.trim()).filter(Boolean);
  const step2Ready = envs.production.connectionId !== "" && envs.production.schema.trim() !== "";
  const step3Ready = !jobOn || (jobName.trim() && commandsClean.length > 0);

  // The probe adopts its own subdirectory (e.g. found in "/dbt/" instead of "/") into the field.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reacts to the probe result only.
  useEffect(() => {
    if (probe?.found && probe.subdirectory !== subdirectory) {
      setSubdir(probe.subdirectory);
      setDebouncedSubdir(probe.subdirectory);
    }
  }, [probe]);

  const pickRepo = (r: GithubRepo) => {
    setRepo(r);
    setBranch(r.defaultBranch);
    setDebouncedBranch(r.defaultBranch);
    // Re-probe at once with whatever subdirectory is already in the field.
    setDebouncedSubdir(subdirectory);
    if (!nameEdited) setName(r.fullName.split("/")[1]?.replace(/-dbt$/, "") ?? "");
  };
  // Picking Production's connection fills the environments that have not been set yet.
  const setProdConnection = (id: string) =>
    setEnvs(
      (e) =>
        Object.fromEntries(
          Object.entries(e).map(([k, v]) => [
            k,
            k === "production" ||
            v.connectionId === "" ||
            v.connectionId === e.production.connectionId
              ? { ...v, connectionId: id }
              : v,
          ]),
        ) as typeof envs,
    );
  const goTo = (n: number) => {
    setStep(n);
    setMaxStep((m) => Math.max(m, n));
  };
  const input: NewProjectInput = {
    name,
    repo: repo?.fullName ?? "",
    branch,
    subdirectory,
    installationId: started?.github.installation?.installationId ?? null,
    ownerTeamId: owner,
    environments: (Object.keys(envs) as EnvKey[]).filter(envOn).map((k) => ({
      name: k === "ci" ? "CI" : envMeta[k].name,
      kind: k,
      connectionId: envs[k].connectionId,
      schema: envs[k].schema,
      threads: envs[k].threads,
    })),
    job: jobOn
      ? {
          name: jobName,
          commands: commandsClean,
          trigger,
          cron: trigger === "cron" ? cron : cronFor[trigger],
          channelIds,
        }
      : null,
    ...extras,
  };
  // A refusal (a trial limit, a name clash, a repository the App cannot read) stays on the page
  // until dismissed: a toast alone vanishes before people read it.
  const [createError, showCreateError, clearCreateError] = useAlert();
  const createProject = () => {
    clearCreateError();
    create.mutate(input, {
      onSuccess: (p) => {
        toast.success(`Created ${p.name}`);
        track("project_created", { workspace, project: p.slug });
        setPhase("done");
      },
      onError: (e) => showCreateError(e.message),
    });
  };

  if (phase === "done")
    return (
      <>
        <PageHeader
          title="New project"
          meta={<span className="text-fg-subtle">Created just now</span>}
        />
        <Card className="border-ok-border">
          <div className="flex flex-col gap-3 px-4 py-4">
            <span className="flex items-center gap-2 text-md font-semibold">
              <span className="flex size-6 items-center justify-center rounded-full bg-ok text-white">
                <Check className="size-3.5" aria-hidden />
              </span>
              {name} is ready
            </span>
            <ul className="flex flex-col gap-1 text-sm text-fg-muted">
              <li>
                Repository {repo?.fullName} on {branch}
              </li>
              <li>
                Production environment on {envs.production.connectionId} ({envs.production.schema})
              </li>
              <li>
                {input.job
                  ? `Job ${input.job.name} scheduled · ${scheduleText(trigger, cron)}`
                  : "No job yet — create the first one from the Jobs screen"}
              </li>
            </ul>
            <div className="flex gap-2">
              <Button
                variant="primary"
                onClick={() =>
                  navigate({
                    to: "/w/$workspace/p/$project",
                    params: { workspace, project: name },
                  })
                }
              >
                Open project
              </Button>
              <Button
                onClick={() =>
                  navigate({
                    to: "/w/$workspace/p/$project/jobs",
                    params: { workspace, project: name },
                    search: { mode: "new" },
                  })
                }
              >
                Jobs
              </Button>
              <Button
                onClick={() =>
                  navigate({
                    to: "/w/$workspace/$section",
                    params: { workspace, section: "members" },
                    search: { invite: true },
                  })
                }
              >
                Invite teammates
              </Button>
            </div>
          </div>
        </Card>
      </>
    );

  const stepTitles = ["Repository", "Environments", "First job", "Review & create"];
  const triggerLabel: Partial<Record<JobTrigger, string>> = {
    daily: "daily",
    hourly: "hourly",
    weekly: "weekly",
    cron: "custom cron",
    pr: "on pull requests",
    merge: "on merge",
  };
  const stepSubs = [
    repo ? `${repo.fullName} · ${branch || repo.defaultBranch}` : "Pick a dbt repository",
    envs.production.connectionId
      ? `Production${envs.staging.on ? " · Staging" : ""}${envs.ci.on ? " · CI" : ""}`
      : "Map connections and schemas",
    jobName ? `${jobName} · ${triggerLabel[trigger] ?? trigger}` : "Name and schedule the job",
    "Check everything, then create",
  ];
  return (
    <>
      <PageHeader
        title="New project"
        meta={<span className="text-fg-subtle">Step {step} of 4</span>}
        actions={
          <Button
            onClick={() =>
              navigate({ to: "/w/$workspace/$section", params: { workspace, section: "projects" } })
            }
          >
            Cancel
          </Button>
        }
      />
      <Card>
        <ol className="flex items-center gap-2 px-4 py-3">
          {stepTitles.map((t, i) => {
            const n = i + 1;
            const done = n < step;
            return (
              <li key={t} className={cn("flex items-center gap-2", n < 4 && "flex-1")}>
                <button
                  type="button"
                  disabled={n > maxStep}
                  onClick={() => setStep(n)}
                  className="flex items-center gap-2 text-sm disabled:cursor-default"
                >
                  <span
                    className={cn(
                      "flex size-6 items-center justify-center rounded-full text-xs font-semibold",
                      done
                        ? "bg-ok text-white"
                        : n === step
                          ? "bg-accent text-fg-on-accent"
                          : "border border-border text-fg-subtle",
                    )}
                  >
                    {done ? <Check className="size-3.5" aria-hidden /> : n}
                  </span>
                  <span className="flex flex-col text-left">
                    <span className={cn(n === step ? "font-medium" : "text-fg-muted")}>{t}</span>
                    <span className="max-w-[220px] truncate text-xs text-fg-subtle">
                      {stepSubs[i]}
                    </span>
                  </span>
                </button>
                {n < 4 ? <span className="mx-2 h-px min-w-6 flex-1 bg-border" /> : null}
              </li>
            );
          })}
        </ol>
      </Card>

      {step === 1 ? (
        <div className="grid gap-4 xl:grid-cols-[1.4fr_1fr]">
          <Card
            title="Choose a repository"
            meta={
              installed ? (
                <span className="flex items-center gap-1.5 text-xs">
                  {reposFetching ? <Spinner className="size-3" /> : null}
                  Search GitHub live
                </span>
              ) : undefined
            }
          >
            {notInstalled ? (
              <div className="flex flex-col gap-3 px-4 py-4">
                <span className="font-medium">Connect GitHub to list your dbt repositories</span>
                <p className="text-fg-muted">
                  Install the starfield GitHub App and pick the repositories it may read. We look
                  for <span className="font-mono text-sm">dbt_project.yml</span> in each one and
                  show them here.
                </p>
                <ul className="flex flex-col gap-1 rounded-md bg-surface-subtle px-3 py-2.5 text-sm text-fg-muted">
                  <li>✓ Read code on the repositories you choose, to build and test</li>
                  <li>✓ See pull requests and post check runs with each CI build</li>
                  <li>✕ Push code, change settings, or read repositories you did not choose</li>
                </ul>
                {started?.github.installUrl ? (
                  // Same tab: the install link round-trips through GitHub back to Get started.
                  <Button variant="primary" asChild className="self-start">
                    <a href={started.github.installUrl}>Install GitHub App</a>
                  </Button>
                ) : (
                  <span className="text-sm text-fg-subtle">
                    No GitHub App is set up on this stage yet.
                  </span>
                )}
              </div>
            ) : (
              <>
                <div className="border-b border-border-subtle px-4 py-2">
                  <SearchInput
                    value={repoQ}
                    onValueChange={setRepoQ}
                    placeholder="Filter repositories"
                    aria-label="Filter repositories"
                  />
                </div>
                {repos.length === 0 && !reposLoading ? (
                  <p className="px-4 py-8 text-center text-sm text-fg-subtle">
                    No repository matches. If it is missing, grant the GitHub App access to it on
                    GitHub, then refresh.
                  </p>
                ) : (
                  <ul className="divide-y divide-border-subtle">
                    {repos.map((r) => {
                      const pushed = relativeTime(r.pushedAt);
                      return (
                        <li key={r.fullName}>
                          <button
                            type="button"
                            onClick={() => pickRepo(r)}
                            className={cn(
                              "flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-hover",
                              repo?.fullName === r.fullName && "bg-selected",
                            )}
                          >
                            <span
                              className={cn(
                                "size-3.5 rounded-full border",
                                repo?.fullName === r.fullName
                                  ? "border-accent bg-accent shadow-[inset_0_0_0_2px_var(--surface)]"
                                  : "border-border-strong",
                              )}
                              aria-hidden
                            />
                            <span className="flex min-w-0 flex-1 flex-col">
                              <span className="flex items-center gap-1.5 font-mono text-sm">
                                {r.fullName}
                                {r.private ? (
                                  <Lock className="size-3 text-fg-subtle" aria-hidden />
                                ) : null}
                              </span>
                              <span className="text-xs text-fg-subtle">
                                {r.defaultBranch}
                                {pushed ? ` · pushed ${pushed}` : ""}
                              </span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {repoPage?.truncated ? (
                  <div className="border-t border-border-subtle px-4 py-2 text-xs text-fg-subtle">
                    More than 20 matched; narrow the search
                  </div>
                ) : null}
                {started?.github.installation ? (
                  <div className="border-t border-border-subtle px-4 py-2 text-xs text-fg-subtle">
                    Missing a repository?{" "}
                    <a
                      href={githubManageUrl(started.github.installation)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-accent hover:underline"
                    >
                      Change which repositories the App can read
                    </a>
                  </div>
                ) : null}
              </>
            )}
          </Card>
          <Card title="Project">
            <div className="flex flex-col gap-4 px-4 py-4">
              <Field
                label="Name"
                required
                error={
                  name && !nameValid
                    ? "Lowercase letters, digits and dashes; must be unique in the workspace."
                    : undefined
                }
              >
                {({ id }) => (
                  <Input
                    id={id}
                    mono
                    value={name}
                    placeholder="e.g. people-analytics"
                    onChange={(e) => {
                      setName(e.target.value);
                      setNameEdited(true);
                    }}
                  />
                )}
              </Field>
              <Field
                label="Owner team"
                required
                hint={
                  teams?.length === 1
                    ? `${teams[0]?.name} was created with your workspace. Change it any time.`
                    : undefined
                }
              >
                {() => <TeamPicker workspace={workspace} value={owner} onChange={setOwner} />}
              </Field>
              <Field label="Production branch">
                {({ id }) => (
                  <Input
                    id={id}
                    mono
                    value={branch}
                    onChange={(e) => setBranch(e.target.value)}
                    className="w-[200px]"
                  />
                )}
              </Field>
              <Field label="Project subdirectory">
                {({ id }) => (
                  <Input
                    id={id}
                    mono
                    value={subdirectory}
                    onChange={(e) => setSubdir(e.target.value || "/")}
                    className="w-[200px]"
                  />
                )}
              </Field>
              <div
                className={cn(
                  "flex gap-3 rounded-md border px-3 py-2 text-sm",
                  !repo || probing
                    ? "border-border bg-surface-subtle"
                    : probe?.found
                      ? "border-ok-border bg-ok-subtle"
                      : "border-err-border bg-err-subtle",
                )}
              >
                <span className="font-semibold">
                  {!repo ? (
                    "?"
                  ) : probing ? (
                    <Spinner className="size-3.5" />
                  ) : probe?.found ? (
                    "✓"
                  ) : (
                    "!"
                  )}
                </span>
                <span className="flex flex-col">
                  <span className="font-medium">
                    {!repo
                      ? "Pick a repository"
                      : probing
                        ? "Looking for dbt_project.yml…"
                        : probe?.found
                          ? "Found dbt_project.yml"
                          : "No dbt_project.yml found"}
                  </span>
                  <span className="text-xs text-fg-muted">
                    {!repo
                      ? "We look for dbt_project.yml on the chosen branch and subdirectory."
                      : probing
                        ? ""
                        : probe?.message}
                  </span>
                </span>
              </div>
            </div>
          </Card>
        </div>
      ) : null}

      {step === 2 ? (
        <Card
          title="Environments"
          meta={
            <span className="text-xs">
              {prodOnly
                ? "Your trial's environments are all in use, so only Production is offered here"
                : "Production is required; Staging and CI default to Production's connection"}
            </span>
          }
          actions={
            <Button
              variant="link"
              size="sm"
              onClick={() =>
                navigate({
                  to: "/w/$workspace/$section",
                  params: { workspace, section: "connections" },
                  search: { add: true },
                })
              }
            >
              + Add connection
            </Button>
          }
        >
          <div className="flex flex-col divide-y divide-border-subtle">
            {(Object.keys(envMeta) as EnvKey[]).map((k) => (
              <div key={k} className="px-4 py-3">
                {k === "ci" ? (
                  // A plain checkbox, not a switch: creating the CI environment is a one-time
                  // choice made here, so nobody is surprised by an environment they did not ask for.
                  <label className="flex cursor-pointer items-start gap-2.5">
                    <Checkbox
                      checked={envOn(k)}
                      onCheckedChange={(on) =>
                        setEnvs({ ...envs, [k]: { ...envs[k], on: on === true } })
                      }
                      aria-label={envMeta[k].name}
                      className="mt-1"
                    />
                    <span className="flex flex-col">
                      <span className="text-base text-fg">{envMeta[k].name}</span>
                      <span className="text-sm text-fg-subtle">{envMeta[k].hint}</span>
                    </span>
                  </label>
                ) : (
                  <SwitchRow
                    label={envMeta[k].name}
                    description={
                      k === "production"
                        ? `${envMeta[k].hint} · required`
                        : prodOnly
                          ? `${envMeta[k].hint} · your trial's environments are all in use`
                          : envMeta[k].hint
                    }
                    checked={envOn(k)}
                    onCheckedChange={(on) =>
                      k === "production"
                        ? toast("Production is required")
                        : prodOnly
                          ? toast(
                              "Your trial's environments are all in use; Billing shows the allowance",
                            )
                          : setEnvs({ ...envs, [k]: { ...envs[k], on } })
                    }
                    className="border-0 px-0 py-0"
                  />
                )}
                {envOn(k) ? (
                  <div className="mt-2 grid gap-3 md:grid-cols-[1fr_180px_auto]">
                    <ConnectionPicker
                      workspace={workspace}
                      value={envs[k].connectionId}
                      onChange={(connectionId) =>
                        k === "production"
                          ? setProdConnection(connectionId)
                          : setEnvs({ ...envs, [k]: { ...envs[k], connectionId } })
                      }
                      footer={false}
                    />
                    <Input
                      mono
                      aria-label={`${envMeta[k].name} schema`}
                      value={envs[k].schema}
                      onChange={(e) =>
                        setEnvs({ ...envs, [k]: { ...envs[k], schema: e.target.value } })
                      }
                    />
                    <div className="flex gap-1">
                      {[4, 8, 12].map((n) => (
                        <Chip
                          key={n}
                          mono
                          selected={envs[k].threads === n}
                          onClick={() => setEnvs({ ...envs, [k]: { ...envs[k], threads: n } })}
                        >
                          {n}
                        </Chip>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {step === 3 ? (
        <div className="grid gap-4 xl:grid-cols-[1.4fr_1fr]">
          <Card
            title="First job"
            actions={
              <Button variant="link" size="sm" onClick={() => setJobOn(!jobOn)}>
                {jobOn ? "Skip for now" : "Add a job"}
              </Button>
            }
          >
            {jobOn ? (
              <div className="flex flex-col gap-4 px-4 py-4">
                <Field
                  label="Name"
                  required
                  error={jobName.trim() === "" ? "A job needs a name." : undefined}
                >
                  {({ id }) => (
                    <Input
                      id={id}
                      mono
                      value={jobName}
                      onChange={(e) => setJobName(e.target.value)}
                      className="w-[280px]"
                    />
                  )}
                </Field>
                <CommandEditor value={commands} onChange={setCommands} />
                <Field label="Schedule">
                  {() => (
                    <div className="flex flex-col gap-2">
                      <div className="flex gap-1.5">
                        {(
                          [
                            ["hourly", "Hourly"],
                            ["daily", "Daily 06:00"],
                            ["weekly", "Weekly"],
                            ["cron", "Custom cron"],
                          ] as const
                        ).map(([v, l]) => (
                          <Chip key={v} selected={trigger === v} onClick={() => setTrigger(v)}>
                            {l}
                          </Chip>
                        ))}
                      </div>
                      {trigger === "cron" ? (
                        <Input
                          mono
                          value={cron}
                          placeholder="0 6 * * *"
                          onChange={(e) => setCron(e.target.value)}
                          className="w-[200px]"
                          aria-label="Cron"
                        />
                      ) : null}
                    </div>
                  )}
                </Field>
                <Field label="Notify on failure">
                  {() => (
                    <ChannelPicker
                      workspace={workspace}
                      value={channelIds}
                      onChange={setChannels}
                    />
                  )}
                </Field>
              </div>
            ) : (
              <p className="m-4 rounded-md border border-dashed border-border px-4 py-6 text-center text-sm text-fg-subtle">
                No job yet. The project will be created empty; add jobs from the Jobs screen.
              </p>
            )}
          </Card>
          <div className="flex flex-col gap-4">
            <Card title="Also enable">
              <SwitchRow
                label="Run the job right after creating"
                description="Builds once so Home has data"
                checked={extras.runNow}
                onCheckedChange={(runNow) => setExtras({ ...extras, runNow })}
              />
              <SwitchRow
                label="Generate docs after production runs"
                description="Catalog and lineage stay current"
                checked={extras.docs}
                onCheckedChange={(docs) => setExtras({ ...extras, docs })}
              />
            </Card>
            <p className="rounded-md border border-border bg-surface-subtle px-3 py-2 text-xs text-fg-muted">
              Defaults come from the workspace: dbt 1.9, 90-day log retention, alert channels.
              Change anything later in the project's Settings.
            </p>
          </div>
        </div>
      ) : null}

      {step === 4 ? (
        <div className="grid gap-4 xl:grid-cols-3">
          <Card
            title="Repository"
            actions={
              <Button variant="link" size="sm" onClick={() => setStep(1)}>
                Edit
              </Button>
            }
          >
            <Review
              rows={[
                ["Repo", repo?.fullName ?? ""],
                ["Branch", branch],
                ["Subdirectory", subdirectory],
                ["Project", name],
              ]}
            />
          </Card>
          <Card
            title="Environments"
            actions={
              <Button variant="link" size="sm" onClick={() => setStep(2)}>
                Edit
              </Button>
            }
          >
            <Review
              rows={input.environments.map((e) => [
                e.name,
                `${e.connectionId} · ${e.schema} · ${e.threads} thr`,
              ])}
            />
          </Card>
          <Card
            title="First job"
            actions={
              <Button variant="link" size="sm" onClick={() => setStep(3)}>
                Edit
              </Button>
            }
          >
            <Review
              rows={
                input.job
                  ? [
                      ["Job", input.job.name],
                      ["Commands", input.job.commands.join(" ; ")],
                      ["Schedule", scheduleText(trigger, cron)],
                      ["Run now", extras.runNow ? "yes" : "no"],
                    ]
                  : [
                      ["Job", "none"],
                      ["Run now", "n/a"],
                    ]
              }
            />
          </Card>
        </div>
      ) : null}

      {createError ? (
        <Alert
          tone="err"
          title="Project not created"
          onDismiss={clearCreateError}
          action={
            /trial|limit|allowance|plan/i.test(createError) ? (
              <Button
                size="sm"
                variant="link"
                onClick={() =>
                  navigate({
                    to: "/w/$workspace/$section",
                    params: { workspace, section: "billing" },
                  })
                }
              >
                Billing
              </Button>
            ) : undefined
          }
        >
          {createError}
        </Alert>
      ) : null}
      <div className="flex items-center gap-2 rounded-md border border-border bg-surface px-4 py-3">
        <span className="flex-1 text-sm text-fg-subtle">
          {step === 1
            ? step1Hint
            : step === 2
              ? step2Ready
                ? "Ready · editable later under the project's Environments screen"
                : "Pick a connection and schema for Production"
              : step === 3
                ? step3Ready
                  ? "Ready · editable later under Jobs and Alert rules"
                  : "Give the job a name and at least one command"
                : "Everything can be changed later"}
        </span>
        {step > 1 ? <Button onClick={() => setStep(step - 1)}>Back</Button> : null}
        {step < 4 ? (
          <Button
            variant="primary"
            disabled={step === 1 ? !step1Ready : step === 2 ? !step2Ready : !step3Ready}
            onClick={() => goTo(step + 1)}
          >
            Continue
          </Button>
        ) : (
          <Button variant="primary" loading={create.isPending} onClick={createProject}>
            Create project
          </Button>
        )}
      </div>
    </>
  );
}

function Review({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="grid grid-cols-[110px_1fr] gap-y-1.5 px-4 py-3 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-fg-muted">{k}</dt>
          <dd className="truncate font-mono text-xs" title={v}>
            {v}
          </dd>
        </div>
      ))}
    </dl>
  );
}
