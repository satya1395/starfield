import {
  asDbtLine,
  type DbtLine,
  JobAction,
  JobDetail,
  JobInput,
  type JobRecentRun,
  type JobStats,
  JobsPage,
  RunRow,
  type RunStatus,
  RunTriggerRequest,
} from "@starfield/contracts";
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { getDb, schema } from "../db";
import {
  type AppContext,
  requireProject,
  requireProjectRole,
  requireUser,
  requireWorkspace,
} from "../lib/context";
import { badRequest, notFound } from "../lib/http";
import { defineRoute, newRouter } from "../lib/openapi";
import { ago, duration } from "../lib/time";
import { cronOf, dueAt, isValidCron, nextRunLabel } from "../scheduler/cron";
import { publicRunId, toJobDetail, toJobSummary } from "./mappers";
import { createRun } from "./runs";

type Vars = AppContext["var"];

const orderedAt = sql`coalesce(${schema.runs.startedAt}, ${schema.runs.createdAt})`;

/**
 * Jobs of a project with their environment, connection, last finished run and running flag —
 * three queries whatever the number of jobs (`DISTINCT ON (job_id)` for the last run).
 */
async function loadJobs(projectId: string, workspaceId: string, jobSlug?: string) {
  const db = getDb();
  const where = jobSlug
    ? and(eq(schema.jobs.projectId, projectId), eq(schema.jobs.slug, jobSlug))
    : eq(schema.jobs.projectId, projectId);
  const [rows, lastRuns, active, historyRows, statsRows] = await Promise.all([
    db
      .select({
        job: schema.jobs,
        env: schema.environments,
        conn: { name: schema.connections.name, type: schema.connections.type },
      })
      .from(schema.jobs)
      .leftJoin(schema.environments, eq(schema.environments.id, schema.jobs.environmentId))
      .leftJoin(
        schema.connections,
        and(
          eq(schema.connections.id, schema.environments.connectionId),
          eq(schema.connections.workspaceId, workspaceId),
        ),
      )
      .where(where)
      .orderBy(schema.jobs.createdAt),
    db
      .selectDistinctOn([schema.runs.jobId], {
        jobId: schema.runs.jobId,
        number: schema.runs.number,
        status: schema.runs.status,
        result: schema.runs.result,
        durationMs: schema.runs.durationMs,
        startedAt: schema.runs.startedAt,
        createdAt: schema.runs.createdAt,
        overridden: schema.runs.overridden,
      })
      .from(schema.runs)
      .where(
        and(
          eq(schema.runs.projectId, projectId),
          isNotNull(schema.runs.jobId),
          sql`${schema.runs.status} not in ('running','queued')`,
        ),
      )
      .orderBy(schema.runs.jobId, desc(orderedAt)),
    db
      .selectDistinct({ jobId: schema.runs.jobId })
      .from(schema.runs)
      .where(
        and(
          eq(schema.runs.projectId, projectId),
          inArray(schema.runs.status, ["running", "queued"]),
        ),
      ),
    // The last 30 finished runs of every job at once: the row sparkline, the drawer's stat
    // cards and its recent list all read from this one window.
    db.execute<HistoryRow>(sql`
      select job_id as "jobId", number, status, duration_ms as "durationMs", overridden,
             coalesce(started_at, created_at) as "at"
        from (select *, row_number() over (partition by job_id order by coalesce(started_at, created_at) desc) as rn
                from runs
               where project_id = ${projectId} and job_id is not null
                 and status not in ('running','queued')) t
       where rn <= 30
       order by job_id, rn`),
    // 30-day statistics over every finished run in the window, not just the 30 the sparkline
    // shows: an hourly job runs hundreds of times a month.
    db.execute<StatsRow>(sql`
      select job_id as "jobId", count(*)::int as runs,
             count(*) filter (where status = 'failed')::int as failed,
             percentile_disc(0.5) within group (order by duration_ms)
               filter (where duration_ms > 0) as "medianMs"
        from runs
       where project_id = ${projectId} and job_id is not null
         and status not in ('running','queued')
         and coalesce(started_at, created_at) >= now() - interval '30 days'
       group by job_id`),
  ]);
  const statsByJob = new Map(statsRows.rows.map((r) => [r.jobId, r]));
  const lastByJob = new Map(lastRuns.map((r) => [r.jobId, r]));
  const runningJobs = new Set(active.map((r) => r.jobId));
  const historyByJob = new Map<string, HistoryRow[]>();
  for (const h of historyRows.rows) {
    const list = historyByJob.get(h.jobId) ?? [];
    list.push(h);
    historyByJob.set(h.jobId, list);
  }
  return rows.map((r) => ({
    ...r,
    last: lastByJob.get(r.job.id) ?? null,
    running: runningJobs.has(r.job.id),
    ...jobHistory(historyByJob.get(r.job.id) ?? [], statsByJob.get(r.job.id)),
  }));
}

