import {
  LineageGraph,
  type LineageNode,
  ModelColumns,
  ModelDetail,
  type ModelNeighbour,
  ModelRuns,
  ModelSql,
  type NodeKind,
  type NodeStatus,
  QualityActionResult,
} from "@starfield/contracts";
import { and, asc, countDistinct, desc, eq, inArray, sql } from "drizzle-orm";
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
import { ago } from "../lib/time";
import { publicRunId } from "./mappers";
import { isProductionEnv, queueCommand } from "./quality";

type Vars = AppContext["var"];
const guard = [requireUser, requireWorkspace, requireProject] as const;

/**
 * Lineage and Model detail. Both read the graph that dbt itself produced — `models` rows
 * written from `manifest.json` when a run finishes (see `lib/manifest.ts`) — and colour it
 * with `run_results` from the newest finished run in the scoped environment. Every payload
 * is one screen's worth: the graph carries no SQL, the tabs carry no graph.
 */

/** `model.acme.orders` → `model`; a row ingested before 0013 has no unique id, so guess. */
function kindOf(uniqueId: string, materialization: string): NodeKind {
  const head = uniqueId.split(".")[0];
  if (head === "model" || head === "seed" || head === "snapshot" || head === "source") return head;
  return materialization === "seed" ? "seed" : materialization === "source" ? "source" : "model";
}

/** dbt's per-node result word → the four outcomes the screens speak. */
function statusOf(raw: string | null | undefined): NodeStatus {
  if (!raw) return "unknown";
  const s = raw.toLowerCase();
  if (s === "success" || s === "pass") return "ok";
  if (s === "warn") return "warn";
  if (s === "skipped" || s === "skip") return "skipped";
  if (s === "fail" || s === "error" || s === "runtime error" || s === "runtime_error")
    return "fail";
  return "unknown";
}

const RANK: Record<NodeStatus, number> = { fail: 4, warn: 3, skipped: 2, ok: 1, unknown: 0 };
/** A node is as bad as the worst thing that happened to it — its build or one of its tests. */
const worst = (a: NodeStatus, b: NodeStatus) => (RANK[b] > RANK[a] ? b : a);

/** The newest finished run in the scoped environment: what "as built" means on these screens. */
async function lastBuildRun(workspaceId: string, projectId: string, envSlug: string) {
  const [row] = await getDb()
    .select({
      id: schema.runs.id,
      number: schema.runs.number,
      jobName: schema.runs.jobName,
      startedAt: schema.runs.startedAt,
      finishedAt: schema.runs.finishedAt,
    })
    .from(schema.runs)
    .innerJoin(schema.environments, eq(schema.environments.id, schema.runs.environmentId))
    .where(
      and(
        eq(schema.runs.workspaceId, workspaceId),
        eq(schema.runs.projectId, projectId),
        eq(schema.environments.slug, envSlug),
        inArray(schema.runs.status, ["succeeded", "warning", "failed"]),
      ),
    )
    .orderBy(desc(schema.runs.number))
    .limit(1);
  return row ?? null;
}

/**
 * Test outcomes per model, counted in the database. The `tests` table is project-level state
 * owned by the runner (docs: one fact, one owner), so — like Tests, Sources and Issues — it
 * only describes production; another environment shows coverage but no outcomes.
 */
async function testsByModel(workspaceId: string, projectId: string, production: boolean) {
  const empty = new Map<string, { passed: number; warned: number; failed: number }>();
  if (!production) return empty;
  const rows = await getDb()
    .select({
      model: schema.tests.model,
      passed: sql<number>`count(*) filter (where ${schema.tests.status} = 'pass')::int`,
      warned: sql<number>`count(*) filter (where ${schema.tests.status} = 'warn')::int`,
      failed: sql<number>`count(*) filter (where ${schema.tests.status} = 'fail')::int`,
    })
    .from(schema.tests)
    .where(
      and(
        eq(schema.tests.workspaceId, workspaceId),
        eq(schema.tests.projectId, projectId),
        eq(schema.tests.muted, false),
      ),
    )
    .groupBy(schema.tests.model);
  for (const r of rows)
    empty.set(r.model, { passed: r.passed, warned: r.warned, failed: r.failed });
  return empty;
}

/**
 * Per-node results of one run, keyed by unique id and by name (older rows have no unique id). A
 * run can execute a node twice (`dbt seed`, then `dbt build`): its last result is the one kept.
 */
