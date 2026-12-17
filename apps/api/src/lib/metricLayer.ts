/**
 * The project's metric layer: dbt's semantic layer, read from `manifest.json`, and the health of
 * each metric in an environment.
 *
 * Definitions come from the manifest's `semantic_models` and `metrics`, like `lib/manifest.ts`
 * reads models: tolerant, so a field a dbt version leaves out is never fatal.
 *
 * Health is never stored. It is read from the latest results, in one environment, of the models a
 * metric is built on and every model upstream of them, plus the tests on those models. The worst
 * state counts:
 *
 * - broken: a model it is built on is missing, has never built successfully, or does not compile;
 * - old_data: a model it needs failed or was skipped in its latest run, so the warehouse still
 *   holds an earlier build and the metric is only true up to that build;
 * - failed_test: everything built, but an error-level test on one of those models failed, so the
 *   number is current but includes the rows the test flagged;
 * - test_warning: everything built, and a warn-level test warned;
 * - healthy: everything built and every test passed.
 */

import type {
  MetricHealth,
  MetricHealthState,
  MetricLineageStep,
  MetricRunRef,
  NodeKind,
  NodeStatus,
} from "@starfield/contracts";
import { and, eq, notInArray, sql } from "drizzle-orm";

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

export interface ParsedMetric {
  name: string;
  uniqueId: string;
  label: string;
  description: string;
  type: string;
  formula: string;
  filter: string;
  timeDimension: string;
  dimensions: string[];
  /** `unique_id`s of the models it is built on. */
  models: string[];
  inputs: string[];
  owner: string;
  file: string;
}

type Json = Record<string, unknown>;

const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const obj = (v: unknown): Json =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strings = (v: unknown): string[] => arr(v).filter((x): x is string => typeof x === "string");

interface SemanticModel {
  model: string;
  defaultTime: string;
  dimensions: string[];
  measures: Map<string, { agg: string; expr: string; time: string }>;
}

/** `sum` of `amount` → `sum(amount)`, in the words SQL would use. */
function aggregate(agg: string, expr: string): string {
  if (agg === "count_distinct") return `count(distinct ${expr})`;
  if (agg === "average") return `avg(${expr})`;
  return `${agg || "agg"}(${expr})`;
}

/** Owner from `config.meta.owner`, `meta.owner`, or the `group` the metric belongs to. */
function ownerOf(node: Json): string {
  return str(obj(obj(node.config).meta).owner) || str(obj(node.meta).owner) || str(node.group);
}

/**
 * The tables the project's metrics can read, by full name, with the model that builds each: one per
 * semantic model, and the time spines (marked in their config, or by dbt's older fixed name).
 */
export function semanticTables(manifestJson: unknown): Record<string, string> {
  const manifest = obj(manifestJson);
  const tables: Record<string, string> = {};
  for (const [uniqueId, value] of Object.entries(obj(manifest.nodes))) {
    const node = obj(value);
    const spine = node.time_spine || str(node.name) === "metricflow_time_spine";
    if (spine && str(node.relation_name)) tables[str(node.relation_name)] = uniqueId;
  }
  for (const value of Object.values(obj(manifest.semantic_models))) {
    const sm = obj(value);
    const table = str(obj(sm.node_relation).relation_name);
    const model = strings(obj(sm.depends_on).nodes).find((n) => !n.startsWith("source."));
    if (table && model) tables[table] = model;
  }
  return tables;
}

