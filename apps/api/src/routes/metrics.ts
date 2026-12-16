import {
  MetricDetail,
  type MetricHealthState,
  type MetricHistoryPoint,
  MetricList,
  type MetricRunRef,
  type NodeKind,
} from "@starfield/contracts";
import { and, desc, eq, gte, inArray, isNotNull, lt, lte, not, sql } from "drizzle-orm";
import { getDb, schema } from "../db";
import { type AppContext, requireProject, requireUser, requireWorkspace } from "../lib/context";
import { notFound } from "../lib/http";
import {
  byHealth,
  type GraphNode,
  HEALTH_ORDER,
  lineageSteps,
  metricHealth,
  type NodeState,
  type TestState,
} from "../lib/metricLayer";
import { defineRoute, newRouter } from "../lib/openapi";
import { publicRunId } from "./mappers";

type Vars = AppContext["var"];
/** The tenant and project every query here is filtered by, explicitly, on top of RLS. */
type Scope = { workspaceId: string; projectId: string };
const guard = [requireUser, requireWorkspace, requireProject] as const;

/**
 * Metrics: the project's metric layer (`metrics` rows, from the manifest) and each metric's
 * health in one environment, worked out on every read from that environment's `run_results`
 * (`lib/metricLayer.ts`). Nothing about health is stored, so it cannot disagree with Runs.
 */

/** `models` rows, as the graph that health and lineage walk. */
async function projectGraph(scope: Scope): Promise<Map<string, GraphNode>> {
  const rows = await getDb()
    .select({
      uniqueId: schema.models.uniqueId,
      name: schema.models.name,
      materialization: schema.models.materialization,
      upstream: schema.models.upstream,
    })
    .from(schema.models)
    .where(
      and(
        eq(schema.models.workspaceId, scope.workspaceId),
        eq(schema.models.projectId, scope.projectId),
      ),
    );
  const graph = new Map<string, GraphNode>();
  for (const r of rows) {
    if (!r.uniqueId) continue;
    const head = r.uniqueId.split(".")[0];
    const kind: NodeKind =
      head === "seed" || head === "snapshot" || head === "source" ? head : "model";
    graph.set(r.uniqueId, { ...r, kind });
  }
  return graph;
}

/** Every node a set of metrics reads, by name: their models and everything upstream. */
function namesUpstream(models: string[], graph: Map<string, GraphNode>): string[] {
  const out = new Set<string>();
  const queue = [...models];
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = graph.get(id);
    if (!node) continue;
    out.add(node.name);
    queue.push(...node.upstream);
  }
  return [...out];
}

const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString();

const BUILT = ["model", "seed", "snapshot"];
const HISTORY_RUNS = 14;

interface ResultRow {
  name: string;
  type: string;
  status: string;
  message: string;
  failures: number | null;
  number: number;
  at: Date | string;
}

/** What the environment's results said about each node and test, as of some run. */
interface Replay {
  states: Map<string, NodeState>;
  tests: Map<string, TestState>;
  /** Test name → the node it checks, from the project's tests. */
  testModel: Map<string, string>;
}

const runRef = (r: { number: number; at: Date | string }): MetricRunRef => ({
  id: publicRunId(r.number),
  number: r.number,
  at: iso(r.at),
});

/** Applies one result on top of what came before it. A skipped test did not run: it changes nothing. */
function apply(acc: Replay, r: ResultRow) {
  if (r.type === "test") {
    const model = acc.testModel.get(r.name);
    if (!model || r.status === "skipped") return;
    acc.tests.set(r.name, {
      name: r.name,
      model,
      status: r.status,
      failures: r.failures ?? 0,
      message: r.message,
    });
    return;
  }
  const run = runRef(r);
  const lastGood =
    r.status === "success" && BUILT.includes(r.type)
      ? run
      : (acc.states.get(r.name)?.lastGood ?? null);
  acc.states.set(r.name, { latest: { status: r.status, message: r.message, run }, lastGood });
}