async function resultsOfRun(workspaceId: string, runId: string) {
  const rows = await getDb()
    .select({
      uniqueId: schema.runResults.uniqueId,
      name: schema.runResults.name,
      status: schema.runResults.status,
      rows: schema.runResults.rows,
      executionMs: schema.runResults.executionMs,
    })
    .from(schema.runResults)
    .where(
      and(
        eq(schema.runResults.workspaceId, workspaceId),
        eq(schema.runResults.runId, runId),
        inArray(schema.runResults.type, ["model", "seed", "snapshot", "source"]),
      ),
    )
    .orderBy(asc(schema.runResults.step), asc(schema.runResults.createdAt));
  const byKey = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    byKey.set(r.uniqueId, r);
    byKey.set(r.name, r);
  }
  return byKey;
}

/** With `selectDistinctOn([runs.number])`: newest run first, keeping each run's last result. */
const newestResultPerRun = [
  desc(schema.runs.number),
  desc(schema.runResults.step),
  desc(schema.runResults.createdAt),
] as const;

const modelFields = {
  name: schema.models.name,
  uniqueId: schema.models.uniqueId,
  path: schema.models.path,
  folder: schema.models.folder,
  materialization: schema.models.materialization,
  hasTests: schema.models.hasTests,
  upstream: schema.models.upstream,
};

/**
 * A model's last recorded outcome and row count, or null when they came from another environment
 * than the one on screen: `models` keeps one last build per model for the whole project, so a
 * staging page must not show production's. Needs `lastBuildJoins`.
 */
const lastBuildIn = (envSlug: string) => ({
  lastStatus: sql<
    string | null
  >`case when ${schema.environments.slug} = ${envSlug} then ${schema.models.lastStatus} end`,
  lastRows: sql<
    number | null
  >`case when ${schema.environments.slug} = ${envSlug} then ${schema.models.lastRows} end`,
});
const lastBuildRunOf = eq(schema.runs.id, schema.models.lastBuiltRunId);
const lastBuildEnvOf = eq(schema.environments.id, schema.runs.environmentId);

/** How a node's recent builds read in one line. `builds` is oldest → newest. */
export function historyNote(builds: { status: NodeStatus; at: Date | null }[]): string {
  if (builds.length === 0) return "No builds recorded in this environment yet.";
  // A skipped build did not run the node, so it neither breaks a streak nor ends one.
  const ran = builds.filter((b) => b.status !== "skipped" && b.status !== "unknown");
  const latest = ran.at(-1);
  if (!latest) return "Skipped in every recent build.";
  let start = ran.length - 1;
  while (start > 0 && ran[start - 1]?.status === latest.status) start -= 1;
  if (latest.status === "ok") {
    const clean = ran.length - start;
    return `${clean} clean build${clean === 1 ? "" : "s"}${start > 0 ? " since the last problem" : ""}.`;
  }
  return `${latest.status === "fail" ? "Failing" : "Warning"} since ${ago(ran[start]?.at)}.`;
}

type Project = typeof schema.projects.$inferSelect;

