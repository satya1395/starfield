import { Badge, Button, MetaChip, PageHeader, toast } from "@starfield/ui";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Database, GitBranch, Share2 } from "lucide-react";
import { RunNowMenu } from "@/features/runs/RunNowMenu";
import { useProjectNav } from "@/features/shell/useProjectNav";
import {
  homeQuery,
  projectQuery,
  runsQuery,
  useActiveRuns,
  useTriggerRun,
} from "@/lib/api/queries";
import { useCanEdit } from "@/lib/role";
import { AttentionStrip } from "./AttentionStrip";
import { LastRunTile } from "./LastRunTile";
import { RecentRuns } from "./RecentRuns";
import { FailingTests, Scheduled } from "./SideCards";
import { GlanceTiles, RunStrip } from "./Tiles";

export function HomePage({
  workspace,
  project,
  env,
}: {
  workspace: string;
  project: string;
  env: string;
}) {
  const { data: detail } = useSuspenseQuery(projectQuery(workspace, project));
  const { data: home } = useSuspenseQuery(homeQuery(workspace, project, env));
  // Earlier runs are the Runs list's first page — one read model, one cache entry — minus the
  // latest run, which the "Last run" tile owns.
  const { data: recent } = useQuery(
    runsQuery(workspace, project, {
      env,
      status: "all",
      job: "all",
      trigger: "all",
      range: "7d",
      q: "",
      page: 1,
      pageSize: 6,
    }),
  );
  const active = useActiveRuns(workspace, project, env);
  const go = useProjectNav(workspace, project);
  const currentEnv = detail.environments.find((e) => e.slug === env);
  const envName = currentEnv?.name ?? env;
  const trigger = useTriggerRun(workspace, project);
  // A project viewer may look at Home but not start a run from it.
  const canEdit = useCanEdit(workspace, project);
  const mainJobRunning = active.runs.some((r) => r.jobId === home.mainJob.id);

  const run = (commands?: string[]) =>
    trigger.mutate(
      { jobId: home.mainJob.id, environmentSlug: env, commands },
      {
        onSuccess: (r) =>
          toast.success(
            `Started ${home.mainJob.name} #${r.number}${commands ? " with overrides" : ""}`,
            { action: { label: "Open run", onClick: () => go(`runs/${r.id}`) } },
          ),
        onError: (e) => toast.error(`Could not start ${home.mainJob.name}: ${e.message}`),
      },
    );

  return (
    <>
      <PageHeader
        title={detail.project.name}
        mono
        meta={
          <span className="flex w-full flex-wrap items-center gap-2 text-fg-subtle">
            <MetaChip mono icon={<GitBranch />}>
              {detail.project.repository.fullName} · {detail.project.repository.branch}
            </MetaChip>
            {currentEnv ? (
              <MetaChip mono icon={<Database />}>
                {currentEnv.connection} · {currentEnv.schema}
              </MetaChip>
            ) : null}
            <MetaChip mono>dbt {detail.dbtVersion}</MetaChip>
            <span className="basis-full text-sm">
              {envName} · synced {detail.syncedAgo}
            </span>
            {home.schedulerPaused ? <Badge tone="warn">Scheduler paused</Badge> : null}
          </span>
        }
        actions={
          <>
            <Button size="xl" onClick={() => go("settings")}>
              Edit project
            </Button>
            <Button size="xl" onClick={() => go("lineage")}>
              <Share2 className="size-4" aria-hidden /> View lineage
            </Button>
            {canEdit ? (
              <RunNowMenu
                jobName={home.mainJob.name}
                running={mainJobRunning}
                pending={trigger.isPending}
                onRun={run}
                onChooseJob={() => go("jobs")}
              />
            ) : null}
          </>
        }
      />
      <AttentionStrip items={home.attention} onOpen={go} />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <LastRunTile lastRun={home.lastRun} go={go}>
          <RunStrip runs={home.strip} go={go} />
        </LastRunTile>
        <GlanceTiles
          tiles={home.tiles}
          envName={envName}
          production={currentEnv?.kind === "production"}
          go={go}
        />
      </div>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]">
        <div className="flex flex-col gap-4">
          <RecentRuns
            runs={(recent?.items ?? []).filter((r) => r.id !== home.lastRun?.id)}
            go={go}
          />
          <FailingTests tests={home.failingTests} since={home.failingSince} go={go} />
        </div>
        <Scheduled jobs={home.scheduled} ci={home.ci} go={go} />
      </div>
    </>
  );
}
