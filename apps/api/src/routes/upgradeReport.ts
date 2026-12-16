import {
  asDbtLine,
  dbtVersionOf,
  type UpgradeNight,
  type UpgradeNightVerdict,
  type UpgradeProbe,
  UpgradeReport,
  type UpgradeRunRef,
} from "@starfield/contracts";
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { type AppContext, requireProject, requireUser, requireWorkspace } from "../lib/context";
import { defineRoute, newRouter } from "../lib/openapi";
import { publicRunId } from "./mappers";

type Vars = AppContext["var"];
const guard = [requireUser, requireWorkspace, requireProject] as const;

/** Nights a probe ever shows; a 90-day window still reads one page of runs. */
const MAX_NIGHTS = 60;
/** Deprecation groups per night. Past the first handful it is the same warning again. */
const MAX_DEPRECATIONS = 25;
/**
 * A baseline may sit slightly before the window: the oldest night still deserves the production
 * run from the night before it, which the window itself would cut off.
 */
const BASELINE_SLACK_MS = 2 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** dbt's failure statuses, as `run_results.status` records them. */
const FAILED = new Set(["error", "fail", "runtime error"]);
const norm = (status: string) => status.trim().toLowerCase();
const isFailed = (status: string) => FAILED.has(norm(status));

/**
 * A log line reduced to what makes it the *same warning*: no clock, no line numbers, no paths.
 * Two nights of the same deprecation collapse into one entry, and a warning the baseline also
 * emitted stops counting as new.
 */