/** The project's lineage graph, coloured by the last build in the environment. */
export async function readLineage(p: Project, envSlug: string): Promise<LineageGraph> {
  const db = getDb();
  const [rows, run, production] = await Promise.all([
    db
      .select({ ...modelFields, ...lastBuildIn(envSlug) })
      .from(schema.models)
      .leftJoin(schema.runs, lastBuildRunOf)
      .leftJoin(schema.environments, lastBuildEnvOf)
      .where(and(eq(schema.models.workspaceId, p.workspaceId), eq(schema.models.projectId, p.id)))
      .orderBy(schema.models.name),
    lastBuildRun(p.workspaceId, p.id, envSlug),
    isProductionEnv(p.id, envSlug),
  ]);
  const [results, tests] = await Promise.all([
    run ? resultsOfRun(p.workspaceId, run.id) : Promise.resolve(new Map()),
    testsByModel(p.workspaceId, p.id, production),
  ]);

  const nodes: LineageNode[] = rows.map((m) => {
    const result = results.get(m.uniqueId) ?? results.get(m.name);
    // The run that scopes the screen wins; a node it did not touch falls back to its last
    // build in this environment, and says nothing when there is none on record.
    const build = statusOf(result?.status ?? m.lastStatus);
    const t = tests.get(m.name) ?? { passed: 0, warned: 0, failed: 0 };
    const testStatus: NodeStatus =
      t.failed > 0 ? "fail" : t.warned > 0 ? "warn" : t.passed > 0 ? "ok" : "unknown";
    return {
      id: m.name,
      uniqueId: m.uniqueId,
      kind: kindOf(m.uniqueId, m.materialization),
      materialization: m.materialization,
      folder: m.folder,
      status: build === "unknown" ? testStatus : worst(build, testStatus),
      rows: result?.rows ?? m.lastRows ?? null,
      tests: t,
      hasTests: m.hasTests,
    };
  });

  const byUniqueId = new Map(rows.filter((m) => m.uniqueId).map((m) => [m.uniqueId, m.name]));
  const known = new Set(rows.map((m) => m.name));
  const edges: { from: string; to: string }[] = [];
  for (const m of rows)
    for (const parent of m.upstream) {
      const from = byUniqueId.get(parent);
      if (from && known.has(from) && from !== m.name) edges.push({ from, to: m.name });
    }
  const of = (kind: NodeKind) => nodes.filter((n) => n.kind === kind).length;
  return LineageGraph.parse({
    nodes,
    edges,
    counts: {
      nodes: nodes.length,
      models: of("model"),
      seeds: of("seed"),
      snapshots: of("snapshot"),
      sources: of("source"),
    },
    lastRun: run
      ? {
          id: publicRunId(run.number),
          number: run.number,
          when: ago(run.finishedAt ?? run.startedAt),
        }
      : null,
    environment: envSlug,
  });
}

