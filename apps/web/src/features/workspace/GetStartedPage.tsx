import type { GetStarted } from "@starfield/contracts";
import { Button, Card, Checkbox, cn, PageHeader, Spinner, toast } from "@starfield/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AlertCircle, Database, GitBranch, LayoutGrid, Play, Users } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { track } from "@/lib/analytics";
import { getStartedQuery, useCreateSampleProject, workspaceQuery } from "@/lib/api/queries";
import { githubManageUrl } from "@/lib/github";

type Tone = "done" | "current" | "next" | "locked";

const toneClasses: Record<Tone, { pill: string; tile: string; meta: string; dot: string }> = {
  done: {
    pill: "bg-ok-subtle text-ok-fg",
    tile: "bg-ok-subtle text-ok-fg",
    meta: "bg-ok-subtle text-ok-fg",
    dot: "bg-ok",
  },
  current: {
    pill: "bg-accent-subtle text-accent-fg",
    tile: "bg-accent-subtle text-accent-fg",
    meta: "bg-accent-subtle text-accent-fg",
    dot: "bg-accent",
  },
  next: {
    pill: "bg-surface-inset text-fg-muted",
    tile: "bg-surface-inset text-fg-muted",
    meta: "bg-surface-subtle text-fg-muted",
    dot: "bg-fg-subtle",
  },
  locked: {
    pill: "bg-surface-inset text-fg-subtle",
    tile: "bg-surface-inset text-fg-subtle",
    meta: "bg-surface-subtle text-fg-subtle",
    dot: "bg-border-strong",
  },
};

function StepCard({
  step,
  tone,
  pill,
  title,
  body,
  meta,
  icon,
  action,
}: {
  step: number;
  tone: Tone;
  pill: string;
  title: string;
  body: string;
  meta: string;
  icon: ReactNode;
  action: ReactNode;
}) {
  const t = toneClasses[tone];
  return (
    <section
      className={cn(
        "flex min-h-[264px] flex-col gap-3.5 rounded-md border bg-surface p-5",
        tone === "current" ? "border-accent ring-4 ring-accent/15" : "border-border",
      )}
    >
      <div className="flex items-center gap-2.5">
        <span
          className={cn(
            "flex size-10 items-center justify-center rounded-md [&>svg]:size-5",
            t.tile,
          )}
          aria-hidden
        >
          {icon}
        </span>
        <span className="flex-1" />
        <span className={cn("rounded-pill px-2 py-0.5 text-xs font-semibold", t.pill)}>{pill}</span>
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium tracking-wide text-fg-subtle uppercase">
          Step {step}
        </span>
        <h3 className="text-md font-semibold">{title}</h3>
        <p className="text-fg-muted">{body}</p>
      </div>
      <p className={cn("flex items-start gap-2 rounded-sm px-2.5 py-2 text-sm", t.meta)}>
        <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", t.dot)} aria-hidden />
        <span>{meta}</span>
      </p>
      <span className="flex-1" />
      {action}
    </section>
  );
}

/**
 * The guided first run: connect GitHub, connect a warehouse, create the first project — plus the
 * sample project, which needs none of that. Every state is read from `GET …/get-started`; there
 * is no stored onboarding progress to drift from the rows.
 */