interface StatsRow extends Record<string, unknown> {
  jobId: string;
  runs: number;
  failed: number;
  medianMs: number | string | null;
}

interface HistoryRow extends Record<string, unknown> {
  jobId: string;
  number: number;
  status: RunStatus;
  durationMs: number | null;
  overridden: boolean;
  at: Date | string;
}

const HISTORY_CHAR: Partial<Record<RunStatus, string>> = {
  succeeded: "g",
  warning: "w",
  failed: "f",
};

/**
 * Sparkline and recent list from a job's newest-first run window (the last 30 runs), and the
 * 30-day statistics from their own aggregate over every run in those 30 days.
 */
function jobHistory(
  newestFirst: HistoryRow[],
  stats: StatsRow | undefined,
): {
  history: string;
  stats: JobStats;
  recent: JobRecentRun[];
  avgMs: number | null;
} {
  const runs = stats?.runs ?? 0;
  const failed = stats?.failed ?? 0;
  // Median, not mean: one run that sat for hours after the runner lost contact would otherwise
  // make a 30-second job look like a two-hour one.
  const avgMs = stats?.medianMs != null ? Number(stats.medianMs) : null;
  return {
    history: [...newestFirst]
      .reverse()
      .map((h) => HISTORY_CHAR[h.status] ?? ".")
      .join(""),
    stats: {
      runs30d: runs,
      failed30d: failed,
      successRate30d: runs ? Math.round(((runs - failed) / runs) * 1000) / 10 : null,
      avgDuration: duration(avgMs),
    },
    recent: newestFirst.slice(0, 5).map((h) => ({
      id: publicRunId(h.number),
      number: h.number,
      status: h.status,
      duration: duration(h.durationMs) ?? "—",
      when: ago(new Date(h.at)),
      overridden: h.overridden,
    })),
    avgMs,
  };
}

/** Fires of a cron expression in the next seven days, capped so a `* * * * *` cannot spin. */
function firesPerWeek(expr: string): number {
  const end = Date.now() + 7 * 86_400_000;
  let at: Date | null = new Date();
  let n = 0;
  while (n < 2016) {
    at = dueAt(expr, at);
    if (!at || at.getTime() > end) break;
    n++;
  }
  return n;
}

async function channelNamesOf(workspaceId: string) {
  const channels = await getDb()
    .select({ slug: schema.channels.slug, name: schema.channels.name })
    .from(schema.channels)
    .where(eq(schema.channels.workspaceId, workspaceId));
  return new Map(channels.map((c) => [c.slug, c.name]));
}

async function jobDetail(
  projectId: string,
  workspaceId: string,
  slug: string,
  projectLine: DbtLine,
) {
  const [row] = await loadJobs(projectId, workspaceId, slug);
  if (!row) throw notFound("Job not found");
  const names = await channelNamesOf(workspaceId);
  return toJobDetail(
    row.job,
    row.env ?? undefined,
    row.conn ?? undefined,
    row.last,
    row.running,
    names,
    projectLine,
    { history: row.history, stats: row.stats, recent: row.recent },
  );
}

const slugify = (s: string) =>
  `job_${s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")}`;

/**
 * A job may build with a dbt line other than the project's pin — an upgrade probe
 * (docs/RELEASES.md rule 4). Two things make that safe, and both are refused here rather than
 * left to the UI: the probe's artifacts must not become the project's lineage, and a
 * pull-request job cannot be probed because there is one check name per project.
 * A "probe" on the project's own line is no override at all, so it is stored as null.
 */