/** A model's header, last build and neighbours in the environment, or null if there is none. */
export async function readModelDetail(
  p: Project,
  name: string,
  envSlug: string,
): Promise<ModelDetail | null> {
  const db = getDb();
  const [model] = await db
    .select()
    .from(schema.models)
    .where(
      and(
        eq(schema.models.workspaceId, p.workspaceId),
        eq(schema.models.projectId, p.id),
        eq(schema.models.name, name),
      ),
    )
    .limit(1);
  if (!model) return null;

  const [builds, tests, production, repo, downstreamRows] = await Promise.all([
    // This node's own executions in the scoped environment, newest first: the last build,
    // the history strip and the tab count all come from this one read. One row per run: the
    // last step's result when a run executed the node more than once.
    db
      .selectDistinctOn([schema.runs.number], {
        runId: schema.runs.id,
        number: schema.runs.number,
        jobName: schema.runs.jobName,
        status: schema.runResults.status,
        rows: schema.runResults.rows,
        executionMs: schema.runResults.executionMs,
        finishedAt: schema.runs.finishedAt,
        startedAt: schema.runs.startedAt,
      })
      .from(schema.runResults)
      .innerJoin(schema.runs, eq(schema.runs.id, schema.runResults.runId))
      .innerJoin(schema.environments, eq(schema.environments.id, schema.runs.environmentId))
      .where(
        and(
          eq(schema.runs.workspaceId, p.workspaceId),
          eq(schema.runs.projectId, p.id),
          eq(schema.environments.slug, envSlug),
          eq(schema.runResults.name, name),
          inArray(schema.runResults.type, ["model", "seed", "snapshot", "source"]),
        ),
      )
      .orderBy(...newestResultPerRun)
      .limit(14),
    db
      .select({
        name: schema.tests.name,
        status: schema.tests.status,
        rows: schema.tests.rows,
        severity: schema.tests.severity,
      })
      .from(schema.tests)
      .where(
        and(
          eq(schema.tests.workspaceId, p.workspaceId),
          eq(schema.tests.projectId, p.id),
          eq(schema.tests.model, name),
        ),
      ),
    isProductionEnv(p.id, envSlug),
    db
      .select({ sha: schema.repositories.sha })
      .from(schema.repositories)
      .where(
        and(
          eq(schema.repositories.workspaceId, p.workspaceId),
          eq(schema.repositories.projectId, p.id),
        ),
      )
      .limit(1)
      .then((r) => r[0] ?? null),
    // Children: the rows whose `upstream` contains this node's unique id.
    model.uniqueId
      ? db
          .select({ name: schema.models.name, lastStatus: lastBuildIn(envSlug).lastStatus })
          .from(schema.models)
          .leftJoin(schema.runs, lastBuildRunOf)
          .leftJoin(schema.environments, lastBuildEnvOf)
          .where(
            and(
              eq(schema.models.workspaceId, p.workspaceId),
              eq(schema.models.projectId, p.id),
              sql`${schema.models.upstream} @> ${JSON.stringify([model.uniqueId])}::jsonb`,
            ),
          )
          .orderBy(schema.models.name)
      : Promise.resolve([]),
  ]);

  const upstreamRows = model.upstream.length
    ? await db
        .select({ name: schema.models.name, lastStatus: lastBuildIn(envSlug).lastStatus })
        .from(schema.models)
        .leftJoin(schema.runs, lastBuildRunOf)
        .leftJoin(schema.environments, lastBuildEnvOf)
        .where(
          and(
            eq(schema.models.workspaceId, p.workspaceId),
            eq(schema.models.projectId, p.id),
            inArray(schema.models.uniqueId, model.upstream),
          ),
        )
        .orderBy(schema.models.name)
    : [];

  const last = builds[0] ?? null;
  const live = production ? tests : [];
  const failing = live
    .filter((t) => t.status === "fail" || t.status === "warn")
    .sort((a, b) => (a.status === "fail" ? -1 : 1) - (b.status === "fail" ? -1 : 1))[0];
  const passed = live.filter((t) => t.status === "pass").length;
  const buildStatus = statusOf(last?.status);
  const tone =
    buildStatus === "fail" || failing?.status === "fail"
      ? "err"
      : buildStatus === "warn" || failing?.status === "warn"
        ? "warn"
        : buildStatus === "ok"
          ? "ok"
          : "neutral";
  const built = last
    ? `Built ${ago(last.finishedAt ?? last.startedAt)}${
        last.executionMs ? ` in ${(last.executionMs / 1000).toFixed(1)}s` : ""
      }`
    : "Never built in this environment";
  const rowsPart = last?.rows !== null && last?.rows !== undefined ? ` · ${last.rows} rows` : "";
  const testPart = live.length
    ? ` · ${passed} of ${live.length} test${live.length === 1 ? "" : "s"} pass`
    : " · no tests";
  const body = failing
    ? `${failing.name} ${failing.status === "fail" ? "failed on" : "found"} ${failing.rows} row${failing.rows === 1 ? "" : "s"}.`
    : live.length === 0
      ? "This node has no tests. The Columns tab suggests where to start."
      : "Every test on this node passes.";

  const neighbours: ModelNeighbour[] = [
    ...upstreamRows.map((n) => ({
      id: n.name,
      direction: "upstream" as const,
      status: statusOf(n.lastStatus),
    })),
    ...downstreamRows
      .filter((n) => n.name !== model.name)
      .map((n) => ({
        id: n.name,
        direction: "downstream" as const,
        status: statusOf(n.lastStatus),
      })),
  ];

  const facts = [
    { key: "Schema", value: model.schema || "—", mono: true },
    { key: "Materialized", value: model.materialization, mono: false },
    { key: "Path", value: model.path || "—", mono: true },
    ...(model.owner ? [{ key: "Owner", value: model.owner, mono: false }] : []),
    {
      key: "Rows",
      value: last?.rows !== null && last?.rows !== undefined ? String(last.rows) : "—",
      mono: true,
    },
    {
      key: "Duration",
      value: last?.executionMs ? `${(last.executionMs / 1000).toFixed(1)}s` : "—",
      mono: true,
    },
    { key: "Built by", value: last ? `${last.jobName} · ${envSlug}` : "—", mono: false },
  ];

  const history = builds
    .slice()
    .reverse()
    .map((b) => ({
      number: b.number,
      status: statusOf(b.status),
      at: b.finishedAt ?? b.startedAt,
    }));

  const ref = repo?.sha || p.repoBranch;
  const prefix = p.repoSubdirectory.replace(/^\/+|\/+$/g, "");
  return ModelDetail.parse({
    id: model.name,
    uniqueId: model.uniqueId,
    kind: kindOf(model.uniqueId, model.materialization),
    materialization: model.materialization,
    folder: model.folder,
    path: model.path,
    schema: model.schema,
    description: model.description,
    owner: model.owner,
    tags: model.tags,
    selector: `+${model.name}`,
    github:
      p.repoFullName && model.path
        ? `https://github.com/${p.repoFullName}/blob/${ref}/${prefix ? `${prefix}/` : ""}${model.path}`
        : null,
    decision: {
      tone,
      title: `${built}${rowsPart}${testPart}`,
      body,
      run: last ? { id: publicRunId(last.number), number: last.number } : null,
      failing: failing ? { test: failing.name, rows: failing.rows, model: model.name } : null,
    },
    facts,
    neighbours,
    history,
    historyNote: historyNote(history),
    counts: { columns: model.columns.length, runs: builds.length },
    environment: envSlug,
  });
}