const testsOf = (acc: Replay) =>
  [...acc.tests.values()].sort((a, b) => a.name.localeCompare(b.name));

/**
 * The latest results in the environment for these nodes and the tests on them, and each node's
 * latest success: everything, or only what happened before run `beforeRun`.
 */
async function environmentState(
  scope: Scope,
  environmentId: string,
  nodeNames: string[],
  beforeRun?: number,
): Promise<Replay> {
  const db = getDb();
  const acc: Replay = { states: new Map(), tests: new Map(), testModel: new Map() };
  if (nodeNames.length === 0) return acc;
  const testRows = await db
    .select({ name: schema.tests.name, model: schema.tests.model })
    .from(schema.tests)
    .where(
      and(
        eq(schema.tests.workspaceId, scope.workspaceId),
        eq(schema.tests.projectId, scope.projectId),
        inArray(schema.tests.model, nodeNames),
      ),
    );
  acc.testModel = new Map(testRows.map((t) => [t.name, t.model]));
  const rr = schema.runResults;
  const inEnvironment = and(
    resultsIn(scope, environmentId),
    beforeRun === undefined ? undefined : lt(schema.runs.number, beforeRun),
  );
  const [good, latest] = await Promise.all([
    db
      .selectDistinctOn([rr.type, rr.name], resultColumns)
      .from(rr)
      .innerJoin(schema.runs, eq(schema.runs.id, rr.runId))
      .where(
        and(
          inEnvironment,
          inArray(rr.name, nodeNames),
          inArray(rr.type, BUILT),
          eq(rr.status, "success"),
        ),
      )
      .orderBy(rr.type, rr.name, desc(schema.runs.number), desc(rr.step), desc(rr.createdAt)),
    db
      .selectDistinctOn([rr.type, rr.name], resultColumns)
      .from(rr)
      .innerJoin(schema.runs, eq(schema.runs.id, rr.runId))
      .where(
        and(
          inEnvironment,
          inArray(rr.name, [...nodeNames, ...acc.testModel.keys()]),
          not(and(eq(rr.type, "test"), eq(rr.status, "skipped")) ?? sql`false`),
        ),
      )
      .orderBy(rr.type, rr.name, desc(schema.runs.number), desc(rr.step), desc(rr.createdAt)),
  ]);
  // The last success first, then the latest result on top of it.
  for (const r of good) apply(acc, r);
  for (const r of latest) apply(acc, r);
  return acc;
}

const resultColumns = {
  name: schema.runResults.name,
  type: schema.runResults.type,
  status: schema.runResults.status,
  message: schema.runResults.message,
  failures: schema.runResults.failures,
  number: schema.runs.number,
  at: schema.runResults.createdAt,
};

function resultsIn(scope: Scope, environmentId: string) {
  return and(
    eq(schema.runResults.workspaceId, scope.workspaceId),
    eq(schema.runs.workspaceId, scope.workspaceId),
    eq(schema.runs.projectId, scope.projectId),
    eq(schema.runs.environmentId, environmentId),
  );
}

/**
 * Each metric's health after each of the environment's last finished runs, oldest first: the
 * results before the first of them, then every result up to each run, replayed in order.
 */
