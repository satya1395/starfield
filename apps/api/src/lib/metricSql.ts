/**
 * `metric_sql`: the SQL for a metric, with its health, for an agent to run itself. starfield
 * compiles it (`lib/metricCompiler.ts`) and never runs it: docs/design/query-metric.md says why.
 * Served over MCP (`routes/mcp.ts`) and plain HTTP (`routes/metricSql.ts`).
 */

import {
  agentGuidance,
  heldBackGuidance,
  isHeldBack,
  type MetricHealth,
  type MetricSql,
  MetricSqlRequest,
} from "@starfield/contracts";
import { and, desc, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb, schema, withTenant } from "../db";
import { publicRunId } from "../routes/mappers";
import { readAgentRule } from "./agentReads";
import {
  type Answer,
  type Asked,
  environmentNamed,
  metricUrl,
  type ToolContext,
  ToolError,
} from "./agentTools";
import { artifactText } from "./artifacts";
import {
  type CompiledMetric,
  CompileRefused,
  CompilerUnavailable,
  compileMetric,
  dialectOf,
} from "./metricCompiler";
import { type GraphNode, HEALTH_ORDER, metricHealth } from "./metricLayer";
import { environmentState, namesUpstream, projectGraph, type Scope, testsOf } from "./metricState";

/** A larger semantic manifest is not compiled from: the compiler would not fit in memory. */
const MAX_MANIFEST_BYTES = 10 * 1024 * 1024;

const and_ = (names: string[]) =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The environment, its warehouse, and whether its runs define the project's metrics. */
async function target(scope: Scope, slug: string) {
  const [row] = await getDb()
    .select({
      id: schema.environments.id,
      contributes: schema.environments.contributesToLineage,
      warehouse: schema.connections.type,
    })
    .from(schema.environments)
    .innerJoin(schema.connections, eq(schema.connections.id, schema.environments.connectionId))
    .where(
      and(
        eq(schema.environments.workspaceId, scope.workspaceId),
        eq(schema.environments.projectId, scope.projectId),
        eq(schema.environments.slug, slug),
        eq(schema.connections.workspaceId, scope.workspaceId),
      ),
    )
    .limit(1);
  return row;
}

/**
 * The newest semantic manifest in the environment, from a finished run: while a run is going, its
 * manifest can describe columns it has not built yet. It names the environment's own tables, and
 * `tables` says which model builds each, as that same run saw it.
 */
async function newestManifest(scope: Scope, environmentId: string) {
  const manifest = alias(schema.artifacts, "manifest");
  const [row] = await getDb()
    .select({
      key: schema.artifacts.storageKey,
      size: schema.artifacts.size,
      run: schema.runs.number,
      tables: manifest.tables,
    })
    .from(schema.artifacts)
    .innerJoin(schema.runs, eq(schema.runs.id, schema.artifacts.runId))
    .leftJoin(
      manifest,
      and(
        eq(manifest.workspaceId, scope.workspaceId),
        eq(manifest.runId, schema.artifacts.runId),
        eq(manifest.name, "manifest.json"),
      ),
    )
    .where(
      and(
        eq(schema.artifacts.workspaceId, scope.workspaceId),
        eq(schema.artifacts.name, "semantic_manifest.json"),
        eq(schema.runs.workspaceId, scope.workspaceId),
        eq(schema.runs.projectId, scope.projectId),
        eq(schema.runs.environmentId, environmentId),
        inArray(schema.runs.status, ["succeeded", "warning", "failed", "cancelled"]),
      ),
    )
    .orderBy(desc(schema.runs.number))
    .limit(1);
  return row;
}

/** The health of any set of models in the environment, read as the Metrics page reads it. */
async function healthReader(
  scope: Scope,
  environment: { id: string; name: string },
  graph: Map<string, GraphNode>,
  models: string[],
) {
  const now = await environmentState(scope, environment.id, namesUpstream(models, graph));
  const tests = testsOf(now);
  return (of: string[]) =>
    metricHealth({ models: of, graph, states: now.states, tests, environment: environment.name });
}

/** The worse of a metric's own health and that of the other tables the SQL joins to it. */
function worse(own: MetricHealth, joined: MetricHealth): MetricHealth {
  const a = HEALTH_ORDER.indexOf(own.state);
  const b = HEALTH_ORDER.indexOf(joined.state);
  const older = (joined.trueUpTo?.number ?? Infinity) < (own.trueUpTo?.number ?? Infinity);
  return b < a || (a === b && older) ? { ...joined, lastBuild: own.lastBuild } : own;
}