/** A model's columns with their tests and how each test stands, or null if there is none. */
export async function readModelColumns(p: Project, name: string): Promise<ModelColumns | null> {
  const [model] = await getDb()
    .select({
      columns: schema.models.columns,
      suggested: schema.models.suggestedTests,
    })
    .from(schema.models)
    .where(
      and(
        eq(schema.models.workspaceId, p.workspaceId),
        eq(schema.models.projectId, p.id),
        eq(schema.models.name, name),
      ),
    )
    .limit(1);
  if (!model) return null;
  // Test outcomes are per test, not per column; the label carries the kind and a
  // relationship's target, and the tone comes from that test's current state.
  const outcomes = await getDb()
    .select({ name: schema.tests.name, status: schema.tests.status })
    .from(schema.tests)
    .where(
      and(
        eq(schema.tests.workspaceId, p.workspaceId),
        eq(schema.tests.projectId, p.id),
        eq(schema.tests.model, name),
      ),
    );
  const toneOf = (label: string, column: string) => {
    const kind = label.split(" ")[0] ?? label;
    const hit = outcomes.find(
      (o) => o.name.includes(kind) && o.name.includes(column) && o.status !== "pass",
    );
    return hit?.status === "fail" ? ("err" as const) : hit ? ("warn" as const) : ("ok" as const);
  };
  return ModelColumns.parse({
    columns: model.columns.map((col) => ({
      name: col.name,
      type: col.type,
      description: col.description,
      tests: col.tests.map((label) => ({ label, tone: toneOf(label, col.name) })),
    })),
    untested: model.columns.filter((col) => col.tests.length === 0).length,
    suggested: model.suggested,
  });
}

