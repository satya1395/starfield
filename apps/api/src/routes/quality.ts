import {
  AlertRule,
  AlertRuleInput,
  AlertsAction,
  AlertsPage,
  asDbtLine,
  ChannelTestResult,
  CompiledSql,
  type DbtLine,
  FailingRows,
  IssueDetail,
  type IssueSummary,
  IssuesAction,
  IssuesPage,
  type QualityActionResult,
  SourceChecks,
  type SourceSummary,
  SourcesAction,
  SourcesPage,
  TestDetail,
  type TestSummary,
  TestsAction,
  TestsPage,
} from "@starfield/contracts";
import { and, count, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { deliver } from "../alerts/deliver";
import { getDb, schema } from "../db";
import { env } from "../env";
import {
  type AppContext,
  type Project,
  requireProject,
  requireProjectRole,
  requireUser,
  requireWorkspace,
} from "../lib/context";
import { freshnessOf } from "../lib/freshness";
import { badRequest, notFound } from "../lib/http";
import { defineRoute, newRouter } from "../lib/openapi";
import { ago } from "../lib/time";
import { publicRunId } from "./mappers";
import { createRun } from "./runs";

type Vars = AppContext["var"];
type User = NonNullable<AppContext["var"]["tenant"]>["user"];
const guard = [requireUser, requireWorkspace, requireProject] as const;

const MUTE_MS = 7 * 86_400_000;
const SNOOZE_MS = 86_400_000;

/**
 * Tests, sources and issues are project-level state written by whichever run last touched them;
 * there is no per-environment copy. Rather than rewriting production rows to look like a healthy
 * staging (the old `env !== "prod"` branch), non-production environments report nothing and the
 * screens show an empty state.
 */
export async function isProductionEnv(projectId: string, envSlug: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ kind: schema.environments.kind })
    .from(schema.environments)
    .where(and(eq(schema.environments.projectId, projectId), eq(schema.environments.slug, envSlug)))
    .limit(1);
  return row ? row.kind === "production" : envSlug === "prod";
}

/** dbt options that narrow a command to part of the project (`-s`, `--select`, `--exclude`…). */
const SELECTS_NODES = "\\s(-[sm]|--(select|model|exclude|resource-type))";

/**
 * Latest finished run whose results are the state these screens show: only environments that
 * contribute to lineage update tests and sources, so a CI build or an upgrade probe is not "the
 * last check". `everyNode` also asks that the step ran the whole project, not a selection.
 */
async function lastRunWithResults(
  projectId: string,
  type: "test" | "source",
  opts: { everyNode?: boolean } = {},
) {
  const [row] = await getDb()
    .select({
      id: schema.runs.id,
      number: schema.runs.number,
      startedAt: schema.runs.startedAt,
    })
    .from(schema.runs)
    .innerJoin(schema.environments, eq(schema.environments.id, schema.runs.environmentId))
    .where(
      and(
        eq(schema.runs.projectId, projectId),
        eq(schema.environments.contributesToLineage, true),
        inArray(schema.runs.status, ["succeeded", "warning", "failed"]),
        sql`exists (
          select 1 from ${schema.runResults} rr
            left join ${schema.runSteps} st on st.run_id = rr.run_id and st.index = rr.step
           where rr.run_id = ${schema.runs.id} and rr.type = ${type}
             ${opts.everyNode ? sql`and st.command !~ ${SELECTS_NODES}` : sql``})`,
      ),
    )
    .orderBy(desc(schema.runs.startedAt), desc(schema.runs.number))
    .limit(1);
  return row ?? null;
}

/**
 * The last five results of one test or source, one per run: a run that executes a node in two
 * steps counts once, with its last result. Only runs that update the state on these screens.
 */