export function GetStartedPage({
  workspace,
  githubParam,
  onGithubParamHandled,
}: {
  workspace: string;
  /** `?github=` on return from the GitHub App install redirect; see docs/GITHUB-APP.md. */
  githubParam?: "connected" | "expired" | "taken" | "unverified" | "none" | "several";
  onGithubParamHandled?: () => void;
}) {
  const { data } = useSuspenseQuery(getStartedQuery(workspace));
  const { data: overview } = useSuspenseQuery(workspaceQuery(workspace));
  const navigate = useNavigate();
  const gitDone = data.github.installed;
  const whDone = data.warehouse.passing !== null;
  const admin = data.canAdmin;
  const goConnections = (add: boolean) =>
    navigate({
      to: "/w/$workspace/$section",
      params: { workspace, section: "connections" },
      search: add ? { add: true } : {},
    });

  // The install redirect round-trips through GitHub and lands back here with a result to toast.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run only when the param changes — the clearing callback is a fresh closure every render.
  useEffect(() => {
    if (!githubParam) return;
    if (githubParam === "connected") {
      toast.success("GitHub connected");
      track("github_app_installed", { workspace });
    } else if (githubParam === "expired")
      toast.error("That install link expired. Start again from Get started.");
    else if (githubParam === "taken")
      toast.error("That GitHub installation is already connected to another workspace.");
    else if (githubParam === "unverified")
      toast.error(
        "GitHub did not confirm that you can use that installation. Start again from Connect GitHub.",
      );
    else if (githubParam === "none")
      toast.error(
        "GitHub lists no unclaimed installation of the App for your account. Install it with the button above.",
      );
    else if (githubParam === "several")
      toast.error(
        "GitHub lists more than one unclaimed installation for your account. Open the one you mean on GitHub and use Connect GitHub from there.",
      );
    onGithubParamHandled?.();
  }, [githubParam]);

  return (
    <>
      <div className="flex items-end gap-6">
        <div className="flex-1">
          <PageHeader
            title={`Welcome to ${overview.workspace.name}`}
            meta={
              <span className="max-w-2xl">
                Three steps to your first dbt run: let starfield read your dbt repository, connect
                the warehouse it builds into, then create the project. Invite your team at any
                point.
              </span>
            }
          />
        </div>
        <div className="flex w-[220px] shrink-0 flex-col items-end gap-1.5">
          <span className="text-sm text-fg-muted">
            <span className="font-semibold text-fg">{data.done} of 3 done</span> · setup
          </span>
          <span className="h-1.5 w-full overflow-hidden rounded-pill bg-border" aria-hidden>
            <span
              className="block h-1.5 bg-accent"
              style={{ width: `${Math.round((data.done / 3) * 100)}%` }}
            />
          </span>
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <StepCard
          step={1}
          tone={gitDone ? "done" : "current"}
          pill={gitDone ? "Done" : "Start here"}
          title="Connect GitHub"
          body="Install the starfield GitHub App on the repositories that hold your dbt projects."
          icon={<GitBranch />}
          meta={
            gitDone
              ? `Installed on ${data.github.account} · ${data.github.repositories} ${data.github.repositories === 1 ? "repository" : "repositories"} accessible`
              : "You choose the repositories. starfield reads them and reports check runs on pull requests; it never pushes code."
          }
          action={
            gitDone && data.github.installation ? (
              <Button variant="secondary" asChild>
                {/* Same tab: the start route sets the state cookie, GitHub's Save redirects back. */}
                <a href={data.github.manageUrl ?? githubManageUrl(data.github.installation)}>
                  Manage repository access
                </a>
              </Button>
            ) : gitDone ? (
              <p className="text-sm text-fg-subtle">Repository access is managed on GitHub.</p>
            ) : data.github.installUrl ? (
              // Same tab: both links round-trip through GitHub back to this page.
              <div className="flex flex-col gap-1.5">
                <Button variant="primary" asChild>
                  <a href={data.github.installUrl}>Install GitHub App</a>
                </Button>
                {data.github.attachUrl ? (
                  <>
                    <a href={data.github.attachUrl} className="text-xs text-accent-fg">
                      Already installed it on GitHub? Attach that installation
                    </a>
                    <span className="text-xs text-fg-subtle">
                      GitHub confirms which installations you belong to; one that no workspace has
                      claimed is attached here.
                    </span>
                  </>
                ) : null}
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <Button variant="primary" disabled>
                  Install GitHub App
                </Button>
                <span className="text-xs text-fg-subtle">
                  No GitHub App is set up on this stage yet.
                </span>
              </div>
            )
          }
        />
        <StepCard
          step={2}
          tone={whDone ? "done" : gitDone ? "current" : "next"}
          pill={whDone ? "Done" : gitDone ? "Start here" : "Next"}
          title="Connect a warehouse"
          body="Add the credentials dbt uses to build. They go to the secret store, and only runners receive them."
          icon={<Database />}
          meta={
            data.warehouse.passing
              ? `${data.warehouse.passing.name} · test passed ${data.warehouse.passing.when}`
              : data.warehouse.connections > 0
                ? `${data.warehouse.connections} connection${data.warehouse.connections === 1 ? "" : "s"} added · run Test connection on one to finish this step`
                : "Snowflake, BigQuery, Databricks, Redshift, Postgres or DuckDB/MotherDuck. We run dbt debug to prove it works."
          }
          action={
            <Button
              variant={!whDone && gitDone ? "primary" : "secondary"}
              disabled={!admin}
              onClick={() => goConnections(!whDone && data.warehouse.connections === 0)}
            >
              {whDone
                ? "Add another connection"
                : data.warehouse.connections > 0
                  ? "Open connections"
                  : "Add connection"}
            </Button>
          }
        />
        <StepCard
          step={3}
          tone={data.project ? "done" : gitDone && whDone ? "current" : "locked"}
          pill={
            data.project
              ? "Done"
              : gitDone && whDone
                ? "Start here"
                : gitDone
                  ? "Needs step 2"
                  : whDone
                    ? "Needs step 1"
                    : "Needs steps 1 and 2"
          }
          title="Create your first project"
          body="Pick the repository, map environments to the connection, and schedule the first job."
          icon={<LayoutGrid />}
          meta={
            data.project
              ? `${data.project.name} is set up`
              : gitDone && whDone
                ? `${data.github.account} and ${data.warehouse.passing?.name ?? "your warehouse"} are ready. The wizard starts pre-filled.`
                : "Unlocks once a repository and a warehouse are connected."
          }
          action={
            data.project ? (
              <Button
                onClick={() =>
                  navigate({
                    to: "/w/$workspace/p/$project",
                    params: { workspace, project: data.project?.slug ?? "" },
                  })
                }
              >
                Open project
              </Button>
            ) : (
              <Button
                variant={gitDone && whDone ? "primary" : "secondary"}
                disabled={!gitDone || !whDone || !admin}
                onClick={() =>
                  navigate({ to: "/w/$workspace/projects/new", params: { workspace } })
                }
              >
                Create project
              </Button>
            )
          }
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-[2fr_1fr]">
        <SampleCard workspace={workspace} data={data} />
        <Card className="flex flex-col gap-2.5 p-5">
          <div className="flex items-center gap-2.5">
            <span
              className="flex size-10 items-center justify-center rounded-md bg-surface-inset text-fg-muted [&>svg]:size-5"
              aria-hidden
            >
              <Users />
            </span>
            <span className="flex-1" />
            <span className="rounded-pill bg-surface-inset px-2 py-0.5 text-xs font-semibold text-fg-muted">
              Optional
            </span>
          </div>
          <div className="flex flex-col gap-1">
            <h3 className="text-md font-semibold">Invite your team</h3>
            <p className="text-fg-muted">
              {data.defaultTeam
                ? `They join ${data.defaultTeam.name}, created with this workspace.`
                : "Bring teammates into the workspace."}{" "}
              Nothing else waits on this.
            </p>
          </div>
          <span className="flex-1" />
          <Button
            disabled={!admin}
            onClick={() =>
              navigate({
                to: "/w/$workspace/$section",
                params: { workspace, section: "members" },
                search: { invite: true },
              })
            }
          >
            Invite people
          </Button>
        </Card>
      </div>
    </>
  );
}