export const modelRoutes = newRouter<Vars>()
  // --- Lineage -------------------------------------------------------------
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/lineage", {
      tags: ["models"],
      summary: "Get the project's model lineage graph, coloured by the last build",
      guard,
      response: LineageGraph,
    }),
    async (c) => c.json(await readLineage(c.get("project"), c.req.query("env") ?? "prod")),
  )

  // --- Model detail: header, decision strip, facts rail --------------------
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/models/:model", {
      tags: ["models"],
      summary: "Get a model's detail: header, decision strip, facts rail",
      guard,
      response: ModelDetail,
    }),
    async (c) => {
      const detail = await readModelDetail(
        c.get("project"),
        c.req.param("model") as string,
        c.req.query("env") ?? "prod",
      );
      if (!detail) throw notFound("Model not found");
      return c.json(detail);
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/models/:model/columns", {
      tags: ["models"],
      summary: "Get a model's columns with tests and tone",
      guard,
      response: ModelColumns,
    }),
    async (c) => {
      const columns = await readModelColumns(c.get("project"), c.req.param("model") as string);
      if (!columns) throw notFound("Model not found");
      return c.json(columns);
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/models/:model/runs", {
      tags: ["models"],
      summary: "Get a model's paged build history",
      guard,
      response: ModelRuns,
    }),
    async (c) => {
      const p = c.get("project");
      const name = c.req.param("model") as string;
      const envSlug = c.req.query("env") ?? "prod";
      const page = Math.max(1, Number(c.req.query("page") ?? 1) || 1);
      const pageSize = 10;
      const db = getDb();
      const where = and(
        eq(schema.runs.workspaceId, p.workspaceId),
        eq(schema.runs.projectId, p.id),
        eq(schema.environments.slug, envSlug),
        eq(schema.runResults.name, name),
        inArray(schema.runResults.type, ["model", "seed", "snapshot", "source"]),
      );
      const [rows, [totals]] = await Promise.all([
        db
          .selectDistinctOn([schema.runs.number], {
            number: schema.runs.number,
            jobName: schema.runs.jobName,
            status: schema.runResults.status,
            message: schema.runResults.message,
            executionMs: schema.runResults.executionMs,
            rows: schema.runResults.rows,
            finishedAt: schema.runs.finishedAt,
            startedAt: schema.runs.startedAt,
          })
          .from(schema.runResults)
          .innerJoin(schema.runs, eq(schema.runs.id, schema.runResults.runId))
          .innerJoin(schema.environments, eq(schema.environments.id, schema.runs.environmentId))
          .where(where)
          .orderBy(...newestResultPerRun)
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        db
          .select({ total: countDistinct(schema.runs.id) })
          .from(schema.runResults)
          .innerJoin(schema.runs, eq(schema.runs.id, schema.runResults.runId))
          .innerJoin(schema.environments, eq(schema.environments.id, schema.runs.environmentId))
          .where(where),
      ]);
      const total = totals?.total ?? 0;
      return c.json(
        ModelRuns.parse({
          rows: rows.map((r) => ({
            runId: publicRunId(r.number),
            number: r.number,
            job: r.jobName,
            status: statusOf(r.status),
            result: r.message || r.status,
            durationMs: r.executionMs,
            rows: r.rows,
            when: ago(r.finishedAt ?? r.startedAt),
          })),
          page,
          pages: Math.max(1, Math.ceil(total / pageSize)),
          total,
        }),
      );
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/models/:model/sql", {
      tags: ["models"],
      summary: "Get a model's raw and compiled SQL",
      guard,
      response: ModelSql,
    }),
    async (c) => {
      const p = c.get("project");
      const name = c.req.param("model") as string;
      const [model] = await getDb()
        .select({
          path: schema.models.path,
          rawSql: schema.models.rawSql,
          compiledSql: schema.models.compiledSql,
          lastBuiltRunId: schema.models.lastBuiltRunId,
        })
        .from(schema.models)
        .where(
          and(
            eq(schema.models.workspaceId, p.workspaceId),
            eq(schema.models.projectId, p.id),
            eq(schema.models.name, name),
          ),
        )
        .limit(1);
      if (!model) throw notFound("Model not found");
      const [run] = model.lastBuiltRunId
        ? await getDb()
            .select({ number: schema.runs.number })
            .from(schema.runs)
            .where(
              and(
                eq(schema.runs.workspaceId, p.workspaceId),
                eq(schema.runs.id, model.lastBuiltRunId),
              ),
            )
            .limit(1)
        : [];
      return c.json(
        ModelSql.parse({
          path: model.path,
          source: model.rawSql,
          compiled: model.compiledSql,
          run: run ? { id: publicRunId(run.number), number: run.number } : null,
        }),
      );
    },
  )

  /** Queues a real build of this node and its parents (`dbt build --select +orders`). */
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/projects/:project/models/:model/run", {
      tags: ["models"],
      summary: "Queue a real build of a node and its parents",
      guard: [...guard, requireProjectRole("developer")],
      response: QualityActionResult,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace, user } = c.get("tenant");
      const name = c.req.param("model") as string;
      // A selector is node names and graph operators only. The runner splits commands without a
      // shell, but a token starting with "-" would still be a dbt flag (--full-refresh, --target),
      // so such tokens are dropped.
      const selector = (c.req.query("selector") ?? `+${name}`)
        .replace(/[^a-zA-Z0-9_+@*.,: -]/g, "")
        .split(/\s+/)
        .filter((t) => t && !t.startsWith("-"))
        .join(" ");
      if (!selector) throw badRequest("Pick a model or selector to build.");
      const envSlug = c.req.query("env") ?? undefined;
      const [model] = await getDb()
        .select({ name: schema.models.name })
        .from(schema.models)
        .where(
          and(
            eq(schema.models.workspaceId, p.workspaceId),
            eq(schema.models.projectId, p.id),
            eq(schema.models.name, name),
          ),
        )
        .limit(1);
      if (!model) throw notFound("Model not found");
      const run = await queueCommand({
        workspaceId: workspace.id,
        project: p,
        user,
        envSlug,
        command: `dbt build --select ${selector}`,
        match: "dbt build",
        label: `Manual · build ${selector}`,
      });
      return c.json(QualityActionResult.parse({ ok: true, run }));
    },
  );