/** Reads the semantic models and metrics of a manifest. A manifest without them has no metrics. */
export function parseMetrics(manifestJson: unknown): ParsedMetric[] {
  const manifest = obj(manifestJson);
  const semantic = new Map<string, SemanticModel>();
  const measureHome = new Map<string, string>();
  for (const [uniqueId, value] of Object.entries(obj(manifest.semantic_models))) {
    const sm = obj(value);
    const measures = new Map<string, { agg: string; expr: string; time: string }>();
    for (const raw of arr(sm.measures)) {
      const m = obj(raw);
      const name = str(m.name);
      if (!name) continue;
      measures.set(name, {
        agg: str(m.agg),
        expr: str(m.expr) || name,
        time: str(m.agg_time_dimension),
      });
      measureHome.set(name, uniqueId);
    }
    semantic.set(uniqueId, {
      model: strings(obj(sm.depends_on).nodes).find((n) => n.startsWith("model.")) ?? "",
      defaultTime: str(obj(sm.defaults).agg_time_dimension),
      dimensions: arr(sm.dimensions)
        .map(obj)
        .filter((d) => str(d.type) === "categorical")
        .map((d) => str(d.name))
        .filter(Boolean),
      measures,
    });
  }

  const rawMetrics = new Map<string, Json>();
  for (const [uniqueId, value] of Object.entries(obj(manifest.metrics))) {
    const m = obj(value);
    rawMetrics.set(uniqueId, { ...m, unique_id: str(m.unique_id) || uniqueId });
  }

  /** The semantic models a metric reads, through the metrics it is computed from. */
  const sources = (uniqueId: string, seen = new Set<string>()): string[] => {
    if (seen.has(uniqueId)) return [];
    seen.add(uniqueId);
    const m = rawMetrics.get(uniqueId);
    if (!m) return [];
    const out: string[] = [];
    for (const dep of strings(obj(m.depends_on).nodes)) {
      if (dep.startsWith("semantic_model.")) out.push(dep);
      else if (dep.startsWith("metric.")) out.push(...sources(dep, seen));
    }
    return [...new Set(out)];
  };

  /** The measure a simple or cumulative metric aggregates, as a formula, and its time dimension. */
  const measureOf = (params: Json): { formula: string; time: string } => {
    const name = str(obj(params.measure).name) || str(params.measure);
    const home = semantic.get(measureHome.get(name) ?? "");
    const measure = home?.measures.get(name);
    if (!measure) return { formula: name, time: home?.defaultTime ?? "" };
    return {
      formula: aggregate(measure.agg, measure.expr),
      time: measure.time || home?.defaultTime || "",
    };
  };

  const parsed: ParsedMetric[] = [];
  for (const [uniqueId, m] of rawMetrics) {
    const name = str(m.name);
    if (!name) continue;
    const type = str(m.type, "simple");
    const params = obj(m.type_params);
    const reads = sources(uniqueId)
      .map((id) => semantic.get(id))
      .filter((x): x is SemanticModel => Boolean(x));
    let formula = "";
    let inputs: string[] = [];
    let time = "";
    if (type === "ratio") {
      const num = str(obj(params.numerator).name) || str(params.numerator);
      const den = str(obj(params.denominator).name) || str(params.denominator);
      formula = `${num} / ${den}`;
      inputs = [num, den].filter(Boolean);
    } else if (type === "derived") {
      formula = str(params.expr);
      inputs = arr(params.metrics)
        .map((x) => str(obj(x).name))
        .filter(Boolean);
    } else if (type === "conversion") {
      const conv = obj(params.conversion_type_params);
      formula = `conversion from ${str(obj(conv.base_measure).name)} to ${str(obj(conv.conversion_measure).name)}`;
    } else {
      const measure = measureOf(params);
      time = measure.time;
      const window = str(obj(obj(params.cumulative_type_params).window).granularity);
      formula = type === "cumulative" ? `cumulative ${measure.formula}` : measure.formula;
      if (type === "cumulative" && window) formula += ` over a ${window} window`;
    }
    parsed.push({
      name,
      uniqueId: str(m.unique_id),
      label: str(m.label) || name,
      description: str(m.description),
      type,
      formula,
      filter: arr(obj(m.filter).where_filters)
        .map((w) => str(obj(w).where_sql_template))
        .filter(Boolean)
        .join(" and "),
      timeDimension: time || reads.find((r) => r.defaultTime)?.defaultTime || "",
      dimensions: [...new Set(reads.flatMap((r) => r.dimensions))].sort(),
      models: [...new Set(reads.map((r) => r.model).filter(Boolean))].sort(),
      inputs,
      owner: ownerOf(m),
      file: str(m.original_file_path),
    });
  }
  return parsed.sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// Ingestion
// ---------------------------------------------------------------------------

/**
 * Writes parsed metrics into `metrics`, inside the caller's tenant scope. Like models, rows are
 * deleted only for an authoritative (production) manifest: it is the project's shape.
 */
export async function ingestMetrics(opts: {
  workspaceId: string;
  projectId: string;
  metrics: ParsedMetric[];
  authoritative: boolean;
}): Promise<{ upserted: number; removed: number }> {
  const { getDb, schema } = await import("../db");
  const db = getDb();
  const now = new Date();
  let removed = 0;
  if (opts.authoritative) {
    const names = opts.metrics.map((m) => m.name);
    const gone = await db
      .delete(schema.metrics)
      .where(
        and(
          eq(schema.metrics.workspaceId, opts.workspaceId),
          eq(schema.metrics.projectId, opts.projectId),
          names.length ? notInArray(schema.metrics.name, names) : undefined,
        ),
      )
      .returning({ id: schema.metrics.id });
    removed = gone.length;
  }
  if (opts.metrics.length === 0) return { upserted: 0, removed };
  const excluded = (column: string) => sql.raw(`excluded."${column}"`);
  await db
    .insert(schema.metrics)
    .values(
      opts.metrics.map((m) => ({
        workspaceId: opts.workspaceId,
        projectId: opts.projectId,
        ...m,
        updatedAt: now,
      })),
    )
    .onConflictDoUpdate({
      target: [schema.metrics.projectId, schema.metrics.name],
      set: {
        uniqueId: excluded("unique_id"),
        label: excluded("label"),
        description: excluded("description"),
        type: excluded("type"),
        formula: excluded("formula"),
        filter: excluded("filter"),
        timeDimension: excluded("time_dimension"),
        dimensions: excluded("dimensions"),
        models: excluded("models"),
        inputs: excluded("inputs"),
        owner: excluded("owner"),
        file: excluded("file"),
        updatedAt: now,
      },
    });
  return { upserted: opts.metrics.length, removed };
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

/** A node of the project's graph, as `models` stores it. */
export interface GraphNode {
  uniqueId: string;
  name: string;
  kind: NodeKind;
  materialization: string;
  upstream: string[];
}

/** A node's latest result in the environment, and its latest successful one. */
export interface NodeState {
  latest: { status: string; message: string; run: MetricRunRef } | null;
  lastGood: MetricRunRef | null;
}

/** A test's latest result in the environment (a skipped test leaves the one before it). */
export interface TestState {
  name: string;
  /** Name of the node it checks. */
  model: string;
  /** dbt's word: pass, warn, fail or error. */
  status: string;
  failures: number;
  message: string;
}

export const HEALTH_ORDER: MetricHealthState[] = [
  "broken",
  "old_data",
  "failed_test",
  "test_warning",
  "healthy",
];

const BUILT = new Set(["model", "seed", "snapshot"]);
const failed = (status: string) => status === "fail" || status === "error";
const firstLine = (message: string) =>
  message
    .split("\n")
    .find((l) => l.trim())
    ?.trim() ?? "";
const rowsWord = (n: number) => `${n} ${n === 1 ? "row" : "rows"}`;

/** Every node upstream of `start`, `start` included, by `unique_id`. */
export function ancestors(start: string[], graph: Map<string, GraphNode>): GraphNode[] {
  const out = new Map<string, GraphNode>();
  const queue = [...start];
  while (queue.length) {
    const id = queue.shift() as string;
    if (out.has(id)) continue;
    const node = graph.get(id);
    if (!node) continue;
    out.set(id, node);
    queue.push(...node.upstream);
  }
  return [...out.values()];
}

function testReason(test: TestState): string {
  if (test.failures > 0) {
    const verb = test.status === "warn" ? "warned on" : "failed on";
    return `${test.name} ${verb} ${rowsWord(test.failures)}`;
  }
  const detail = firstLine(test.message);
  return `${test.name} ${test.status === "warn" ? "warned" : "failed"}${detail ? `: ${detail}` : ""}`;
}

/**
 * The health of one metric. `environment` is the name used in reasons ("has never built
 * successfully in Production").
 */
export function metricHealth(opts: {
  models: string[];
  graph: Map<string, GraphNode>;
  states: Map<string, NodeState>;
  tests: TestState[];
  environment: string;
}): MetricHealth {
  const { graph, states } = opts;
  const own = opts.models.map((id) => graph.get(id));
  const lastBuild =
    own
      .map((n) => (n ? states.get(n.name)?.latest?.run : undefined))
      .filter((r): r is MetricRunRef => Boolean(r))
      .sort((a, b) => b.number - a.number)[0] ?? null;
  const result = (
    state: MetricHealthState,
    reason: string | null,
    trueUpTo: MetricRunRef | null = null,
  ): MetricHealth => ({ state, reason, lastBuild, trueUpTo });

  if (opts.models.length === 0) return result("broken", "It is not built on any model.");
  const missing = opts.models.find((id) => !graph.has(id));
  if (missing) return result("broken", `${missing.split(".").pop()} is not in the project.`);
  for (const node of own as GraphNode[]) {
    const state = states.get(node.name);
    if (!state?.lastGood)
      return result("broken", `${node.name} has never built successfully in ${opts.environment}.`);
    if (
      state.latest?.status === "error" &&
      /^compilation error/i.test(firstLine(state.latest.message))
    )
      return result("broken", `${node.name} does not compile.`);
  }

  const chain = ancestors(opts.models, graph).filter((n) => BUILT.has(n.kind));
  const names = new Set(chain.map((n) => n.name));
  const tests = opts.tests.filter((t) => names.has(t.model));
  const failing = tests.filter((t) => failed(t.status));

  const stale = chain.filter((n) => {
    const status = states.get(n.name)?.latest?.status;
    return status === "error" || status === "skipped";
  });
  if (stale.length) {
    // The metric's own table is no newer than its own last good build, even when only a model
    // upstream of it failed: a run may have rebuilt that model without rebuilding this one.
    const trueUpTo =
      [...stale, ...(own as GraphNode[])]
        .map((n) => states.get(n.name)?.lastGood)
        .filter((r): r is MetricRunRef => Boolean(r))
        .sort((a, b) => a.number - b.number)[0] ?? null;
    const first = stale[0] as GraphNode;
    const latest = states.get(first.name)?.latest;
    const cause = failing[0]
      ? testReason(failing[0])
      : latest?.status === "error"
        ? `${first.name} failed${firstLine(latest.message) ? `: ${firstLine(latest.message)}` : ""}`
        : `${first.name} was skipped in run #${latest?.run.number}`;
    return result("old_data", `${cause}.`, trueUpTo);
  }
  if (failing[0]) return result("failed_test", `${testReason(failing[0])}.`);
  const warning = tests.find((t) => t.status === "warn");
  if (warning) return result("test_warning", `${testReason(warning)}.`);
  return result("healthy", null);
}

const STATUS: Record<string, NodeStatus> = {
  success: "ok",
  pass: "ok",
  warn: "warn",
  skipped: "skipped",
  fail: "fail",
  error: "fail",
};

/** Sources first, the metric's own models last: each step after everything it reads. */
export function lineageSteps(opts: {
  models: string[];
  graph: Map<string, GraphNode>;
  states: Map<string, NodeState>;
  tests: TestState[];
  /** Source name → when it last loaded (ISO). */
  loads?: Map<string, string>;
}): MetricLineageStep[] {
  const chain = ancestors(opts.models, opts.graph);
  const inChain = new Set(chain.map((n) => n.uniqueId));
  const depth = new Map<string, number>();
  const depthOf = (id: string, path = new Set<string>()): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (path.has(id)) return 0;
    path.add(id);
    const parents = (opts.graph.get(id)?.upstream ?? []).filter((p) => inChain.has(p));
    const d = parents.length ? Math.max(...parents.map((p) => depthOf(p, path))) + 1 : 0;
    depth.set(id, d);
    return d;
  };
  return chain
    .map((n) => ({ n, d: depthOf(n.uniqueId) }))
    .sort((a, b) => a.d - b.d || a.n.name.localeCompare(b.n.name))
    .map(({ n }) => {
      const latest = opts.states.get(n.name)?.latest ?? null;
      const tests = opts.tests.filter((t) => t.model === n.name);
      return {
        name: n.name,
        kind: n.kind,
        materialization: n.materialization,
        status: latest ? (STATUS[latest.status] ?? "unknown") : "unknown",
        at: latest?.run.at ?? null,
        loadedAt: n.kind === "source" ? (opts.loads?.get(n.name) ?? null) : null,
        tests: {
          passed: tests.filter((t) => t.status === "pass").length,
          warned: tests.filter((t) => t.status === "warn").length,
          failed: tests.filter((t) => failed(t.status)).length,
        },
        problems: tests
          .filter((t) => t.status !== "pass")
          .map((t) => ({
            test: t.name,
            status: (STATUS[t.status] ?? "unknown") as NodeStatus,
            rows: t.failures,
          })),
      };
    });
}

/** Worst state first, then by name. */
export function byHealth<T extends { name: string; health: MetricHealth }>(a: T, b: T): number {
  return (
    HEALTH_ORDER.indexOf(a.health.state) - HEALTH_ORDER.indexOf(b.health.state) ||
    a.name.localeCompare(b.name)
  );
}