async function healthHistory(
  scope: Scope,
  env: { id: string; name: string },
  metrics: { name: string; models: string[] }[],
  graph: Map<string, GraphNode>,
): Promise<Map<string, MetricHistoryPoint[]>> {
  const out = new Map<string, MetricHistoryPoint[]>(metrics.map((m) => [m.name, []]));
  const nodeNames = namesUpstream(
    metrics.flatMap((m) => m.models),
    graph,
  );
  const db = getDb();
  const runs = (
    await db
      .select({ number: schema.runs.number })
      .from(schema.runs)
      .where(
        and(
          eq(schema.runs.workspaceId, scope.workspaceId),
          eq(schema.runs.projectId, scope.projectId),
          eq(schema.runs.environmentId, env.id),
          inArray(schema.runs.status, ["succeeded", "warning", "failed"]),
        ),
      )
      .orderBy(desc(schema.runs.number))
      .limit(HISTORY_RUNS)
  )
    .map((r) => r.number)
    .reverse();
  const first = runs[0];
  const last = runs.at(-1);
  if (first === undefined || last === undefined) return out;
  // A metric whose models left the graph reads nothing, and is broken after every run: keep the
  // runs, so its strip says so instead of "No runs".
  const acc = await environmentState(scope, env.id, nodeNames, first);
  const rr = schema.runResults;
  const rows =
    nodeNames.length === 0
      ? []
      : await db
          .select(resultColumns)
          .from(rr)
          .innerJoin(schema.runs, eq(schema.runs.id, rr.runId))
          .where(
            and(
              resultsIn(scope, env.id),
              gte(schema.runs.number, first),
              lte(schema.runs.number, last),
              inArray(rr.name, [...nodeNames, ...acc.testModel.keys()]),
            ),
          )
          .orderBy(schema.runs.number, rr.step, rr.createdAt);
  let i = 0;
  for (const run of runs) {
    for (; i < rows.length && (rows[i] as ResultRow).number <= run; i++)
      apply(acc, rows[i] as ResultRow);
    const tests = testsOf(acc);
    for (const m of metrics) {
      const { state } = metricHealth({
        models: m.models,
        graph,
        states: acc.states,
        tests,
        environment: env.name,
      });
      out.get(m.name)?.push({ run, state });
    }
  }
  return out;
}

/**
 * When each source upstream last loaded, as the environment's own latest freshness checks saw it.
 * The project's `sources` rows hold freshness written by the environments that contribute to
 * lineage, so only those environments fall back to them; any other environment shows only what it
 * checked itself.
 */
async function sourceLoads(
  scope: Scope,
  env: { id: string; contributesToLineage: boolean },
  names: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (names.length === 0) return out;
  const rr = schema.runResults;
  const [own, shared] = await Promise.all([
    getDb()
      .selectDistinctOn([rr.name], { name: rr.name, at: rr.maxLoadedAt })
      .from(rr)
      .innerJoin(schema.runs, eq(schema.runs.id, rr.runId))
      .where(
        and(
          resultsIn(scope, env.id),
          eq(rr.type, "source"),
          inArray(rr.name, names),
          isNotNull(rr.maxLoadedAt),
        ),
      )
      .orderBy(rr.name, desc(schema.runs.number), desc(rr.step), desc(rr.createdAt)),
    env.contributesToLineage
      ? getDb()
          .select({ name: schema.sources.name, at: schema.sources.lastLoadedAt })
          .from(schema.sources)
          .where(
            and(
              eq(schema.sources.workspaceId, scope.workspaceId),
              eq(schema.sources.projectId, scope.projectId),
              inArray(schema.sources.name, names),
            ),
          )
      : Promise.resolve([]),
  ]);
  for (const r of shared) if (r.at) out.set(r.name, iso(r.at));
  for (const r of own) if (r.at) out.set(r.name, iso(r.at));
  return out;
}

/** The scoped environment (`?env=`, production's slug `prod` by default). */
async function scopedEnvironment(scope: Scope, slug: string) {
  const [row] = await getDb()
    .select({
      id: schema.environments.id,
      slug: schema.environments.slug,
      contributesToLineage: schema.environments.contributesToLineage,
      name: schema.environments.name,
    })
    .from(schema.environments)
    .where(
      and(
        eq(schema.environments.workspaceId, scope.workspaceId),
        eq(schema.environments.projectId, scope.projectId),
        eq(schema.environments.slug, slug),
      ),
    )
    .limit(1);
  if (!row) throw notFound("Environment not found");
  return row;
}