async function recentResults(projectId: string, type: "test" | "source", name: string) {
  return await getDb()
    .selectDistinctOn([schema.runs.number], {
      number: schema.runs.number,
      status: schema.runResults.status,
      freshnessMinutes: schema.runResults.freshnessMinutes,
      finishedAt: schema.runs.finishedAt,
      startedAt: schema.runs.startedAt,
    })
    .from(schema.runResults)
    .innerJoin(schema.runs, eq(schema.runs.id, schema.runResults.runId))
    .innerJoin(schema.environments, eq(schema.environments.id, schema.runs.environmentId))
    .where(
      and(
        eq(schema.runs.projectId, projectId),
        eq(schema.environments.contributesToLineage, true),
        eq(schema.runResults.type, type),
        eq(schema.runResults.name, name),
      ),
    )
    .orderBy(
      desc(schema.runs.number),
      desc(schema.runResults.step),
      desc(schema.runResults.createdAt),
    )
    .limit(5);
}

type Job = typeof schema.jobs.$inferSelect;
type Environment = typeof schema.environments.$inferSelect;

/**
 * The job a one-off command borrows its threads, timeout and dbt version from. A job that builds
 * on another dbt version than the project's (an upgrade probe) may never build into an
 * environment that feeds lineage, so it is left out there. Of the rest, one that already builds
 * into the target environment comes first, then one that already runs a command like this.
 */
export function jobForCommand<T extends Pick<Job, "environmentId" | "dbtVersion" | "commands">>(
  jobs: T[],
  opts: {
    projectLine: DbtLine;
    environments: Pick<Environment, "id" | "contributesToLineage">[];
    /** The environment the caller asked for; null builds where the chosen job does. */
    targetId: string | null;
    match: string;
  },
): T | null {
  const isProbe = (j: T) => j.dbtVersion !== null && asDbtLine(j.dbtVersion) !== opts.projectLine;
  const feedsLineage = (id: string) =>
    opts.environments.find((e) => e.id === id)?.contributesToLineage ?? true;
  const score = (j: T) =>
    (isProbe(j) ? 0 : 4) +
    (j.environmentId === opts.targetId ? 2 : 0) +
    (j.commands.some((c) => c.includes(opts.match)) ? 1 : 0);
  // Sorting is stable, so jobs that score the same stay oldest first.
  return (
    jobs
      .filter((j) => !isProbe(j) || !feedsLineage(opts.targetId ?? j.environmentId))
      .sort((a, b) => score(b) - score(a))[0] ?? null
  );
}

/**
 * Queues a real run for a one-off dbt command from the Tests or Sources screen. Reuses the job
 * trigger path so the run shows up on Runs like any other, with the job `jobForCommand` picks. An
 * environment the caller names must exist: building somewhere else instead could write to
 * production.
 */
export async function queueCommand(opts: {
  workspaceId: string;
  project: Project;
  user: User | null;
  envSlug: string | undefined;
  command: string;
  match: string;
  label: string;
}): Promise<QualityActionResult["run"]> {
  const db = getDb();
  const jobs = await db
    .select()
    .from(schema.jobs)
    .where(eq(schema.jobs.projectId, opts.project.id))
    .orderBy(schema.jobs.createdAt);
  if (!jobs.length) throw badRequest("This project has no job to run from. Create a job first.");
  const environments = await db
    .select()
    .from(schema.environments)
    .where(eq(schema.environments.projectId, opts.project.id));
  const target = opts.envSlug ? environments.find((e) => e.slug === opts.envSlug) : null;
  if (target === undefined)
    throw badRequest(`This project has no environment called ${opts.envSlug}.`);
  const job = jobForCommand(jobs, {
    projectLine: asDbtLine(opts.project.dbtVersion),
    environments,
    targetId: target?.id ?? null,
    match: opts.match,
  });
  if (!job)
    throw badRequest(
      `Every job here builds on another dbt version than the project's. Create a job on dbt ${opts.project.dbtVersion} first.`,
    );
  const run = await createRun({
    workspaceId: opts.workspaceId,
    project: opts.project,
    job,
    environmentId: target?.id ?? job.environmentId,
    commands: [opts.command],
    overridden: true,
    user: opts.user,
    trigger: opts.label,
  });
  return { id: publicRunId(run.number), number: run.number };
}