/** What the database says about the request: everything needed before compiling it. */
async function readRequest(ctx: ToolContext, names: string[], environmentSlug: string) {
  const { project: p } = ctx;
  const scope = { workspaceId: p.workspaceId, projectId: p.id };
  const environment = await environmentNamed(p, environmentSlug);
  const said = `metric_sql ${names.join(", ")} in ${environment.name}`;
  /** A failure about these metrics: what to do, and the question it is recorded as. */
  const failure = (message: string, outcome: Asked["outcome"] = "error") =>
    new ToolError(message, `${said}: ${message}`, {
      subject: names.join(", "),
      environment,
      outcome,
      detail: message,
    });

  const [rows, rule, graph, where] = await Promise.all([
    getDb()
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
          inArray(schema.metrics.name, names),
        ),
      ),
    readAgentRule(scope),
    projectGraph(scope),
    target(scope, environment.slug),
  ]);
  const missing = names.filter((n) => !rows.some((r) => r.name === n));
  if (missing.length)
    throw failure(
      `No metric named ${and_(missing.map((m) => `"${m}"`))}. Call list_metrics for the names.`,
      "no_metric",
    );
  if (!where) throw failure(`${environment.name} has no warehouse connection.`);
  const metrics = names.flatMap((n) => rows.filter((r) => r.name === n));
  const at = { id: where.id, name: environment.name };
  const ownModels = metrics.flatMap((m) => m.models);
  const [own, manifest] = await Promise.all([
    healthReader(scope, at, graph, ownModels),
    newestManifest(scope, where.id),
  ]);
  return { environment, said, failure, metrics, rule, graph, where, at, own, manifest };
}

/**
 * Reads, compiles, then reads the health of the tables the SQL turned out to join. Each read is a
 * tenant transaction of its own: compiling can wait its turn for seconds, and a transaction open
 * meanwhile would hold a connection that other requests need. Call it outside `withTenant`.
 */
