import {
  ActiveRuns,
  asDbtLine,
  dbtVersionOf,
  RunAction,
  RunActionResult,
  RunArtifactsTab,
  RunDetail,
  RunModelsTab,
  RunSourcesTab,
  RunStatusUpdate,
  RunsPage,
  RunsQuery,
  RunTestsTab,
  StepLogs,
} from "@starfield/contracts";
import { and, asc, desc, eq, inArray, max, sql } from "drizzle-orm";
import { afterCommit, getDb, schema } from "../db";
import {
  type AppContext,
  initialsOf,
  type Project,
  requireProject,
  requireProjectRole,
  requireUser,
  requireWorkspace,
  type User,
} from "../lib/context";
import { finalizeRun } from "../lib/finalizeRun";
import { badRequest, conflict, notFound } from "../lib/http";
import { launchRunners } from "../lib/launcher";
import { readStepLogs, streamRunLogs } from "../lib/logStream";
import { defineRoute, newRouter } from "../lib/openapi";
import { assertCanRun } from "../lib/plan";
import { ago, dayLabel, duration, stepDuration } from "../lib/time";
import { publicRunId, runNumberFromId, toRunListItem } from "./mappers";
import { streamArtifact } from "./runner";

type Vars = AppContext["var"];
type Run = typeof schema.runs.$inferSelect;
type Job = typeof schema.jobs.$inferSelect;

/** Creates a queued run with its step plan. The runner (or the dev simulator) advances it. */
export async function createRun(opts: {
  workspaceId: string;
  project: Project;
  job: Job;
  environmentId: string;
  commands: string[];
  overridden: boolean;
  user: User | null;
  trigger?: string;
  kind?: "manual" | "scheduled" | "ci" | "merge";
  gitSha?: string;
  gitMessage?: string;
  /** The pull request a `ci` run builds; the CI environment's schema is named after it. */
  prNumber?: number;
  /** The run this one re-runs; the original row is never touched. */
  rerunOfRunId?: string;
  /** Carried across a re-run so Run detail can still say how many attempts this work has had. */
  retries?: number;
}) {
  // Every path that starts work (Run now, the scheduler, pull requests, the sample) comes through
  // here, so this is the one place a spent or ended trial stops new runs.
  await assertCanRun(opts.workspaceId);
  const db = getDb();
  // The job may have become an upgrade probe since the caller's run was planned (a re-run builds
  // the original's environment with the job as it is now). Another dbt version never builds where
  // lineage is recorded: its models would replace the project's.
  const line = asDbtLine(opts.project.dbtVersion);
  if (opts.job.dbtVersion && asDbtLine(opts.job.dbtVersion) !== line) {
    const [environment] = await db
      .select({ contributesToLineage: schema.environments.contributesToLineage })
      .from(schema.environments)
      .where(eq(schema.environments.id, opts.environmentId))
      .limit(1);
    if (environment?.contributesToLineage)
      throw badRequest(
        `${opts.job.name} builds on dbt ${opts.job.dbtVersion}, so it cannot run in an environment that contributes to lineage.`,
      );
  }
  // Run numbers are per project and unique: lock the project row so two runs started at the same
  // moment are numbered one after the other instead of both taking max + 1.
  await db
    .select({ id: schema.projects.id })
    .from(schema.projects)
    .where(eq(schema.projects.id, opts.project.id))
    .for("no key update");
  const [agg] = await db
    .select({ n: max(schema.runs.number) })
    .from(schema.runs)
    .where(eq(schema.runs.projectId, opts.project.id));
  const number = (agg?.n ?? 4800) + 1;
  const trigger =
    opts.trigger ??
    (opts.overridden
      ? `Manual · ${opts.commands.join(" && ")}`
      : `Manual · ${opts.user ? initialsOf(opts.user.name) : "system"}`);
  const [run] = await db
    .insert(schema.runs)
    .values({
      workspaceId: opts.workspaceId,
      projectId: opts.project.id,
      number,
      jobId: opts.job.id,
      jobName: opts.job.name,
      environmentId: opts.environmentId,
      status: "queued",
      kind: opts.kind ?? "manual",
      trigger,
      triggeredByUserId: opts.user?.id ?? null,
      triggeredByLabel:
        opts.user?.name ?? (opts.kind === "ci" || opts.kind === "merge" ? "GitHub" : "Scheduler"),
      commands: opts.commands,
      overridden: opts.overridden,
      gitSha: opts.gitSha ?? null,
      gitMessage: opts.gitMessage ?? null,
      prNumber: opts.prNumber ?? null,
      rerunOfRunId: opts.rerunOfRunId ?? null,
      retries: opts.retries ?? 0,
      result: "Queued · waiting for a runner",
      progressPct: 0,
      progressLabel: "queued",
    })
    .returning();
  if (!run) throw new Error("run insert failed");
  const plan = [
    { name: opts.project.sample ? "Copy sample project" : "Clone repository", command: null },
    { name: "dbt deps", command: "dbt deps" },
    { name: "dbt seed", command: "dbt seed" },
    ...opts.commands.map((cmd) => ({ name: cmd.split(/\s+/).slice(0, 2).join(" "), command: cmd })),
    ...(opts.job.generateDocs ? [{ name: "dbt docs generate", command: "dbt docs generate" }] : []),
  ];
  await db.insert(schema.runSteps).values(
    plan.map((p, i) => ({
      workspaceId: opts.workspaceId,
      runId: run.id,
      index: i + 1,
      name: p.name,
      command: p.command,
      state: "pending" as const,
      sub: "Queued",
    })),
  );
  // Once the queued run is committed, so a task that starts fast can claim it.
  afterCommit(() => void launchRunners(`run-${run.number}`));
  return run;
}