function normalizeMessage(msg: string): string {
  return msg
    .toLowerCase()
    .replace(/^\s*\d{1,2}:\d{2}:\d{2}(\.\d+)?\s*/, "")
    .replace(/[\w.-]*\/[\w./-]+/g, " ")
    .replace(/\d+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const joinList = (parts: string[]): string =>
  parts.length <= 1
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;

const sentence = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;

interface ProbeJobRow extends Record<string, unknown> {
  id: string;
  slug: string;
  name: string;
  dbt_version: string;
  environment_slug: string;
  environment_name: string;
}

interface RunRow extends Record<string, unknown> {
  id: string;
  number: number;
  job_id: string | null;
  status: UpgradeRunRef["status"];
  duration_ms: number | null;
  /** The driver hands back whatever it was configured to; both are made a Date once, below. */
  started_at: Date | string;
  dbt_version: string | null;
}

/** A run row with its start read once, so nights and baselines compare real dates. */
interface Run {
  id: string;
  number: number;
  jobId: string | null;
  status: UpgradeRunRef["status"];
  durationMs: number | null;
  startedAt: Date;
  version: string;
}

const asRun = (r: RunRow): Run => ({
  id: r.id,
  number: r.number,
  jobId: r.job_id,
  status: r.status,
  durationMs: r.duration_ms,
  startedAt: new Date(r.started_at),
  version: r.dbt_version ?? "",
});

interface ResultRow extends Record<string, unknown> {
  run_id: string;
  unique_id: string;
  type: string;
  name: string;
  status: string;
  model_count: number;
  test_count: number;
}

interface LogRow extends Record<string, unknown> {
  run_id: string;
  msg: string;
}

/** What a run contributed, keyed the way the two runs are compared. */
interface RunNodes {
  /** node key → name, failing models/seeds/snapshots only. */
  failed: Map<string, string>;
  /** node key → the test's name and its raw status. */
  tests: Map<string, { name: string; status: string }>;
  models: number;
  testCount: number;
}

const emptyNodes = (): RunNodes => ({
  failed: new Map(),
  tests: new Map(),
  models: 0,
  testCount: 0,
});

/**
 * An `in (…)` list of ids. Handed to a `sql` template an array becomes one placeholder per
 * element, not a Postgres array, so the list is built rather than cast.
 */
const idList = (ids: string[]) =>
  sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );

/** dbt's `unique_id`, falling back to the name for rows recorded without one. */
const nodeKey = (r: ResultRow) => (r.unique_id === "" ? r.name : r.unique_id);

const toRunRef = (r: Run): UpgradeRunRef => ({
  id: publicRunId(r.number),
  number: r.number,
  version: r.version,
  status: r.status,
  durationMs: r.durationMs,
  startedAt: r.startedAt.toISOString(),
});

export const upgradeReportRoutes = newRouter<Vars>().openapi(
  defineRoute("get", "/api/workspaces/:workspace/projects/:project/upgrade-report", {
    tags: ["projects"],
    summary: "Get a project's dbt-upgrade probe report",
    guard,
    response: UpgradeReport,
  }),
  async (c) => {
    const project = c.get("project");
    const days = Math.min(Math.max(Number(c.req.query("days") ?? 30) || 30, 1), 90);
    const line = asDbtLine(project.dbtVersion);
    const report: UpgradeReport = {
      project: { slug: project.slug, name: project.name, line, version: dbtVersionOf(line) },
      days,
      probes: [],
    };
    const windowStart = new Date(Date.now() - days * DAY_MS);
    const baselineStart = new Date(windowStart.getTime() - BASELINE_SLACK_MS);
    const db = getDb();

    // Query 1: the probes. A job whose `dbt_version` is set builds on a line other than the
    // project's pin — that is the whole definition of an upgrade probe.
    const probeJobs = (
      await db.execute<ProbeJobRow>(sql`
        select j.id, j.slug, j.name, j.dbt_version,
               e.slug as environment_slug, e.name as environment_name
          from jobs j
          join environments e on e.id = j.environment_id
         where j.project_id = ${project.id}
           and j.dbt_version is not null
         order by j.name, j.slug`)
    ).rows;
    if (probeJobs.length === 0) return c.json(report);

    const jobIds = probeJobs.map((j) => j.id);
    // Query 2: every night of every probe, newest first, capped in the database rather than
    // once per probe in a loop.
    const probeRuns = (
      await db.execute<RunRow>(sql`
        select n.id, n.number, n.job_id, n.status, n.duration_ms, n.started_at, n.dbt_version
          from (
            select r.id, r.number, r.job_id, r.status, r.duration_ms, r.started_at, r.dbt_version,
                   row_number() over (partition by r.job_id order by r.started_at desc) as rn
              from runs r
             where r.project_id = ${project.id}
               and r.job_id in (${idList(jobIds)})
               and r.status in ('succeeded', 'warning', 'failed')
               and r.started_at >= ${windowStart}
          ) n
         where n.rn <= ${MAX_NIGHTS}
         order by n.started_at desc`)
    ).rows.map(asRun);

    // Query 3: every run a night could be measured against — the project's finished production
    // runs that write its graph. One list, scanned newest-first per night below.
    const baselineCandidates = probeRuns.length
      ? (
          await db.execute<RunRow>(sql`
            select r.id, r.number, r.job_id, r.status, r.duration_ms, r.started_at, r.dbt_version
              from runs r
              join environments e on e.id = r.environment_id
             where r.project_id = ${project.id}
               and e.kind = 'production'
               and e.contributes_to_lineage = true
               and r.status in ('succeeded', 'warning', 'failed')
               and r.started_at >= ${baselineStart}
             order by r.started_at desc`)
        ).rows.map(asRun)
      : [];

    const baselineFor = (probe: Run): Run | null =>
      baselineCandidates.find((b) => b.startedAt < probe.startedAt) ?? null;

    const involved = new Set<string>();
    for (const run of probeRuns) {
      involved.add(run.id);
      const baseline = baselineFor(run);
      if (baseline) involved.add(baseline.id);
    }
    const involvedIds = [...involved];

    // Query 4: the node outcomes of every run in play. A run can execute a node twice (`dbt seed`,
    // then `dbt build`), so `last` keeps each node's last result. The window counts cover all of
    // a run's nodes; the outer filter keeps the rows a comparison needs plus one row per run, so
    // a night where everything passed and nothing is tested still reports what it built.
    const resultRows = involvedIds.length
      ? (
          await db.execute<ResultRow>(sql`
            with last as (
              select distinct on (rr.run_id, rr.type, coalesce(nullif(rr.unique_id, ''), rr.name))
                     rr.run_id, rr.unique_id, rr.type, rr.name, rr.status
                from run_results rr
               where rr.run_id in (${idList(involvedIds)})
                 and rr.type in ('model', 'seed', 'snapshot', 'test')
               order by rr.run_id, rr.type, coalesce(nullif(rr.unique_id, ''), rr.name),
                        rr.step desc, rr.created_at desc
            )
            select x.run_id, x.unique_id, x.type, x.name, x.status, x.model_count, x.test_count
              from (
                select l.*, row_number() over (partition by l.run_id) as n,
                       count(*) filter (where l.type in ('model', 'seed', 'snapshot'))
                         over (partition by l.run_id) as model_count,
                       count(*) filter (where l.type = 'test')
                         over (partition by l.run_id) as test_count
                  from last l
              ) x
             where x.n = 1
                or x.type = 'test'
                or lower(btrim(x.status)) in ('error', 'fail', 'runtime error')`)
        ).rows
      : [];

    // Query 5: deprecation lines for the same runs. Only lines that name a deprecation: a test
    // that warns on failing rows is a WARN line too, but it belongs to "tests changed", where the
    // results already say whether it differs (counting it here gives false positives on a
    // clean night). dbt's own summary of the deprecations it just printed is dropped as double counting.
    const logRows = involvedIds.length
      ? (
          await db.execute<LogRow>(sql`
            select l.run_id, l.msg
              from run_logs l
             where l.run_id in (${idList(involvedIds)})
               and l.msg ilike '%deprecat%'
               and l.msg not ilike '%DeprecationsSummary%'
             order by l.run_id, l.step, l.n`)
        ).rows
      : [];

    const nodesByRun = new Map<string, RunNodes>();
    for (const row of resultRows) {
      let nodes = nodesByRun.get(row.run_id);
      if (!nodes) {
        nodes = emptyNodes();
        // Both counts come from the window aggregates, which saw the unfiltered rows.
        nodes.models = Number(row.model_count);
        nodes.testCount = Number(row.test_count);
        nodesByRun.set(row.run_id, nodes);
      }
      if (row.type === "test")
        nodes.tests.set(nodeKey(row), { name: row.name, status: row.status });
      else if (isFailed(row.status)) nodes.failed.set(nodeKey(row), row.name);
    }

    /** Deprecation-ish lines of one run, grouped by normalized message, first raw example kept. */
    type Warnings = Map<string, { message: string; count: number }>;
    const warningsByRun = new Map<string, Warnings>();
    const noWarnings: Warnings = new Map();
    for (const row of logRows) {
      let groups = warningsByRun.get(row.run_id);
      if (!groups) {
        groups = new Map();
        warningsByRun.set(row.run_id, groups);
      }
      const key = normalizeMessage(row.msg);
      const seen = groups.get(key);
      if (seen) seen.count += 1;
      else groups.set(key, { message: row.msg, count: 1 });
    }

    const nightOf = (probe: Run): UpgradeNight => {
      const baseline = baselineFor(probe);
      const probeNodes = nodesByRun.get(probe.id) ?? emptyNodes();
      const baselineNodes = baseline ? (nodesByRun.get(baseline.id) ?? emptyNodes()) : null;

      let modelsFailedOnlyOnProbe: string[] = [];
      let modelsFailedOnlyOnBaseline: string[] = [];
      let testsChanged: UpgradeNight["testsChanged"] = [];
      let deprecations: UpgradeNight["deprecations"] = [];

      if (baseline && baselineNodes) {
        const only = (a: RunNodes, b: RunNodes) =>
          [...a.failed]
            .filter(([key]) => !b.failed.has(key))
            .map(([, name]) => name)
            .sort((x, y) => x.localeCompare(y));
        modelsFailedOnlyOnProbe = only(probeNodes, baselineNodes);
        modelsFailedOnlyOnBaseline = only(baselineNodes, probeNodes);
        testsChanged = [...probeNodes.tests]
          .flatMap(([key, p]) => {
            const b = baselineNodes.tests.get(key);
            if (!b || norm(b.status) === norm(p.status)) return [];
            return [{ name: p.name, baseline: b.status, probe: p.status }];
          })
          .sort((x, y) => x.name.localeCompare(y.name));
        const before = warningsByRun.get(baseline.id) ?? noWarnings;
        deprecations = [...(warningsByRun.get(probe.id) ?? noWarnings)]
          .filter(([key]) => !before.has(key))
          .map(([, group]) => group)
          .slice(0, MAX_DEPRECATIONS);
      }

      const differs =
        modelsFailedOnlyOnProbe.length > 0 ||
        modelsFailedOnlyOnBaseline.length > 0 ||
        testsChanged.length > 0 ||
        deprecations.length > 0;
      const verdict: UpgradeNightVerdict =
        probe.status === "failed"
          ? "probe_failed"
          : !baseline
            ? "no_baseline"
            : differs
              ? "differs"
              : "clean";

      let summary: string;
      if (verdict === "probe_failed") summary = "Probe failed at dbt build.";
      else if (verdict === "no_baseline") summary = "No production run to compare against.";
      else if (verdict === "clean")
        summary = `Clean: ${plural(probeNodes.models, "model")}, ${plural(probeNodes.testCount, "test")}, no new deprecations.`;
      else {
        const parts: string[] = [];
        if (modelsFailedOnlyOnProbe.length)
          parts.push(`${plural(modelsFailedOnlyOnProbe.length, "model")} failed only on the probe`);
        if (modelsFailedOnlyOnBaseline.length)
          parts.push(
            `${plural(modelsFailedOnlyOnBaseline.length, "model")} failed only on the baseline`,
          );
        if (testsChanged.length)
          parts.push(`${plural(testsChanged.length, "test")} changed outcome`);
        if (deprecations.length) parts.push(plural(deprecations.length, "new deprecation warning"));
        summary = sentence(joinList(parts));
      }

      return {
        probe: toRunRef(probe),
        baseline: baseline ? toRunRef(baseline) : null,
        modelsFailedOnlyOnProbe,
        modelsFailedOnlyOnBaseline,
        testsChanged,
        deprecations,
        verdict,
        summary,
      };
    };

    report.probes = probeJobs.map((job): UpgradeProbe => {
      const probeLine = asDbtLine(job.dbt_version);
      const nights = probeRuns.filter((r) => r.jobId === job.id).map(nightOf);
      const totals = {
        nights: nights.length,
        clean: nights.filter((n) => n.verdict === "clean").length,
        differing: nights.filter((n) => n.verdict === "differs").length,
        failed: nights.filter((n) => n.verdict === "probe_failed").length,
        noBaseline: nights.filter((n) => n.verdict === "no_baseline").length,
      };
      const parts = [`${totals.clean} of ${totals.nights} nights clean`];
      if (totals.differing)
        parts.push(
          totals.differing === 1 ? "1 night differs" : `${totals.differing} nights differ`,
        );
      if (totals.failed) parts.push(`${plural(totals.failed, "night")} failed`);
      if (totals.noBaseline) parts.push(`${plural(totals.noBaseline, "night")} without a baseline`);
      return {
        jobId: job.slug,
        jobSlug: job.slug,
        jobName: job.name,
        line: probeLine,
        version: dbtVersionOf(probeLine),
        environmentSlug: job.environment_slug,
        environmentName: job.environment_name,
        nights,
        totals,
        rollup: totals.nights === 0 ? `No probe runs in the last ${days} days.` : parts.join(" · "),
      };
    });
    return c.json(report);
  },
);