export async function askMetricSql(ctx: ToolContext, args: unknown): Promise<Answer> {
  const request = MetricSqlRequest.parse(args ?? {});
  const names = [...new Set(request.metrics)];
  const { project: p } = ctx;
  const scope = { workspaceId: p.workspaceId, projectId: p.id };
  const inTenant = <T>(fn: () => Promise<T>) => withTenant(p.workspaceId, fn);
  const { environment, said, failure, metrics, rule, graph, where, at, own, manifest } =
    await inTenant(() => readRequest(ctx, names, request.environment));

  const answer = (
    health: Map<string, MetricHealth>,
    compiled: (CompiledMetric & { run: number; unchecked: string[] }) | null,
  ): Answer => {
    const told = metrics.map((m) => {
      const h = health.get(m.name) as MetricHealth;
      return { ...m, h, held: isHeldBack(rule, h.state) };
    });
    const held = told.filter((m) => m.held);
    const sql = held.length ? null : (compiled?.sql ?? null);
    const value: MetricSql = {
      project: p.name,
      environment,
      metrics: told.map((m) => ({
        name: m.name,
        label: m.label,
        heldBack: m.held,
        health: {
          ...m.h,
          guidance: m.held ? heldBackGuidance(m.name, m.h.reason) : agentGuidance(m.h),
        },
        url: metricUrl(ctx, environment.slug, m.name),
      })),
      sql,
      warehouse: where.warehouse,
      dimensions: compiled?.dimensions ?? [],
      dates: compiled?.dates ?? { start: null, end: null },
      definedIn: compiled ? { id: publicRunId(compiled.run), number: compiled.run } : null,
      unchecked: compiled?.unchecked ?? [],
      instructions: sql
        ? instructions(request, where.warehouse, compiled as NonNullable<typeof compiled>)
        : `No SQL: starfield is holding ${and_(held.map((m) => m.name))} back. Tell your user why, and do not work out the figure another way.${
            held.length < told.length ? " Ask for the other metrics without it." : ""
          }`,
    };
    return {
      value,
      line: `${said}: ${told.map((m) => `${m.h.state}${m.held ? ", held back" : ""}`).join("; ")}`,
      asked: told.map((m) => ({
        metric: m.name,
        environment,
        outcome: m.h.state,
        warned: m.h.state !== "healthy",
        held: m.held,
        sql,
      })),
    };
  };

  // A metric that is held back gets its reason even when its SQL would not compile.
  const before = new Map(metrics.map((m) => [m.name, own(m.models)]));
  if ([...before.values()].some((h) => isHeldBack(rule, h.state))) return answer(before, null);

  const dialect = dialectOf(where.warehouse);
  if (!dialect) throw failure(`starfield cannot write SQL for ${where.warehouse}.`);
  if (!where.contributes)
    throw failure(
      `${environment.name} builds branches, not the project's agreed metrics. Ask for an environment such as prod.`,
    );
  if (!manifest)
    throw failure(
      `No finished run in ${environment.name} has stored its metric definitions yet. After the next build, ask again.`,
    );
  if (manifest.size > MAX_MANIFEST_BYTES)
    throw failure("This project's semantic manifest is too large for starfield to compile from.");
  const { tables } = manifest;
  if (!tables)
    throw failure(
      `starfield could not read the manifest of run #${manifest.run}, so it cannot say whether the tables behind this are good. After the next build, ask again.`,
    );

  const { environment: _, ...asked } = request;
  let compiled: CompiledMetric;
  try {
    compiled = await compileMetric({
      key: manifest.key,
      manifest: async () => {
        const text = await artifactText(manifest.key);
        if (text === null) throw new CompilerUnavailable(`${manifest.key} is not in the store`);
        return text;
      },
      dialect,
      request: { ...asked, metrics: names },
    });
  } catch (e) {
    if (e instanceof CompileRefused) throw failure(e.message);
    if (!(e instanceof CompilerUnavailable)) throw e;
    console.error(`[metric-compiler] ${p.slug} run ${manifest.run}: ${e.message}`);
    throw failure("starfield could not write the SQL just now. Try again in a minute.");
  }

  // Grouping or filtering by another model's dimension joins that model, and some metrics read
  // the time spine: the answer is only as good as those tables too.
  const unchecked = new Set<string>();
  const joined = new Map<string, string[]>();
  for (const m of metrics) {
    const extra: string[] = [];
    for (const table of compiled.reads[m.name] ?? []) {
      const model = tables[table];
      if (!model) {
        unchecked.add(table);
        continue;
      }
      // A newer manifest, of a run still going or of another environment, has renamed or removed
      // the model. What it was built from went with it, so a failure behind it would go unseen.
      if (!graph.has(model))
        throw failure(
          `The project no longer has ${model.split(".")[2] ?? model}, which run #${manifest.run} in ${environment.name} built and this SQL reads, so starfield cannot say whether its data is good. After the next build in ${environment.name}, ask again.`,
        );
      if (!m.models.includes(model)) extra.push(model);
    }
    joined.set(m.name, extra);
  }
  const others = [...new Set([...joined.values()].flat())];
  const other = others.length ? await inTenant(() => healthReader(scope, at, graph, others)) : own;
  const after = new Map(
    metrics.map((m) => {
      const h = before.get(m.name) as MetricHealth;
      const extra = joined.get(m.name) ?? [];
      return [m.name, extra.length ? worse(h, other(extra)) : h];
    }),
  );
  return answer(after, { ...compiled, run: manifest.run, unchecked: [...unchecked].sort() });
}

/** What to do with the SQL, and anything about this request that is not what was asked for. */
function instructions(
  asked: MetricSqlRequest,
  warehouse: string,
  compiled: CompiledMetric & { unchecked: string[] },
): string {
  const { dates, unchecked } = compiled;
  const widened =
    (asked.start && dates.start && asked.start !== dates.start) ||
    (asked.end && dates.end && asked.end !== dates.end);
  return [
    `starfield has not run this SQL. Run it as it is in the project's ${warehouse}, with your own access, and give each metric's health with the number.`,
    widened
      ? `It counts whole periods, so it covers ${[dates.start, dates.end].filter(Boolean).join(" to ")}, not the dates you asked for: say so.`
      : "",
    unchecked.length
      ? `starfield has no build of ${and_(unchecked)} on record, so the health does not cover it: say so.`
      : "",
    "If you cannot reach the warehouse, give your user the SQL and the health, and no number.",
  ]
    .filter(Boolean)
    .join(" ");
}