const rangeDays = { "24h": 1, "7d": 7, "30d": 30, "90d": 90 } as const;

/**
 * Environments a screen scoped to `env` covers: the environment itself, plus CI when the
 * selected environment is production (CI runs gate merges to the production branch).
 */
export async function scopedEnvironments(projectId: string, envSlug: string) {
  const envs = await getDb()
    .select()
    .from(schema.environments)
    .where(eq(schema.environments.projectId, projectId));
  const selected = envs.find((e) => e.slug === envSlug);
  const ids = envs
    .filter((e) => e.slug === envSlug || (envSlug === "prod" && e.kind === "ci"))
    .map((e) => e.id);
  return { envs, selected, ids };
}

/** Name of the step a run failed (or was cancelled) at — the result line on the Runs list. */
const failedStepName = sql<string | null>`(
  select s.name from ${schema.runSteps} s
  where s.run_id = ${schema.runs.id} and s.state in ('fail', 'cancel')
  order by s.index limit 1
)`;

const orderedAt = sql`coalesce(${schema.runs.startedAt}, ${schema.runs.createdAt})`;

const runFields = {
  run: schema.runs,
  actorName: schema.users.name,
  failedStep: failedStepName,
  envSlug: schema.environments.slug,
};

export const runRoutes = newRouter<Vars>()
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/runs", {
      tags: ["runs"],
      summary: "List a project's runs, filtered and paged",
      guard: [requireUser, requireWorkspace, requireProject],
      // Not wired as `query`: the handler builds `RunsQuery.parse({ ...raw, page: Number(...),
      // pageSize: Number(...) })` from the raw string query params, and `RunsQuery.page`/
      // `pageSize` are `z.number()` — validating the raw (string) query against that schema here
      // would reject every request that passes `page`/`pageSize` at all.
      response: RunsPage,
    }),
    async (c) => {
      const p = c.get("project");
      const raw = c.req.query();
      const q = RunsQuery.parse({
        ...raw,
        page: raw.page ? Number(raw.page) : undefined,
        pageSize: raw.pageSize ? Number(raw.pageSize) : undefined,
      });
      const db = getDb();
      const { ids } = await scopedEnvironments(p.id, q.env);
      if (ids.length === 0) throw notFound("Environment not found");

      const scope = and(eq(schema.runs.projectId, p.id), inArray(schema.runs.environmentId, ids));
      const needle = q.q.trim();
      const conditions = [scope];
      if (q.status !== "all") conditions.push(eq(schema.runs.status, q.status));
      if (q.job !== "all") conditions.push(eq(schema.runs.jobName, q.job));
      if (q.trigger !== "all") conditions.push(eq(schema.runs.kind, q.trigger));
      if (needle)
        conditions.push(
          sql`(${schema.runs.number}::text ilike ${`%${needle.replace(/^#/, "")}%`}
            or ${schema.runs.jobName} ilike ${`%${needle}%`}
            or ${schema.runs.result} ilike ${`%${needle}%`}
            or ${schema.runs.trigger} ilike ${`%${needle}%`})`,
        );
      const filtered = and(...conditions);
      const since = new Date(Date.now() - rangeDays[q.range] * 86_400_000);
      const inRange = and(filtered, sql`${orderedAt} >= ${since}`);
      const bucket = rangeDays[q.range] > 30 ? "week" : "day";

      const [items, [totals], [scopeCounts], buckets, jobRows] = await Promise.all([
        db
          .select(runFields)
          .from(schema.runs)
          .leftJoin(schema.users, eq(schema.users.id, schema.runs.triggeredByUserId))
          .leftJoin(schema.environments, eq(schema.environments.id, schema.runs.environmentId))
          .where(filtered)
          .orderBy(desc(orderedAt), desc(schema.runs.number))
          .limit(q.pageSize)
          .offset((q.page - 1) * q.pageSize),
        db.select({ total: sql<number>`count(*)::int` }).from(schema.runs).where(filtered),
        db
          .select({
            total: sql<number>`count(*)::int`,
            running: sql<number>`count(*) filter (where ${schema.runs.status} in ('running','queued'))::int`,
          })
          .from(schema.runs)
          .where(scope),
        db
          .select({
            day: sql<string>`date_trunc(${bucket}, ${orderedAt})`,
            ok: sql<number>`count(*) filter (where ${schema.runs.status} = 'succeeded')::int`,
            warn: sql<number>`count(*) filter (where ${schema.runs.status} = 'warning')::int`,
            fail: sql<number>`count(*) filter (where ${schema.runs.status} = 'failed')::int`,
            finished: sql<number>`count(*) filter (where ${schema.runs.status} not in ('running','queued'))::int`,
          })
          .from(schema.runs)
          .where(inRange)
          .groupBy(sql`1`)
          .orderBy(sql`1`),
        db
          .select({
            slug: schema.jobs.slug,
            name: schema.jobs.name,
            trigger: schema.jobs.trigger,
            environmentId: schema.jobs.environmentId,
          })
          .from(schema.jobs)
          .where(eq(schema.jobs.projectId, p.id))
          .orderBy(schema.jobs.name),
      ]);

      const sum = (k: "ok" | "warn" | "fail" | "finished") => buckets.reduce((n, b) => n + b[k], 0);
      const finished = sum("finished");
      const succeeded = sum("ok");
      const [durations] = await db
        .select({
          median: sql<
            number | null
          >`percentile_cont(0.5) within group (order by ${schema.runs.durationMs})`,
          p95: sql<
            number | null
          >`percentile_cont(0.95) within group (order by ${schema.runs.durationMs})`,
          runTime: sql<number>`coalesce(sum(${schema.runs.durationMs}), 0)::bigint`,
          count: sql<number>`count(*)::int`,
        })
        .from(schema.runs)
        .where(and(inRange, sql`${schema.runs.durationMs} is not null`));
      // The summary strip counts runs in the range; the table's total pages every matching run.
      const [ranged] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(schema.runs)
        .where(inRange);
      const inRangeCount = ranged?.count ?? 0;
      const daysInRange = { "24h": 1, "7d": 7, "30d": 30, "90d": 90 }[q.range];
      const inEnv = jobRows.filter((j) => ids.includes(j.environmentId));
      const mainJob = inEnv.find((j) => j.trigger === "daily") ?? inEnv[0] ?? null;
      return c.json(
        RunsPage.parse({
          items: items.map((r) =>
            toRunListItem(r.run, r.envSlug ?? undefined, r.actorName, r.failedStep),
          ),
          total: totals?.total ?? 0,
          totalAll: scopeCounts?.total ?? 0,
          running: scopeCounts?.running ?? 0,
          page: q.page,
          pageSize: q.pageSize,
          jobs: inEnv.filter((j) => j.trigger !== "pr").map((j) => j.name),
          mainJob: mainJob ? { id: mainJob.slug, name: mainJob.name } : null,
          stats: {
            finished,
            succeeded,
            failed: sum("fail"),
            warned: sum("warn"),
            successRate: finished ? Math.round((succeeded / finished) * 1000) / 10 : 100,
            count: inRangeCount,
            perDayAvg: Math.round((inRangeCount / daysInRange) * 10) / 10,
            medianMs: durations?.median == null ? null : Math.round(Number(durations.median)),
            p95Ms: durations?.p95 == null ? null : Math.round(Number(durations.p95)),
            runTimeMs: Number(durations?.runTime ?? 0),
          },
          perDay: buckets.map((b) => ({
            day: dayLabel(new Date(b.day)),
            ok: b.ok,
            warn: b.warn,
            fail: b.fail,
          })),
        }),
      );
    },
  )

  /** Poll target for Home, Runs and Jobs: the runs still in flight, nothing else. */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/runs/active", {
      tags: ["runs"],
      summary: "List the runs still in flight",
      guard: [requireUser, requireWorkspace, requireProject],
      response: ActiveRuns,
    }),
    async (c) => {
      const p = c.get("project");
      const { ids } = await scopedEnvironments(p.id, c.req.query("env") ?? "prod");
      const rows = ids.length
        ? await getDb()
            .select({
              number: schema.runs.number,
              status: schema.runs.status,
              jobSlug: schema.jobs.slug,
              progressPct: schema.runs.progressPct,
              progressLabel: schema.runs.progressLabel,
              result: schema.runs.result,
            })
            .from(schema.runs)
            .leftJoin(schema.jobs, eq(schema.jobs.id, schema.runs.jobId))
            .where(
              and(
                eq(schema.runs.projectId, p.id),
                inArray(schema.runs.environmentId, ids),
                inArray(schema.runs.status, ["running", "queued"]),
              ),
            )
            .orderBy(desc(schema.runs.number))
        : [];
      return c.json(
        ActiveRuns.parse({
          running: rows.length,
          runs: rows.map((r) => ({
            id: publicRunId(r.number),
            number: r.number,
            status: r.status,
            jobId: r.jobSlug ?? "",
            progress:
              r.progressPct === null
                ? null
                : { pct: r.progressPct, label: r.progressLabel ?? r.result },
          })),
        }),
      );
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/runs/:runId", {
      tags: ["runs"],
      summary: "Get a run's full detail",
      guard: [requireUser, requireWorkspace, requireProject],
      response: RunDetail,
    }),
    async (c) => {
      const p = c.get("project");
      const db = getDb();
      const [row] = await db
        .select({
          run: schema.runs,
          actorName: schema.users.name,
          failedStep: failedStepName,
          env: schema.environments,
          conn: { name: schema.connections.name, type: schema.connections.type },
        })
        .from(schema.runs)
        .leftJoin(schema.users, eq(schema.users.id, schema.runs.triggeredByUserId))
        .leftJoin(schema.environments, eq(schema.environments.id, schema.runs.environmentId))
        .leftJoin(
          schema.connections,
          and(
            eq(schema.connections.id, schema.environments.connectionId),
            eq(schema.connections.workspaceId, p.workspaceId),
          ),
        )
        .where(
          and(
            eq(schema.runs.projectId, p.id),
            eq(schema.runs.number, runNumberFromId(c.req.param("runId") as string)),
          ),
        )
        .limit(1);
      if (!row) throw notFound("Run not found");
      const { run, env, conn } = row;
      const [steps, job, [counts], slowest, artifactNames] = await Promise.all([
        db
          .select()
          .from(schema.runSteps)
          .where(eq(schema.runSteps.runId, run.id))
          .orderBy(asc(schema.runSteps.index)),
        run.jobId
          ? db
              .select()
              .from(schema.jobs)
              .where(eq(schema.jobs.id, run.jobId))
              .limit(1)
              .then((r) => r[0] ?? null)
          : Promise.resolve(null),
        db
          .select({
            // Distinct nodes, not executions: `dbt seed` then `dbt build` runs each seed twice.
            models: sql<number>`count(distinct ${schema.runResults.name}) filter (where ${schema.runResults.type} in ('model','seed','snapshot'))::int`,
            tests: sql<number>`count(distinct ${schema.runResults.name}) filter (where ${schema.runResults.type} = 'test')::int`,
            testsFailed: sql<number>`count(distinct ${schema.runResults.name}) filter (where ${schema.runResults.type} = 'test' and ${schema.runResults.status} in ('fail','error','runtime_error'))::int`,
            sources: sql<number>`count(distinct ${schema.runResults.name}) filter (where ${schema.runResults.type} = 'source')::int`,
            artifacts: sql<number>`(select count(*) from ${schema.artifacts} a where a.run_id = ${run.id})::int`,
          })
          .from(schema.runResults)
          .where(eq(schema.runResults.runId, run.id)),
        db
          .select({ name: schema.runResults.name, ms: schema.runResults.executionMs })
          .from(schema.runResults)
          .where(
            and(
              eq(schema.runResults.runId, run.id),
              inArray(schema.runResults.type, ["model", "seed", "snapshot"]),
            ),
          )
          .orderBy(desc(schema.runResults.executionMs))
          .limit(1)
          .then((r) => r[0] ?? null),
        db
          .select({ name: schema.artifacts.name })
          .from(schema.artifacts)
          .where(eq(schema.artifacts.runId, run.id))
          .orderBy(asc(schema.artifacts.name))
          .limit(4)
          .then((r) => r.map((a) => a.name)),
      ]);
      const projectVersion = dbtVersionOf(asDbtLine(p.dbtVersion));
      // The runner records the exact version at claim. Until then a queued run shows the line it
      // will build on: the job's own line when the job is an upgrade probe, else the
      // project's pin. Without this a queued probe re-run read as the project's version.
      const builtWith =
        run.dbtVersion ??
        (job?.dbtVersion ? dbtVersionOf(asDbtLine(job.dbtVersion)) : projectVersion);
      const runningStep = steps.find((s) => s.state === "run")?.index;
      const failedStepIndex = steps.find((s) => s.state === "fail" || s.state === "cancel")?.index;
      const running = run.status === "running" || run.status === "queued";
      // The banner is the single owner of the outcome; for a failure its body is the last
      // ERROR line the failing step logged, so "why" needs no scrolling.
      const lastError =
        run.status === "failed" && failedStepIndex
          ? await db
              .select({ msg: schema.runLogs.msg })
              .from(schema.runLogs)
              .where(
                and(
                  eq(schema.runLogs.runId, run.id),
                  eq(schema.runLogs.step, failedStepIndex),
                  eq(schema.runLogs.level, "ERROR"),
                ),
              )
              .orderBy(desc(schema.runLogs.n))
              .limit(1)
              .then((r) => r[0]?.msg ?? null)
          : null;
      // No ERROR line (an older runner, or a step that died before it could stream one): the
      // failed step's own sub text is the next best "why".
      const failedStep = steps.find((s) => s.state === "fail");
      const failedStepSub = failedStep?.sub?.trim() || null;
      const banner = running
        ? {
            tone: "accent",
            title:
              run.status === "queued"
                ? "Queued · waiting for a runner"
                : `${run.retries ? "Re-run" : "Run"} in progress · step ${runningStep ?? 1} of ${steps.length}`,
            body: run.retries
              ? "Streaming logs below. Models already built are reused; only the failed step and everything after it are executed."
              : "Streaming logs below.",
          }
        : run.status === "failed"
          ? {
              tone: "err",
              // "exited with code 1" is a dbt step's story; the clone step has no command
              // and never exited with 1, so it just failed.
              title: `Failed at step ${failedStepIndex ?? "?"} of ${steps.length} · ${failedStep?.name ?? "step"}${failedStep?.command ? " exited with code 1" : " failed"}`,
              body: lastError ?? failedStepSub ?? run.result,
            }
          : run.status === "cancelled"
            ? {
                tone: "neutral",
                title: `Cancelled at step ${failedStepIndex ?? "?"}`,
                body: "Nothing was rolled back. Models built before the cancel remain in the warehouse. Re-run from failure to finish.",
              }
            : run.fixedOnRetry
              ? {
                  tone: "ok",
                  title: "Succeeded on retry",
                  body: run.result,
                }
              : run.status === "warning"
                ? { tone: "warn", title: "Succeeded with warnings", body: run.result }
                : { tone: "ok", title: "Succeeded · all steps passed", body: run.result };
      const startedAt = run.startedAt ?? run.createdAt;
      return c.json(
        RunDetail.parse({
          run: toRunListItem(run, env?.slug, row.actorName, row.failedStep),
          startedAt: `today ${startedAt.toTimeString().slice(0, 8)}`,
          endedAt: run.finishedAt ? run.finishedAt.toTimeString().slice(0, 8) : null,
          wallDuration: running ? null : duration(run.durationMs),
          environment: {
            id: env?.slug ?? "prod",
            slug: env?.slug ?? "prod",
            name: env?.name ?? "Production",
            kind: env?.kind ?? "production",
            connection: conn?.name ?? "",
            schema: env?.schema ?? "",
            lastRunAt: ago(startedAt),
          },
          commit: { sha: (run.gitSha ?? "").slice(0, 7), message: run.gitMessage ?? "" },
          retries: run.retries,
          fixedOnRetry: run.fixedOnRetry,
          banner,
          steps: steps.map((s) => ({
            index: s.index,
            name: s.name,
            duration: s.state === "pass" || s.state === "fail" ? stepDuration(s.seconds) : null,
            seconds: s.seconds,
            sub: s.sub,
            state: s.state,
            progress: s.progress,
          })),
          config: {
            job: run.jobName,
            jobId: job?.slug ?? "",
            schedule:
              job?.trigger === "pr"
                ? "on pull_request → main"
                : `${job?.cron ?? ""} · UTC`.replace(/^ · UTC$/, "—"),
            target: `${env?.slug ?? "prod"} · ${job?.threads ?? env?.threads ?? 8} threads`,
            warehouse: [conn?.name, env?.database, env?.size].filter(Boolean).join(" · ") || "—",
            // What this run actually built with, not the project's pin today: an upgrade probe,
            // or a run from before the pin moved, says so here.
            dbt: `${builtWith} · ${(conn?.type ?? "warehouse").toLowerCase()}${builtWith === projectVersion ? "" : " · probe"}`,
            command: run.commands.join(" && "),
          },
          counts: counts ?? {
            models: 0,
            tests: 0,
            testsFailed: 0,
            sources: 0,
            artifacts: 0,
          },
          slowest: slowest && slowest.ms > 0 ? slowest : null,
          artifactNames,
        }),
      );
    },
  )

  /** < 500 B poll while a run is in flight; the page refetches in full once it goes terminal. */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/runs/:runId/status", {
      tags: ["runs"],
      summary: "Get a run's status and step progress (poll target)",
      guard: [requireUser, requireWorkspace, requireProject],
      response: RunStatusUpdate,
    }),
    async (c) => {
      const p = c.get("project");
      const db = getDb();
      const [run] = await db
        .select({
          id: schema.runs.id,
          status: schema.runs.status,
          result: schema.runs.result,
          progressPct: schema.runs.progressPct,
          progressLabel: schema.runs.progressLabel,
        })
        .from(schema.runs)
        .where(
          and(
            eq(schema.runs.projectId, p.id),
            eq(schema.runs.number, runNumberFromId(c.req.param("runId") as string)),
          ),
        )
        .limit(1);
      if (!run) throw notFound("Run not found");
      const steps = await db
        .select({
          index: schema.runSteps.index,
          state: schema.runSteps.state,
          progress: schema.runSteps.progress,
          sub: schema.runSteps.sub,
        })
        .from(schema.runSteps)
        .where(eq(schema.runSteps.runId, run.id))
        .orderBy(asc(schema.runSteps.index));
      const running = run.status === "running" || run.status === "queued";
      return c.json(
        RunStatusUpdate.parse({
          status: run.status,
          progress:
            running && run.progressPct !== null
              ? { pct: run.progressPct, label: run.progressLabel ?? run.result }
              : null,
          steps,
        }),
      );
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/runs/:runId/models", {
      tags: ["runs"],
      summary: "Get a run's Models tab",
      guard: [requireUser, requireWorkspace, requireProject],
      response: RunModelsTab,
    }),
    async (c) => {
      const results = await runResultsOf(c.get("project").id, c.req.param("runId") as string, [
        "model",
        "seed",
        "snapshot",
      ]);
      // One row per node: a seed executed by both `dbt seed` and `dbt build` keeps its last outcome.
      const latest = new Map<string, (typeof results)[number]>();
      for (const r of results) latest.set(`${r.type}:${r.name}`, r);
      const rows = [...latest.values()]
        .map((r) => ({
          name: r.name,
          path: `${r.type}s/${r.name}`,
          materialized:
            r.type === "seed" ? "seed" : r.type === "snapshot" ? "snapshot" : ("table" as const),
          status: r.status === "success" ? "success" : r.status === "skipped" ? "skipped" : "error",
          duration: fmtSecs(r.executionMs),
          seconds: r.executionMs / 1000,
          rows: r.rows === null ? null : r.rows.toLocaleString(),
          changed: false,
        }))
        .sort((a, b) => b.seconds - a.seconds);
      return c.json(
        RunModelsTab.parse({
          rows,
          succeeded: rows.filter((r) => r.status === "success").length,
          errors: rows.filter((r) => r.status === "error").length,
          skipped: rows.filter((r) => r.status === "skipped").length,
        }),
      );
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/runs/:runId/tests", {
      tags: ["runs"],
      summary: "Get a run's Tests tab",
      guard: [requireUser, requireWorkspace, requireProject],
      response: RunTestsTab,
    }),
    async (c) => {
      const results = await runResultsOf(c.get("project").id, c.req.param("runId") as string, [
        "test",
      ]);
      // Which model a test checks is stored from the manifest; nothing is guessed from its name.
      const testModel = new Map(
        (
          await getDb()
            .select({ name: schema.tests.name, model: schema.tests.model })
            .from(schema.tests)
            .where(eq(schema.tests.projectId, c.get("project").id))
        ).map((t) => [t.name, t.model]),
      );
      const rows = results.map((r) => {
        const kind =
          r.status === "fail" || r.status === "error" || r.status === "runtime_error"
            ? ("fail" as const)
            : r.status === "warn"
              ? ("warn" as const)
              : r.status === "skipped"
                ? ("skip" as const)
                : ("pass" as const);
        return {
          name: r.name,
          model: testModel.get(r.name) ?? "",
          kind,
          result:
            kind === "fail"
              ? `FAIL ${r.failures ?? 0}`
              : kind === "warn"
                ? `WARN ${r.failures ?? 0}`
                : kind.toUpperCase(),
          time: fmtSecs(r.executionMs),
          rows: r.failures ?? 0,
          file: "models/schema.yml",
        };
      });
      return c.json(
        RunTestsTab.parse({
          rows,
          counts: {
            failed: rows.filter((r) => r.kind === "fail").length,
            warned: rows.filter((r) => r.kind === "warn").length,
            passed: rows.filter((r) => r.kind === "pass").length,
            skipped: rows.filter((r) => r.kind === "skip").length,
          },
        }),
      );
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/runs/:runId/sources", {
      tags: ["runs"],
      summary: "Get a run's Sources tab",
      guard: [requireUser, requireWorkspace, requireProject],
      response: RunSourcesTab,
    }),
    async (c) => {
      const results = await runResultsOf(c.get("project").id, c.req.param("runId") as string, [
        "source",
      ]);
      return c.json(
        RunSourcesTab.parse({
          rows: results.map((r) => ({
            name: r.name,
            loader: "dbt source freshness",
            state: r.status === "error" ? "error" : r.status === "warn" ? "stale" : "fresh",
            // This read `rows` as minutes, which the runner never sets for a source, so
            // every row said "—". dbt's own age is `freshness_minutes`; when a run predates that
            // column (or dbt reported no age) the row still says when the source was last loaded,
            // and failing that when the freshness check itself ran.
            lastLoaded: sourceAge(r),
            threshold: r.message,
          })),
        }),
      );
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/runs/:runId/artifacts", {
      tags: ["runs"],
      summary: "List a run's downloadable artifacts",
      guard: [requireUser, requireWorkspace, requireProject],
      response: RunArtifactsTab,
    }),
    async (c) => {
      const p = c.get("project");
      const runId = c.req.param("runId") as string;
      const [run] = await getDb()
        .select({ id: schema.runs.id })
        .from(schema.runs)
        .where(and(eq(schema.runs.projectId, p.id), eq(schema.runs.number, runNumberFromId(runId))))
        .limit(1);
      if (!run) throw notFound("Run not found");
      const rows = await getDb()
        .select()
        .from(schema.artifacts)
        .where(eq(schema.artifacts.runId, run.id))
        .orderBy(asc(schema.artifacts.name));
      const describe: Record<string, string> = {
        "manifest.json": "Project graph and node metadata",
        "run_results.json": "Per-node timing and status",
        "sources.json": "Source freshness results",
        "catalog.json": "Column-level catalog (docs)",
        "semantic_manifest.json": "Metrics and semantic models, as dbt compiles them",
        "logs.txt": "Full run log, all steps",
      };
      return c.json(
        RunArtifactsTab.parse({
          rows: rows.map((a) => ({
            name: a.name,
            description: describe[a.name] ?? a.contentType,
            size: fmtSize(a.size),
            available: true,
            url: `/api/workspaces/${c.req.param("workspace")}/projects/${p.slug}/runs/${runId}/artifacts/${a.name}`,
          })),
        }),
      );
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/runs/:runId/artifacts/:name", {
      tags: ["runs"],
      summary: "Download one run artifact",
      guard: [requireUser, requireWorkspace, requireProject],
      // No `response`: the handler streams the artifact file itself, not a JSON contract body.
      responseDescription: "The artifact file",
    }),
    async (c) => {
      const p = c.get("project");
      const [run] = await getDb()
        .select({ id: schema.runs.id })
        .from(schema.runs)
        .where(
          and(
            eq(schema.runs.projectId, p.id),
            eq(schema.runs.number, runNumberFromId(c.req.param("runId") as string)),
          ),
        )
        .limit(1);
      if (!run) throw notFound("Run not found");
      return streamArtifact(c, run.id, c.req.param("name") as string);
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/runs/:runId/logs", {
      tags: ["runs"],
      summary: "Get a run step's log lines (poll target)",
      guard: [requireUser, requireWorkspace, requireProject],
      response: StepLogs,
    }),
    async (c) => {
      const p = c.get("project");
      const step = Number(c.req.query("step") ?? "1");
      // `since` is the highest line number the client already holds: each line transfers once.
      const since = Number(c.req.query("since") ?? "0");
      const db = getDb();
      const [run] = await db
        .select({ id: schema.runs.id })
        .from(schema.runs)
        .where(
          and(
            eq(schema.runs.projectId, p.id),
            eq(schema.runs.number, runNumberFromId(c.req.param("runId") as string)),
          ),
        )
        .limit(1);
      if (!run) throw notFound("Run not found");
      const [stepRow] = await db
        .select({ state: schema.runSteps.state })
        .from(schema.runSteps)
        .where(and(eq(schema.runSteps.runId, run.id), eq(schema.runSteps.index, step)))
        .limit(1);
      // The same reader the SSE stream uses, so a fallback poll and a stream agree line for line.
      const { entries, nextSince } = await readStepLogs(db, run.id, step, since);
      return c.json(
        StepLogs.parse({
          runId: c.req.param("runId"),
          step,
          from: since,
          nextSince,
          entries,
          streaming: stepRow?.state === "run",
        }),
      );
    },
  )

  /**
   * The live tail. Same guards as the logs route above — a project viewer may read —
   * and the same payload, pushed instead of polled. `Last-Event-ID` (or `after`) resumes.
   */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/runs/:runId/logs/stream", {
      tags: ["runs"],
      summary: "Stream a run step's log lines as they arrive",
      guard: [requireUser, requireWorkspace, requireProject],
      // No response schema: this is a server-sent-events stream (text/event-stream), not a
      // single JSON body the response contract shape can describe.
      responseDescription: "A text/event-stream of StepLogs-shaped log entries",
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace } = c.get("tenant");
      const step = Number(c.req.query("step") ?? "1");
      const resume = Number(c.req.header("Last-Event-ID") ?? c.req.query("after") ?? "0");
      const [run] = await getDb()
        .select({ id: schema.runs.id })
        .from(schema.runs)
        .where(
          and(
            eq(schema.runs.projectId, p.id),
            eq(schema.runs.number, runNumberFromId(c.req.param("runId") as string)),
          ),
        )
        .limit(1);
      if (!run) throw notFound("Run not found");
      return streamRunLogs(c, {
        workspaceId: workspace.id,
        runId: run.id,
        publicRunId: c.req.param("runId") as string,
        step: Number.isFinite(step) && step > 0 ? step : 1,
        after: Number.isFinite(resume) && resume > 0 ? resume : 0,
      });
    },
  )

  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/projects/:project/runs/:runId/actions", {
      tags: ["runs"],
      summary: "Re-run, re-run from failure, re-run failed tests, or cancel a run",
      guard: [requireUser, requireWorkspace, requireProject, requireProjectRole("developer")],
      body: RunAction,
      response: RunActionResult,
    }),
    async (c) => {
      const p = c.get("project");
      const { user } = c.get("tenant");
      const body = RunAction.parse(await c.req.json());
      const db = getDb();
      const [run] = await db
        .select()
        .from(schema.runs)
        .where(
          and(
            eq(schema.runs.projectId, p.id),
            eq(schema.runs.number, runNumberFromId(c.req.param("runId") as string)),
          ),
        )
        .limit(1);
      if (!run) throw notFound("Run not found");
      const steps = await db
        .select()
        .from(schema.runSteps)
        .where(eq(schema.runSteps.runId, run.id))
        .orderBy(asc(schema.runSteps.index));
      /**
       * A re-run is a *new queued run*, not a restart of this row. The old code flipped
       * `status` back to `running` and stopped there, so nothing was ever requeued or launched:
       * with a real runner the run was failed by the next lost-run sweep or sat `running` forever,
       * and `usage_records` (unique on `run_id`) billed the re-run nothing. The original row is
       * left exactly as it finished; `rerun_of_run_id` on the new row is the link between them.
       */
      const rerun = async (commands: string[]) => {
        const [job] = run.jobId
          ? await db.select().from(schema.jobs).where(eq(schema.jobs.id, run.jobId)).limit(1)
          : [];
        if (!job) throw notFound("The job this run belongs to no longer exists");
        const created = await createRun({
          workspaceId: run.workspaceId,
          project: p,
          job,
          // The same environment and the same commit the original built: for `ci` and `merge`
          // runs `git_sha` is what the runner checks out, so the kind is carried over with it.
          environmentId: run.environmentId,
          commands,
          overridden: JSON.stringify(commands) !== JSON.stringify(job.commands),
          user,
          trigger: `Re-run of #${run.number} · ${initialsOf(user.name)}`,
          kind: run.kind === "ci" || run.kind === "merge" ? run.kind : "manual",
          gitSha: run.gitSha ?? undefined,
          gitMessage: run.gitMessage ?? undefined,
          prNumber: run.prNumber ?? undefined,
          rerunOfRunId: run.id,
          retries: run.retries + 1,
        });
        return publicRunId(created.number);
      };
      /** The job commands still to do from `from` onward; all of them when nothing matches. */
      const commandsFrom = (from: number) => {
        const rest = steps
          .filter((s) => s.index >= from && s.command !== null && run.commands.includes(s.command))
          .map((s) => s.command as string);
        return rest.length ? rest : run.commands;
      };
      let runId: string | null = null;
      switch (body.action) {
        case "rerun_all":
          runId = await rerun(run.commands);
          break;
        case "rerun_from_failure":
          // Clone, deps and seed are part of every run's plan, so a failure in them re-runs
          // everything; a failure in a job command re-runs that command and the ones after it.
          runId = await rerun(
            commandsFrom(steps.find((s) => s.state === "fail" || s.state === "cancel")?.index ?? 1),
          );
          break;
        case "rerun_failed_tests": {
          const tests = steps
            .filter((s) => s.command?.startsWith("dbt test"))
            .map((s) => s.command as string);
          runId = await rerun(tests.length ? tests : run.commands);
          break;
        }
        case "cancel":
          // Only work that has not finished can be cancelled; a finished run keeps its outcome.
          if (run.status !== "queued" && run.status !== "running")
            throw conflict(`Run #${run.number} has already finished`);
          if (run.status === "running" && run.claimedAt) {
            // A runner owns this run: ask it to stop; it marks the step and calls finish.
            await db
              .update(schema.runs)
              .set({
                cancelRequested: true,
                result: "Cancelling…",
                progressLabel: "Cancelling…",
                updatedAt: new Date(),
              })
              .where(eq(schema.runs.id, run.id));
            break;
          }
          for (const s of steps) {
            if (s.state === "run")
              await db
                .update(schema.runSteps)
                .set({ state: "cancel", sub: "Cancelled" })
                .where(eq(schema.runSteps.id, s.id));
            else if (s.state === "pending")
              await db
                .update(schema.runSteps)
                .set({ state: "skip", sub: "Skipped · run cancelled" })
                .where(eq(schema.runSteps.id, s.id));
          }
          {
            const durationMs = run.startedAt ? Date.now() - run.startedAt.getTime() : null;
            // The status condition makes this a no-op if the run finished in the meantime.
            const [cancelled] = await db
              .update(schema.runs)
              .set({
                status: "cancelled",
                result: "cancelled during dbt run",
                progressPct: null,
                progressLabel: null,
                finishedAt: new Date(),
                durationMs,
                updatedAt: new Date(),
              })
              .where(
                and(eq(schema.runs.id, run.id), inArray(schema.runs.status, ["queued", "running"])),
              )
              .returning({ id: schema.runs.id });
            if (!cancelled) throw conflict(`Run #${run.number} has already finished`);
            // This used to close the run and nothing else, so a pull request's check run
            // stayed "in progress" for good and no alert ever saw the cancellation.
            await finalizeRun(run, {
              status: "cancelled",
              summary: "cancelled during dbt run",
              durationMs,
            });
          }
          break;
      }
      return c.json(RunActionResult.parse({ ok: true, runId }));
    },
  );