/**
 * The sample project: no repository, no warehouse. Each run builds it in a temporary DuckDB
 * database the runner makes and deletes, so the only cost is compute minutes — which is what the
 * acknowledgement is about, and why creating it without ticking that box is refused here.
 */
function SampleCard({ workspace, data }: { workspace: string; data: GetStarted }) {
  const ackId = useId();
  const [ack, setAck] = useState(false);
  const [tried, setTried] = useState(false);
  const create = useCreateSampleProject(workspace);
  const navigate = useNavigate();
  const sample = data.sample;
  const run = sample?.run ?? null;
  const building = run !== null && (run.status === "queued" || run.status === "running");
  const failed = run !== null && (run.status === "failed" || run.status === "cancelled");
  const showError = tried && !ack;

  const openRun = () =>
    sample && run
      ? navigate({
          to: "/w/$workspace/p/$project/runs/$runId",
          params: { workspace, project: sample.slug, runId: `run_${run.number}` },
        })
      : undefined;
  const openProject = () =>
    sample
      ? navigate({
          to: "/w/$workspace/p/$project",
          params: { workspace, project: sample.slug },
        })
      : undefined;

  const onCreate = () => {
    if (!ack) {
      setTried(true);
      return;
    }
    create.mutate(undefined, {
      onSuccess: (r) => toast.success(`Building the sample project · run #${r.runNumber}`),
      onError: (e) => toast.error(e.message),
    });
  };

  return (
    <Card className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_340px]" bodyClassName="contents">
      <div className="flex flex-col gap-3 p-5">
        <div className="flex items-center gap-2.5">
          <span
            className="flex size-10 items-center justify-center rounded-md bg-ok-subtle text-ok-fg [&>svg]:size-5"
            aria-hidden
          >
            <Play />
          </span>
          <span className="flex-1" />
          <span className="rounded-pill bg-ok-subtle px-2 py-0.5 text-xs font-semibold text-ok-fg">
            No setup needed
          </span>
        </div>
        <div className="flex flex-col gap-1">
          <h3 className="text-md font-semibold">Try the sample project first</h3>
          <p className="text-fg-muted">
            A small dbt project (5 models, 3 seeds, 16 tests) that builds in a temporary database
            created for each run and deleted when it finishes.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {["Runs and logs", "Lineage", "Model detail"].map((c) => (
            <span
              key={c}
              className="rounded-pill bg-surface-inset px-2 py-0.5 text-sm text-fg-muted"
            >
              {c}
            </span>
          ))}
        </div>
        <span className="flex-1" />
        <p className="text-sm text-fg-subtle">
          Results and lineage are kept. It doesn't take your project slot.
        </p>
      </div>
      <div className="flex flex-col gap-3 border-t border-border-subtle bg-surface-subtle p-5 md:border-t-0 md:border-l">
        {sample ? (
          <>
            <span className="text-xs font-medium tracking-wide text-fg-subtle uppercase">
              {building ? "Building the sample" : failed ? "Last run" : "Sample project"}
            </span>
            <span className="flex items-center gap-2 font-medium">
              {building ? <Spinner className="size-3" /> : null}
              {building
                ? (run?.progressLabel ?? "Queued · waiting for a runner")
                : failed
                  ? `Run #${run?.number} ${run?.status}`
                  : "Built and ready"}
            </span>
            {building ? (
              <span className="h-1 overflow-hidden rounded-pill bg-border" aria-hidden>
                <span
                  className="block h-1 bg-accent"
                  style={{ width: `${run?.progressPct ?? 0}%` }}
                />
              </span>
            ) : null}
            <p className="text-sm text-fg-subtle">
              {building
                ? "A temporary database for this run only, deleted when it finishes. It uses your compute minutes. You can keep setting up meanwhile."
                : "Run it again any time from the project's Jobs screen."}
            </p>
            <span className="flex-1" />
            <div className="flex flex-col gap-2">
              <Button variant="primary" onClick={openProject}>
                Open sample project
              </Button>
              {run ? <Button onClick={openRun}>Open run #{run.number}</Button> : null}
            </div>
          </>
        ) : (
          <>
            <span className="text-xs font-medium tracking-wide text-fg-subtle uppercase">
              Compute usage
            </span>
            <label
              htmlFor={ackId}
              className={cn(
                "flex items-start gap-2.5 rounded-md border px-3 py-2.5 text-left",
                showError
                  ? "border-err-border bg-err-subtle"
                  : ack
                    ? "border-accent-border bg-accent-subtle"
                    : "border-border bg-surface",
              )}
            >
              <Checkbox
                id={ackId}
                checked={ack}
                onCheckedChange={(v) => setAck(v === true)}
                className="mt-0.5"
              />
              <span>
                I understand each run uses my account's compute minutes, about 1 minute per run.
              </span>
            </label>
            {showError ? (
              <span className="flex items-center gap-1.5 text-sm text-err-fg">
                <AlertCircle className="size-3.5" aria-hidden />
                Confirm compute usage to create the sample project.
              </span>
            ) : null}
            <span className="flex-1" />
            {data.canAdmin ? (
              <Button
                variant="primary"
                loading={create.isPending}
                onClick={onCreate}
                className="whitespace-nowrap"
              >
                Create sample project
              </Button>
            ) : (
              <p className="text-sm text-fg-subtle">
                Ask a workspace admin to create the sample project.
              </p>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
