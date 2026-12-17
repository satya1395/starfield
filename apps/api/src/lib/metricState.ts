/**
 * Reads what one environment's `run_results` say about the nodes and tests behind the project's
 * metrics, for `lib/metricLayer.ts` to turn into health. Shared by the Metrics routes and by alert
 * evaluation, so a metric alert and the Metrics page can never disagree.
 */

import type { MetricHealth, MetricRunRef, NodeKind } from "@starfield/contracts";
import { and, desc, eq, inArray, lt, not, sql } from "drizzle-orm";
import { getDb, schema } from "../db";
import { publicRunId } from "../routes/mappers";
import {
  ancestors,
  type GraphNode,
  HEALTH_ORDER,
  metricHealth,
  type NodeState,
  type TestState,
} from "./metricLayer";

/** The tenant and project every query here is filtered by, explicitly, on top of RLS. */
export type Scope = { workspaceId: string; projectId: string };

/** `models` rows, as the graph that health and lineage walk. */
export async function projectGraph(scope: Scope): Promise<Map<string, GraphNode>> {
  const rows = await getDb()
    .select({
      uniqueId: schema.models.uniqueId,
      name: schema.models.name,
      materialization: schema.models.materialization,
      upstream: schema.models.upstream,
      tables: schema.models.tables,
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
export function namesUpstream(models: string[], graph: Map<string, GraphNode>): string[] {
  return ancestors(models, graph).map((n) => n.name);
}

export const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString();

const BUILT = ["model", "seed", "snapshot"];

export interface ResultRow {
  name: string;
  type: string;
  status: string;
  message: string;
  failures: number | null;
  number: number;
  at: Date | string;
}

/** What the environment's results said about each node and test, as of some run. */
export interface Replay {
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
export function apply(acc: Replay, r: ResultRow) {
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

export const testsOf = (acc: Replay) =>
  [...acc.tests.values()].sort((a, b) => a.name.localeCompare(b.name));

export const resultColumns = {
  name: schema.runResults.name,
  type: schema.runResults.type,
  status: schema.runResults.status,
  message: schema.runResults.message,
  failures: schema.runResults.failures,
  number: schema.runs.number,
  at: schema.runResults.createdAt,
};

/** Results of the environment's runs; join `runs` on `run_results.run_id` to use it. */
export function resultsIn(scope: Scope, environmentId: string) {
  return and(
    eq(schema.runResults.workspaceId, scope.workspaceId),
    eq(schema.runs.workspaceId, scope.workspaceId),
    eq(schema.runs.projectId, scope.projectId),
    eq(schema.runs.environmentId, environmentId),
  );
}

const FINISHED = ["succeeded", "warning", "failed", "cancelled"] as const;

/**
 * The latest results in the environment for these nodes and the tests on them, and each node's
 * latest success: everything, or only what happened before run `beforeRun`; from every run, or
 * with `finishedOnly` from finished runs alone.
 */
export async function environmentState(
  scope: Scope,
  environmentId: string,
  nodeNames: string[],
  beforeRun?: number,
  finishedOnly = false,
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
    finishedOnly ? inArray(schema.runs.status, [...FINISHED]) : undefined,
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

/** One metric's health just before a run and just after it. */
export interface MetricHealthChange {
  name: string;
  label: string;
  before: MetricHealth;
  after: MetricHealth;
  /** The run had a result for a node the metric reads, or for a test on one. */
  touched: boolean;
  /** `after` is worse than `before`, in `HEALTH_ORDER`. */
  worse: boolean;
}

/**
 * Every metric's health in the environment before run `runNumber` and after it, replaying the
 * environment's results the way the Metrics page does. `ran` holds the names of the nodes and
 * tests the run reported.
 *
 * Only finished runs count, on both sides (the run itself has finished by the time it is
 * evaluated). A run still going may yet change what it reported, and when it finishes it is
 * evaluated on its own: counting it here could hide the change this run makes, so that neither
 * run's evaluation sends for it.
 */
export async function metricHealthAcross(
  scope: Scope,
  env: { id: string; name: string },
  runNumber: number,
  ran: Set<string>,
): Promise<MetricHealthChange[]> {
  const rows = await getDb()
    .select({
      name: schema.metrics.name,
      label: schema.metrics.label,
      models: schema.metrics.models,
    })
    .from(schema.metrics)
    .where(
      and(
        eq(schema.metrics.workspaceId, scope.workspaceId),
        eq(schema.metrics.projectId, scope.projectId),
      ),
    );
  if (rows.length === 0) return [];
  const graph = await projectGraph(scope);
  const names = namesUpstream(
    rows.flatMap((m) => m.models),
    graph,
  );
  const [before, after] = await Promise.all([
    environmentState(scope, env.id, names, runNumber, true),
    environmentState(scope, env.id, names, runNumber + 1, true),
  ]);
  const health = (acc: Replay, models: string[]) =>
    metricHealth({
      models,
      graph,
      states: acc.states,
      tests: testsOf(acc),
      environment: env.name,
    });
  const rank = (h: MetricHealth) => HEALTH_ORDER.indexOf(h.state);
  return rows.map((m) => {
    const chain = new Set(namesUpstream(m.models, graph));
    const touched = [...ran].some((n) => {
      if (chain.has(n)) return true;
      const model = after.testModel.get(n);
      return model !== undefined && chain.has(model);
    });
    const b = health(before, m.models);
    const a = health(after, m.models);
    return { name: m.name, label: m.label, before: b, after: a, touched, worse: rank(a) < rank(b) };
  });
}