function probeLineOf(
  input: Pick<JobInput, "dbtVersion" | "trigger">,
  projectLine: DbtLine,
  env: typeof schema.environments.$inferSelect,
): DbtLine | null {
  if (!input.dbtVersion || input.dbtVersion === projectLine) return null;
  if (env.contributesToLineage)
    throw badRequest(
      "A job on another dbt line must build into an environment that does not contribute to " +
        `lineage, or a build from that version would overwrite the project's models. Turn off ` +
        `'Contributes to lineage' on ${env.name} or pick another environment.`,
    );
  if (input.trigger === "pr")
    throw badRequest(
      "Pull-request jobs post one check per project; building a pull request on a second dbt " +
        "line needs its own check name and is not available yet.",
    );
  return input.dbtVersion;
}

/**
 * Where a trigger may build. A pull-request job builds into the CI environment and
 * nowhere else: its schema is one per pull request on production's connection, and nothing it
 * builds feeds lineage. Every other trigger, a merge included, builds into an environment of
 * the workspace's own.
 */
function assertTriggerEnvironment(
  trigger: JobInput["trigger"],
  env: typeof schema.environments.$inferSelect,
) {
  if (trigger === "pr" && env.kind !== "ci")
    throw badRequest(
      "Pull-request jobs build into the CI environment, one schema per pull request; pick CI.",
    );
  if (trigger !== "pr" && env.kind === "ci")
    throw badRequest(
      `The CI environment is for pull-request jobs; ${env.name} builds one schema per pull request.`,
    );
}

/** What the Jobs table shows for a job that waits on GitHub rather than the clock. */
const GITHUB_NEXT: Partial<Record<JobInput["trigger"], string>> = {
  pr: "On next PR",
  merge: "On next merge",
};

/** Label shown in the Jobs table for the next fire time of a cron expression. */
function nextLabel(expr: string | null): string {
  const next = expr ? dueAt(expr, new Date()) : null;
  return next ? nextRunLabel(next) : "";
}