const fmtSecs = (ms: number) =>
  ms >= 60_000
    ? `${Math.floor(ms / 60_000)}m ${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}s`
    : `${(ms / 1000).toFixed(1)}s`;

/**
 * What the Sources tab says under "Last loaded" for one source freshness result, best evidence
 * first: dbt's own age in minutes, then the timestamp it read off the table, then — when the
 * check reported neither, which is what an errored source looks like — the status and when the
 * check ran, because "—" tells a reader nothing about whether the check even happened.
 */
function sourceAge(r: typeof schema.runResults.$inferSelect): string {
  if (r.freshnessMinutes !== null)
    return r.freshnessMinutes < 60
      ? `${r.freshnessMinutes}m ago`
      : `${Math.floor(r.freshnessMinutes / 60)}h ${r.freshnessMinutes % 60}m ago`;
  if (r.maxLoadedAt) return ago(r.maxLoadedAt);
  return `${r.status || "unknown"} · checked ${ago(r.createdAt)}`;
}

const fmtSize = (n: number) =>
  n > 1_000_000
    ? `${(n / 1_000_000).toFixed(1)} MB`
    : n > 1000
      ? `${Math.round(n / 1000)} KB`
      : `${n} B`;

/** Rows of one type recorded by the runner for a run; empty when the run recorded nothing. */
async function runResultsOf(projectId: string, runId: string, types: string[]) {
  const db = getDb();
  const [run] = await db
    .select({ id: schema.runs.id })
    .from(schema.runs)
    .where(
      and(eq(schema.runs.projectId, projectId), eq(schema.runs.number, runNumberFromId(runId))),
    )
    .limit(1);
  if (!run) throw notFound("Run not found");
  return db
    .select()
    .from(schema.runResults)
    .where(and(eq(schema.runResults.runId, run.id), inArray(schema.runResults.type, types)))
    .orderBy(asc(schema.runResults.step), asc(schema.runResults.createdAt));
}

export type { Run };