export const metricRoutes = newRouter<Vars>()
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/metrics", {
      tags: ["metrics"],
      summary: "List the project's metrics with their health in an environment",
      guard,
      response: MetricList,
    }),
    async (c) => {
      const p = c.get("project");
      const scope = { workspaceId: p.workspaceId, projectId: p.id };
      const env = await scopedEnvironment(scope, c.req.query("env") ?? "prod");
      const db = getDb();
      const [rows, graph, [lastRun]] = await Promise.all([
        db
          .select()
          .from(schema.metrics)
          .where(
            and(eq(schema.metrics.workspaceId, p.workspaceId), eq(schema.metrics.projectId, p.id)),
          ),
        projectGraph(scope),
        db
          .select({ number: schema.runs.number })
          .from(schema.runs)
          .where(
            and(
              eq(schema.runs.workspaceId, p.workspaceId),
              eq(schema.runs.projectId, p.id),
              eq(schema.runs.environmentId, env.id),
              inArray(schema.runs.status, ["succeeded", "warning", "failed"]),
            ),
          )
          .orderBy(desc(schema.runs.number))
          .limit(1),
      ]);
      const [now, history] = await Promise.all([
        environmentState(
          scope,
          env.id,
          namesUpstream(
            rows.flatMap((m) => m.models),
            graph,
          ),
        ),
        healthHistory(scope, env, rows, graph),
      ]);
      const { states } = now;
      const tests = testsOf(now);
      const metrics = rows
        .map((m) => ({
          name: m.name,
          label: m.label,
          description: m.description,
          type: m.type,
          models: m.models.map((id) => graph.get(id)?.name ?? id.split(".").pop() ?? id),
          health: metricHealth({ models: m.models, graph, states, tests, environment: env.name }),
          history: history.get(m.name) ?? [],
        }))
        .sort(byHealth);
      const counts = Object.fromEntries(HEALTH_ORDER.map((s) => [s, 0])) as Record<
        MetricHealthState,
        number
      >;
      for (const m of metrics) counts[m.health.state] += 1;
      return c.json(
        MetricList.parse({
          environment: { slug: env.slug, name: env.name },
          lastRun: lastRun ? { id: publicRunId(lastRun.number), number: lastRun.number } : null,
          counts,
          metrics,
        }),
      );
    },
  )
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/metrics/:metric", {
      tags: ["metrics"],
      summary: "Get a metric's definition, health and lineage in an environment",
      guard,
      response: MetricDetail,
    }),
    async (c) => {
      const p = c.get("project");
      const scope = { workspaceId: p.workspaceId, projectId: p.id };
      const env = await scopedEnvironment(scope, c.req.query("env") ?? "prod");
      const [m] = await getDb()
        .select()
        .from(schema.metrics)
        .where(
          and(
            eq(schema.metrics.workspaceId, p.workspaceId),
            eq(schema.metrics.projectId, p.id),
            eq(schema.metrics.name, c.req.param("metric") ?? ""),
          ),
        )
        .limit(1);
      if (!m) throw notFound("Metric not found");
      const graph = await projectGraph(scope);
      const names = namesUpstream(m.models, graph);
      const [now, history, loads] = await Promise.all([
        environmentState(scope, env.id, names),
        healthHistory(scope, env, [m], graph),
        sourceLoads(
          scope,
          env,
          names.filter((n) => [...graph.values()].some((g) => g.name === n && g.kind === "source")),
        ),
      ]);
      const { states } = now;
      const tests = testsOf(now);
      return c.json(
        MetricDetail.parse({
          name: m.name,
          label: m.label,
          description: m.description,
          type: m.type,
          models: m.models.map((id) => graph.get(id)?.name ?? id.split(".").pop() ?? id),
          health: metricHealth({ models: m.models, graph, states, tests, environment: env.name }),
          history: history.get(m.name) ?? [],
          formula: m.formula,
          filter: m.filter,
          timeDimension: m.timeDimension,
          dimensions: m.dimensions,
          inputs: m.inputs,
          owner: m.owner,
          file: m.file,
          environment: { slug: env.slug, name: env.name },
          lineage: lineageSteps({ models: m.models, graph, states, tests, loads }),
        }),
      );
    },
  );