export const jobRoutes = newRouter<Vars>()
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/jobs", {
      tags: ["jobs"],
      summary: "List a project's jobs with schedule, last run and health",
      guard: [requireUser, requireWorkspace, requireProject],
      response: JobsPage,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace } = c.get("tenant");
      const env = c.req.query("env") ?? "prod";
      const rows = await loadJobs(p.id, workspace.id);
      const scoped = rows.filter(
        (r) => r.env?.slug === env || (env === "prod" && r.env?.kind === "ci"),
      );
      const runs30d = scoped.reduce((n, r) => n + r.stats.runs30d, 0);
      const failed30d = scoped.reduce((n, r) => n + r.stats.failed30d, 0);
      const nextJob = scoped
        .filter((r) => r.job.enabled && r.job.nextRunAt && !r.running)
        .sort((a, b) => (a.job.nextRunAt?.getTime() ?? 0) - (b.job.nextRunAt?.getTime() ?? 0))[0];
      const weekMs = scoped
        .filter((r) => r.job.enabled && r.job.cron && r.avgMs)
        .reduce((n, r) => n + firesPerWeek(r.job.cron as string) * (r.avgMs as number), 0);
      return c.json(
        JobsPage.parse({
          jobs: scoped.map((r) =>
            toJobSummary(
              r.job,
              r.env ?? undefined,
              r.conn ?? undefined,
              r.last,
              r.running,
              asDbtLine(p.dbtVersion),
              r.history,
            ),
          ),
          schedulerPaused: p.schedulerPaused,
          stats: {
            nextRun: nextJob ? { job: nextJob.job.name, at: nextJob.job.nextRunLabel } : null,
            runs30d,
            failed30d,
            successRate30d: runs30d
              ? Math.round(((runs30d - failed30d) / runs30d) * 1000) / 10
              : null,
            scheduledPerWeek: weekMs ? duration(weekMs) : null,
          },
        }),
      );
    },
  )

  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/projects/:project/jobs", {
      tags: ["jobs"],
      summary: "Create a job",
      guard: [requireUser, requireWorkspace, requireProject, requireProjectRole("developer")],
      body: JobInput,
      response: JobDetail,
      status: 201,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace } = c.get("tenant");
      const input = JobInput.parse(await c.req.json());
      const expr = cronOf(input.trigger, input.cron);
      if (expr && !isValidCron(expr)) throw badRequest(`Invalid cron expression: ${expr}`);
      const db = getDb();
      const [env] = await db
        .select()
        .from(schema.environments)
        .where(
          and(
            eq(schema.environments.projectId, p.id),
            eq(schema.environments.slug, input.environmentSlug),
          ),
        )
        .limit(1);
      if (!env) throw badRequest("Unknown environment");
      assertTriggerEnvironment(input.trigger, env);
      const dbtVersion = probeLineOf(input, asDbtLine(p.dbtVersion), env);
      const [job] = await db
        .insert(schema.jobs)
        .values({
          dbtVersion,
          workspaceId: workspace.id,
          projectId: p.id,
          environmentId: env.id,
          slug: slugify(input.name),
          name: input.name,
          description: input.description,
          commands: input.commands,
          trigger: input.trigger,
          cron: GITHUB_NEXT[input.trigger] ? null : input.cron,
          threads: input.threads,
          timeout: input.timeout,
          generateDocs: input.generateDocs,
          defer: input.defer,
          notifyChannelIds: input.notifyChannelIds,
          nextRunAt: expr ? dueAt(expr, new Date()) : null,
          nextRunLabel: GITHUB_NEXT[input.trigger] ?? nextLabel(expr),
        })
        .returning();
      if (!job) throw badRequest("Could not create job");
      return c.json(
        JobDetail.parse(await jobDetail(p.id, workspace.id, job.slug, asDbtLine(p.dbtVersion))),
        201,
      );
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/jobs/:jobId", {
      tags: ["jobs"],
      summary: "Get a job's detail",
      guard: [requireUser, requireWorkspace, requireProject],
      response: JobDetail,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace } = c.get("tenant");
      return c.json(
        JobDetail.parse(
          await jobDetail(
            p.id,
            workspace.id,
            c.req.param("jobId") as string,
            asDbtLine(p.dbtVersion),
          ),
        ),
      );
    },
  )

  .openapi(
    defineRoute("put", "/api/workspaces/:workspace/projects/:project/jobs/:jobId", {
      tags: ["jobs"],
      summary: "Update a job",
      guard: [requireUser, requireWorkspace, requireProject, requireProjectRole("developer")],
      body: JobInput,
      response: JobDetail,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace } = c.get("tenant");
      const input = JobInput.parse(await c.req.json());
      const expr = cronOf(input.trigger, input.cron);
      if (expr && !isValidCron(expr)) throw badRequest(`Invalid cron expression: ${expr}`);
      const db = getDb();
      const [env] = await db
        .select()
        .from(schema.environments)
        .where(
          and(
            eq(schema.environments.projectId, p.id),
            eq(schema.environments.slug, input.environmentSlug),
          ),
        )
        .limit(1);
      if (!env) throw badRequest("Unknown environment");
      assertTriggerEnvironment(input.trigger, env);
      const dbtVersion = probeLineOf(input, asDbtLine(p.dbtVersion), env);
      const [job] = await db
        .update(schema.jobs)
        .set({
          dbtVersion,
          environmentId: env.id,
          name: input.name,
          description: input.description,
          commands: input.commands,
          trigger: input.trigger,
          cron: GITHUB_NEXT[input.trigger] ? null : input.cron,
          threads: input.threads,
          timeout: input.timeout,
          generateDocs: input.generateDocs,
          defer: input.defer,
          notifyChannelIds: input.notifyChannelIds,
          // A changed schedule takes effect at once; the scheduler reads next_run_at.
          nextRunAt: expr ? dueAt(expr, new Date()) : null,
          nextRunLabel: GITHUB_NEXT[input.trigger] ?? nextLabel(expr),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.jobs.projectId, p.id),
            eq(schema.jobs.slug, c.req.param("jobId") as string),
          ),
        )
        .returning();
      if (!job) throw notFound("Job not found");
      return c.json(
        JobDetail.parse(await jobDetail(p.id, workspace.id, job.slug, asDbtLine(p.dbtVersion))),
      );
    },
  )

  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/projects/:project/jobs/:jobId/actions", {
      tags: ["jobs"],
      summary: "Pause, resume, delete or run a job",
      guard: [requireUser, requireWorkspace, requireProject, requireProjectRole("developer")],
      body: JobAction,
      // Not wired as `response`: the handler builds `{ ok, run }` by hand rather than a single
      // contract's `.parse(...)` — `run` is `RunRow.parse(...)` only for the "run" action and
      // null otherwise, so no one contract describes the whole body.
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace, user } = c.get("tenant");
      const body = JobAction.parse(await c.req.json());
      const db = getDb();
      const [job] = await db
        .select()
        .from(schema.jobs)
        .where(
          and(
            eq(schema.jobs.projectId, p.id),
            eq(schema.jobs.slug, c.req.param("jobId") as string),
          ),
        )
        .limit(1);
      if (!job) throw notFound("Job not found");
      if (body.action === "pause" || body.action === "resume")
        await db
          .update(schema.jobs)
          .set({ enabled: body.action === "resume", updatedAt: new Date() })
          .where(eq(schema.jobs.id, job.id));
      if (body.action === "delete") await db.delete(schema.jobs).where(eq(schema.jobs.id, job.id));
      if (body.action === "run") {
        const commands = body.commands?.length ? body.commands : job.commands;
        const differs = commands.join("\n") !== job.commands.join("\n");
        if (body.saveCommands && body.commands?.length)
          await db
            .update(schema.jobs)
            .set({ commands: body.commands, updatedAt: new Date() })
            .where(eq(schema.jobs.id, job.id));
        const run = await createRun({
          workspaceId: workspace.id,
          project: p,
          job,
          environmentId: job.environmentId,
          commands,
          overridden: differs,
          user,
        });
        return c.json({
          ok: true,
          run: RunRow.parse({
            id: publicRunId(run.number),
            number: run.number,
            job: run.jobName,
            trigger: run.trigger,
            status: run.status,
            result: run.result,
            duration: duration(run.durationMs),
            when: "just now",
            overridden: run.overridden,
            kind: run.kind,
          }),
        });
      }
      return c.json({ ok: true, run: null });
    },
  )

  /** Home + Runs "Run now": trigger by job id in an environment. */
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/projects/:project/runs", {
      tags: ["jobs", "runs"],
      summary: 'Trigger a run of a job (Home + Runs "Run now")',
      guard: [requireUser, requireWorkspace, requireProject, requireProjectRole("developer")],
      body: RunTriggerRequest,
      response: RunRow,
      status: 201,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace, user } = c.get("tenant");
      const body = RunTriggerRequest.parse(await c.req.json());
      const db = getDb();
      const [job] = await db
        .select()
        .from(schema.jobs)
        .where(and(eq(schema.jobs.projectId, p.id), eq(schema.jobs.slug, body.jobId)))
        .limit(1);
      if (!job) throw notFound("Job not found");
      const [env] = await db
        .select()
        .from(schema.environments)
        .where(
          and(
            eq(schema.environments.projectId, p.id),
            eq(schema.environments.slug, body.environmentSlug),
          ),
        )
        .limit(1);
      // Running a job somewhere other than its own environment goes through the same checks as
      // saving it there: a probe on another dbt line never builds where lineage is recorded, and
      // a pull-request job stays in CI. An unknown environment is an error, not a fallback.
      if (body.environmentSlug && !env) throw notFound("Environment not found");
      if (env && env.id !== job.environmentId) {
        assertTriggerEnvironment(job.trigger as JobInput["trigger"], env);
        probeLineOf(
          {
            dbtVersion: job.dbtVersion as JobInput["dbtVersion"],
            trigger: job.trigger as JobInput["trigger"],
          },
          asDbtLine(p.dbtVersion),
          env,
        );
      }
      const commands = body.commands?.length ? body.commands : job.commands;
      const run = await createRun({
        workspaceId: workspace.id,
        project: p,
        job,
        environmentId: env?.id ?? job.environmentId,
        commands,
        overridden: Boolean(body.commands?.length),
        user,
      });
      return c.json(
        RunRow.parse({
          id: publicRunId(run.number),
          number: run.number,
          job: run.jobName,
          trigger: run.trigger,
          status: run.status,
          result: run.result,
          duration: duration(run.durationMs),
          when: "just now",
          overridden: run.overridden,
          kind: run.kind,
        }),
        201,
      );
    },
  );