async function findTest(projectId: string, name: string) {
  const [test] = await getDb()
    .select()
    .from(schema.tests)
    .where(and(eq(schema.tests.projectId, projectId), eq(schema.tests.name, name)))
    .limit(1);
  if (!test) throw notFound("Test not found");
  return test;
}

/** 14 digits, oldest day first: occurrences per day from the stored list (capped at 9). */
function trendOf(occurrences: { at: string }[]): string {
  const days = new Array<number>(14).fill(0);
  const now = Date.now();
  for (const o of occurrences) {
    const age = Math.floor((now - new Date(o.at).getTime()) / 86_400_000);
    if (age >= 0 && age < 14) days[13 - age] = Math.min(9, (days[13 - age] ?? 0) + 1);
  }
  return days.join("");
}

export const qualityRoutes = newRouter<Vars>()
  // --- Tests ---------------------------------------------------------------
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/tests", {
      tags: ["quality"],
      summary: "List a project's tests",
      guard,
      response: TestsPage,
    }),
    async (c) => {
      const p = c.get("project");
      const envSlug = c.req.query("env") ?? "prod";
      const db = getDb();
      if (!(await isProductionEnv(p.id, envSlug)))
        return c.json(
          TestsPage.parse({
            tests: [],
            total: 0,
            modelsTotal: 0,
            covered: 0,
            lastFullRun: null,
            uncovered: [],
            scoped: false,
          }),
        );
      const [rows, modelAgg, uncoveredRows, lastRun] = await Promise.all([
        db
          .select({
            name: schema.tests.name,
            model: schema.tests.model,
            type: schema.tests.type,
            status: schema.tests.status,
            severity: schema.tests.severity,
            rows: schema.tests.rows,
            history: schema.tests.history,
            muted: schema.tests.muted,
            lastRunAt: schema.tests.lastRunAt,
          })
          .from(schema.tests)
          .where(eq(schema.tests.projectId, p.id))
          .orderBy(schema.tests.createdAt),
        db
          .select({
            total: count(),
            covered: sql<number>`count(*) filter (where ${schema.models.hasTests})::int`,
          })
          .from(schema.models)
          .where(eq(schema.models.projectId, p.id))
          .then((r) => r[0] ?? { total: 0, covered: 0 }),
        db
          .select({
            model: schema.models.name,
            materialization: schema.models.materialization,
            folder: schema.models.folder,
            downstream: schema.models.downstream,
            suggested: schema.models.suggestedTests,
          })
          .from(schema.models)
          .where(and(eq(schema.models.projectId, p.id), eq(schema.models.hasTests, false))),
        lastRunWithResults(p.id, "test", { everyNode: true }),
      ]);
      const tests: TestSummary[] = rows.map((t) => ({
        name: t.name,
        model: t.model,
        type: t.type as TestSummary["type"],
        status: t.status,
        severity: t.severity,
        rows: t.rows,
        lastRun: ago(t.lastRunAt),
        history: t.history,
        muted: t.muted,
        flaky: (t.history.match(/f/g)?.length ?? 0) >= 2 && t.history.endsWith("g"),
      }));
      return c.json(
        TestsPage.parse({
          tests,
          total: tests.length,
          modelsTotal: modelAgg.total,
          covered: modelAgg.covered,
          lastFullRun: lastRun
            ? {
                id: publicRunId(lastRun.number),
                number: lastRun.number,
                when: ago(lastRun.startedAt),
              }
            : null,
          uncovered: uncoveredRows,
          scoped: true,
        }),
      );
    },
  )
  /** Loaded when a test row is expanded — never in the list payload. */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/tests/:test/recent", {
      tags: ["quality"],
      summary: "Get a test's recent results",
      guard,
      response: TestDetail,
    }),
    async (c) => {
      const p = c.get("project");
      const name = c.req.param("test") as string;
      const test = await findTest(p.id, name);
      const recent = await recentResults(p.id, "test", name);
      return c.json(
        TestDetail.parse({
          description: test.description,
          file: test.file,
          owner: test.owner,
          config: test.config,
          recent: recent.map((r) => ({
            run: `#${r.number}`,
            runId: publicRunId(r.number),
            result:
              r.status === "fail" || r.status === "error" || r.status === "runtime_error"
                ? "fail"
                : r.status === "warn"
                  ? "warn"
                  : "pass",
            when: ago(r.finishedAt ?? r.startedAt),
          })),
        }),
      );
    },
  )
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/projects/:project/tests/actions", {
      tags: ["quality"],
      summary: "Mute or rerun tests",
      guard: [...guard, requireProjectRole("developer")],
      body: TestsAction,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace, user } = c.get("tenant");
      const body = TestsAction.parse(await c.req.json());
      const db = getDb();
      let run: QualityActionResult["run"] = null;
      if ((body.action === "mute" || body.action === "unmute") && body.test)
        await db
          .update(schema.tests)
          .set({ muted: body.action === "mute", updatedAt: new Date() })
          .where(and(eq(schema.tests.projectId, p.id), eq(schema.tests.name, body.test)));
      if (body.action === "rerun" || body.action === "run_all") {
        const one = body.action === "rerun" && body.test;
        run = await queueCommand({
          workspaceId: workspace.id,
          project: p,
          user,
          envSlug: body.env,
          command: one ? `dbt test --select ${one}` : "dbt test",
          match: "dbt test",
          label: one ? `Manual · re-run ${one}` : "Manual · run all tests",
        });
      }
      return c.json({ ok: true, run });
    },
  )
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/tests/:test/rows", {
      tags: ["quality"],
      summary: "Get a test's failing rows, or why they are not available",
      guard,
      response: FailingRows,
    }),
    async (c) => {
      const test = await findTest(c.get("project").id, c.req.param("test") as string);
      // dbt reports how many rows failed, never which: only the warehouse has them.
      return c.json(
        FailingRows.parse({
          test: test.name,
          query: test.compiledSql,
          columns: [],
          rows: [],
          total: test.rows,
          unavailable: `dbt reports how many rows fail a test, not the rows themselves. ${
            test.compiledSql
              ? "Run this query in your warehouse to see them."
              : "The query that finds them appears here after the next run of this test."
          }`,
        }),
      );
    },
  )
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/tests/:test/sql", {
      tags: ["quality"],
      summary: "Get a test's compiled SQL",
      guard,
      response: CompiledSql,
    }),
    async (c) => {
      const test = await findTest(c.get("project").id, c.req.param("test") as string);
      return c.json(
        CompiledSql.parse({
          test: test.name,
          path: test.file,
          sql: test.compiledSql,
          unavailable: test.compiledSql
            ? null
            : "No run has reported this test's SQL yet. It appears here after the next run of this test.",
        }),
      );
    },
  )

  // --- Sources -------------------------------------------------------------
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/sources", {
      tags: ["quality"],
      summary: "List a project's sources",
      guard,
      response: SourcesPage,
    }),
    async (c) => {
      const p = c.get("project");
      const envSlug = c.req.query("env") ?? "prod";
      if (!(await isProductionEnv(p.id, envSlug)))
        return c.json(
          SourcesPage.parse({ sources: [], loaders: [], lastCheck: null, scoped: false }),
        );
      const [rows, lastCheck] = await Promise.all([
        getDb()
          .select({
            name: schema.sources.name,
            loader: schema.sources.loader,
            lagMinutes: schema.sources.lagMinutes,
            warnAfter: schema.sources.warnAfter,
            errorAfter: schema.sources.errorAfter,
            usedBy: schema.sources.usedBy,
            history: schema.sources.history,
            snoozedUntil: schema.sources.snoozedUntil,
          })
          .from(schema.sources)
          .where(eq(schema.sources.projectId, p.id))
          .orderBy(schema.sources.createdAt),
        lastRunWithResults(p.id, "source"),
      ]);
      const now = Date.now();
      const list: SourceSummary[] = rows.map((s) => ({
        name: s.name,
        loader: s.loader,
        lagMinutes: s.lagMinutes,
        warnAfter: s.warnAfter,
        state: freshnessOf(s),
        usedBy: s.usedBy,
        history: s.history,
        ...(s.snoozedUntil && s.snoozedUntil.getTime() > now
          ? { snoozedUntil: s.snoozedUntil.toISOString() }
          : {}),
      }));
      return c.json(
        SourcesPage.parse({
          sources: list,
          loaders: Array.from(new Set(list.map((s) => s.loader))),
          lastCheck: lastCheck
            ? {
                id: publicRunId(lastCheck.number),
                number: lastCheck.number,
                when: ago(lastCheck.startedAt),
              }
            : null,
          scoped: true,
        }),
      );
    },
  )
  /** Loaded when a source row is expanded — never in the list payload. */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/sources/:name/checks", {
      tags: ["quality"],
      summary: "Get a source's freshness checks",
      guard,
      response: SourceChecks,
    }),
    async (c) => {
      const p = c.get("project");
      const name = c.req.param("name") as string;
      const db = getDb();
      const [src] = await db
        .select()
        .from(schema.sources)
        .where(and(eq(schema.sources.projectId, p.id), eq(schema.sources.name, name)))
        .limit(1);
      if (!src) throw notFound("Source not found");
      const checks = await recentResults(p.id, "source", name);
      return c.json(
        SourceChecks.parse({
          note: src.note,
          schedule: src.schedule,
          rows: src.rows,
          warnAfter: src.warnAfter,
          errorAfter: src.errorAfter,
          file: src.file,
          loadedAtField: src.loadedAtField,
          columns: src.columns,
          downstream: src.downstream,
          lastLoaded: ago(src.lastLoadedAt),
          checks: checks.map((r) => ({
            runId: publicRunId(r.number),
            run: `#${r.number}`,
            status: r.status === "error" ? "error" : r.status === "warn" ? "stale" : "fresh",
            minutes: r.freshnessMinutes,
            when: ago(r.finishedAt ?? r.startedAt),
          })),
        }),
      );
    },
  )
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/projects/:project/sources/actions", {
      tags: ["quality"],
      summary: "Check, snooze or set thresholds for sources",
      guard: [...guard, requireProjectRole("developer")],
      body: SourcesAction,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace, user } = c.get("tenant");
      const body = SourcesAction.parse(await c.req.json());
      const db = getDb();
      const where = body.source
        ? and(eq(schema.sources.projectId, p.id), eq(schema.sources.name, body.source))
        : eq(schema.sources.projectId, p.id);
      let run: QualityActionResult["run"] = null;
      switch (body.action) {
        case "check":
        case "check_all":
          run = await queueCommand({
            workspaceId: workspace.id,
            project: p,
            user,
            envSlug: body.env,
            command: body.source
              ? `dbt source freshness --select source:${body.source}`
              : "dbt source freshness",
            match: "source freshness",
            label: body.source
              ? `Manual · freshness ${body.source}`
              : "Manual · freshness for all sources",
          });
          break;
        case "snooze":
          await db
            .update(schema.sources)
            .set({ snoozedUntil: new Date(Date.now() + SNOOZE_MS) })
            .where(where);
          break;
        case "unsnooze":
          await db.update(schema.sources).set({ snoozedUntil: null }).where(where);
          break;
        case "thresholds":
          await db
            .update(schema.sources)
            .set({ warnAfter: body.warnAfter || "2h", errorAfter: body.errorAfter || "12h" })
            .where(where);
          break;
      }
      return c.json({ ok: true, run });
    },
  )

  // --- Issues --------------------------------------------------------------
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/issues", {
      tags: ["quality"],
      summary: "List a project's issues",
      guard,
      response: IssuesPage,
    }),
    async (c) => {
      const p = c.get("project");
      const envSlug = c.req.query("env") ?? "prod";
      if (!(await isProductionEnv(p.id, envSlug)))
        return c.json(IssuesPage.parse({ issues: [], scoped: false }));
      const rows = await getDb()
        .select({
          key: schema.issues.key,
          title: schema.issues.title,
          kind: schema.issues.kind,
          severity: schema.issues.severity,
          status: schema.issues.status,
          count: schema.issues.count,
          firstSeenAt: schema.issues.firstSeenAt,
          lastSeenAt: schema.issues.lastSeenAt,
          jobs: schema.issues.jobs,
          models: schema.issues.models,
          regressed: schema.issues.regressed,
          example: schema.issues.example,
          mutedUntil: schema.issues.mutedUntil,
          occurrences: schema.issues.occurrences,
        })
        .from(schema.issues)
        .where(eq(schema.issues.projectId, p.id))
        .orderBy(desc(schema.issues.lastSeenAt));
      const weekAgo = Date.now() - 7 * 86_400_000;
      const list: IssueSummary[] = rows.map((i) => ({
        id: i.key,
        title: i.title,
        kind: i.kind as IssueSummary["kind"],
        severity: i.severity,
        status: i.status,
        count: i.count,
        lastSeen: ago(i.lastSeenAt),
        lastSeenAt: i.lastSeenAt.toISOString(),
        jobs: i.jobs,
        models: i.models,
        isNew: i.firstSeenAt.getTime() > weekAgo && i.count <= 2,
        regressed: i.regressed,
        firstSeen: ago(i.firstSeenAt),
        trend: trendOf(i.occurrences),
        example: i.example,
        ...(i.status === "muted" && i.mutedUntil ? { mutedUntil: i.mutedUntil.toISOString() } : {}),
        ...(i.occurrences[0] ? { latestRunId: publicRunId(i.occurrences[0].runNumber) } : {}),
      }));
      return c.json(IssuesPage.parse({ issues: list, scoped: true }));
    },
  )
  /** Loaded when an issue row is expanded — never in the list payload. */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/issues/:id", {
      tags: ["quality"],
      summary: "Get an issue's detail",
      guard,
      response: IssueDetail,
    }),
    async (c) => {
      const p = c.get("project");
      const [i] = await getDb()
        .select()
        .from(schema.issues)
        .where(
          and(
            eq(schema.issues.projectId, p.id),
            eq(schema.issues.key, c.req.param("id") as string),
          ),
        )
        .limit(1);
      if (!i) throw notFound("Issue not found");
      return c.json(
        IssueDetail.parse({
          full: i.full,
          hint: i.hint,
          models: i.models,
          more: i.more,
          occurrences: i.occurrences.map((o) => ({
            runId: publicRunId(o.runNumber),
            run: `#${o.runNumber}`,
            job: o.job,
            when: ago(new Date(o.at)),
          })),
        }),
      );
    },
  )
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/projects/:project/issues/actions", {
      tags: ["quality"],
      summary: "Mute, resolve or reopen an issue",
      guard: [...guard, requireProjectRole("developer")],
      body: IssuesAction,
    }),
    async (c) => {
      const p = c.get("project");
      const body = IssuesAction.parse(await c.req.json());
      const status =
        body.action === "mute" ? "muted" : body.action === "resolve" ? "resolved" : "open";
      await getDb()
        .update(schema.issues)
        .set({
          status,
          resolvedAt: status === "resolved" ? new Date() : null,
          mutedUntil: status === "muted" ? new Date(Date.now() + MUTE_MS) : null,
          updatedAt: new Date(),
        })
        .where(and(eq(schema.issues.projectId, p.id), eq(schema.issues.key, body.id)));
      return c.json({ ok: true });
    },
  )

  // --- Alert rules ---------------------------------------------------------
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/alerts", {
      tags: ["quality"],
      summary: "Get a project's alert rules, channels and recent deliveries",
      guard,
      response: AlertsPage,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace } = c.get("tenant");
      const db = getDb();
      const weekAgo = new Date(Date.now() - 7 * 86_400_000);
      const [rules, channels, recent, jobs, sent, lastPerChannel] = await Promise.all([
        db
          .select()
          .from(schema.alertRules)
          .where(eq(schema.alertRules.projectId, p.id))
          .orderBy(schema.alertRules.createdAt),
        db.select().from(schema.channels).where(eq(schema.channels.workspaceId, workspace.id)),
        db
          .select({
            id: schema.alertDeliveries.id,
            severity: schema.alertDeliveries.severity,
            ok: schema.alertDeliveries.ok,
            text: schema.alertDeliveries.text,
            rule: schema.alertDeliveries.rule,
            channel: schema.alertDeliveries.channel,
            createdAt: schema.alertDeliveries.createdAt,
            runNumber: schema.runs.number,
          })
          .from(schema.alertDeliveries)
          .leftJoin(schema.runs, eq(schema.runs.id, schema.alertDeliveries.runId))
          .where(eq(schema.alertDeliveries.projectId, p.id))
          .orderBy(desc(schema.alertDeliveries.createdAt))
          .limit(5),
        db
          .select({ name: schema.jobs.name })
          .from(schema.jobs)
          .where(eq(schema.jobs.projectId, p.id)),
        db
          .select({
            sent: sql<number>`count(*) filter (where ${schema.alertDeliveries.ok})::int`,
            failed: sql<number>`count(*) filter (where not ${schema.alertDeliveries.ok})::int`,
          })
          .from(schema.alertDeliveries)
          .where(
            and(
              eq(schema.alertDeliveries.projectId, p.id),
              gt(schema.alertDeliveries.createdAt, weekAgo),
            ),
          )
          .then((r) => r[0] ?? { sent: 0, failed: 0 }),
        db
          .selectDistinctOn([schema.alertDeliveries.channel], {
            channel: schema.alertDeliveries.channel,
            ok: schema.alertDeliveries.ok,
            createdAt: schema.alertDeliveries.createdAt,
          })
          .from(schema.alertDeliveries)
          .where(eq(schema.alertDeliveries.workspaceId, workspace.id))
          .orderBy(schema.alertDeliveries.channel, desc(schema.alertDeliveries.createdAt)),
      ]);
      const used = new Map<string, number>();
      for (const r of rules) for (const ch of r.channelIds) used.set(ch, (used.get(ch) ?? 0) + 1);
      const lastByChannel = new Map(lastPerChannel.map((d) => [d.channel, d]));
      return c.json(
        AlertsPage.parse({
          rules: rules.map((r) => ({
            id: r.slug,
            name: r.name,
            event: r.event,
            severity: r.severity,
            jobs: r.jobs,
            selector: r.selector,
            channelIds: r.channelIds,
            throttle: r.throttle,
            threshold: r.threshold,
            enabled: r.enabled,
            lastFired: r.lastFiredAt ? ago(r.lastFiredAt) : "never",
          })),
          // Only the channels this project's rules route to. The workspace Channels screen owns
          // the full list, and "+ Add channel" links there.
          channels: channels
            .filter((ch) => used.has(ch.slug))
            .map((ch) => {
              const last = lastByChannel.get(ch.name);
              return {
                id: ch.slug,
                name: ch.name,
                kind: ch.kind,
                rules: used.get(ch.slug) ?? 0,
                lastDelivery: last ? { ok: last.ok, when: ago(last.createdAt) } : null,
              };
            }),
          deliveries7d: sent,
          recent: recent.map((d) => ({
            id: d.id,
            severity: d.severity,
            ok: d.ok,
            text: d.text,
            rule: d.rule,
            channel: d.channel,
            when: ago(d.createdAt),
            runId: d.runNumber === null ? null : publicRunId(d.runNumber),
          })),
          jobs: [...new Set(jobs.map((j) => j.name.replace(" · pull requests", "")))],
        }),
      );
    },
  )
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/projects/:project/alerts", {
      tags: ["quality"],
      summary: "Create an alert rule",
      guard: [...guard, requireProjectRole("developer")],
      body: AlertRuleInput,
      response: AlertRule,
      status: 201,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace } = c.get("tenant");
      const input = AlertRuleInput.parse(await c.req.json());
      const slug = `rule_${input.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_${Date.now().toString(36)}`;
      const [r] = await getDb()
        .insert(schema.alertRules)
        .values({ workspaceId: workspace.id, projectId: p.id, slug, ...input })
        .returning();
      if (!r) throw badRequest("Could not create rule");
      return c.json(AlertRule.parse({ ...input, id: r.slug, lastFired: "never" }), 201);
    },
  )
  .openapi(
    defineRoute("put", "/api/workspaces/:workspace/projects/:project/alerts/:id", {
      tags: ["quality"],
      summary: "Update an alert rule",
      guard: [...guard, requireProjectRole("developer")],
      body: AlertRuleInput,
      response: AlertRule,
    }),
    async (c) => {
      const p = c.get("project");
      const input = AlertRuleInput.parse(await c.req.json());
      const [r] = await getDb()
        .update(schema.alertRules)
        .set({ ...input, updatedAt: new Date() })
        .where(
          and(
            eq(schema.alertRules.projectId, p.id),
            eq(schema.alertRules.slug, c.req.param("id") as string),
          ),
        )
        .returning();
      if (!r) throw notFound("Rule not found");
      return c.json(
        AlertRule.parse({
          ...input,
          id: r.slug,
          lastFired: r.lastFiredAt ? ago(r.lastFiredAt) : "never",
        }),
      );
    },
  )
  /**
   * Sends a real message to one channel through `deliver()` and records the outcome as an
   * `alert_deliveries` row, so the Channels card and "Recent deliveries" agree. Project-scoped
   * because a delivery row belongs to a project.
   */
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/projects/:project/channels/:id/test", {
      tags: ["quality"],
      summary: "Send a test alert to a channel",
      guard: [...guard, requireProjectRole("developer")],
      response: ChannelTestResult,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace, user } = c.get("tenant");
      const db = getDb();
      const [channel] = await db
        .select()
        .from(schema.channels)
        .where(
          and(
            eq(schema.channels.workspaceId, workspace.id),
            eq(schema.channels.slug, c.req.param("id") as string),
          ),
        )
        .limit(1);
      if (!channel) throw notFound("Channel not found");
      const title = `Test alert from ${p.name}`;
      const outcome = await deliver(channel, {
        severity: "info",
        title,
        body: `Sent by ${user?.name ?? "a workspace member"} to check this channel is wired up.`,
        url: `${env.PUBLIC_ORIGIN}/w/${workspace.slug}/p/${p.slug}/alerts`,
        project: p.name,
        rule: "Channel test",
        key: `${p.slug}:channel-test:${channel.slug}:${Date.now()}`,
      });
      await db.insert(schema.alertDeliveries).values({
        workspaceId: workspace.id,
        projectId: p.id,
        severity: "info",
        ok: outcome.ok,
        text: outcome.ok ? title : `${title} — delivery failed: ${outcome.detail}`,
        rule: "Channel test",
        channel: channel.name,
      });
      return c.json(ChannelTestResult.parse(outcome));
    },
  )
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/projects/:project/alerts/actions", {
      tags: ["quality"],
      summary: "Enable, disable or delete an alert rule",
      guard: [...guard, requireProjectRole("developer")],
      body: AlertsAction,
    }),
    async (c) => {
      const p = c.get("project");
      const body = AlertsAction.parse(await c.req.json());
      const where = and(eq(schema.alertRules.projectId, p.id), eq(schema.alertRules.slug, body.id));
      const db = getDb();
      if (body.action === "enable" || body.action === "disable")
        await db
          .update(schema.alertRules)
          .set({ enabled: body.action === "enable" })
          .where(where);
      if (body.action === "delete") await db.delete(schema.alertRules).where(where);
      return c.json({ ok: true });
    },
  );
