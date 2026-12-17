/**
 * The SQL for a metric, with the health of what it reads. starfield compiles it
 * (`lib/metricCompiler.ts`) and never runs it: docs/design/query-metric.md says why.
 *
 * - `askMetricSql` answers an agent's `metric_sql`, over MCP (`routes/mcp.ts`) and plain HTTP
 *   (`routes/metricSql.ts`);
 * - `readPanelSql` answers a person, on the metric's panel in the console (`routes/metrics.ts`).
 */

import {
  agentGuidance,
  heldBackGuidance,
  isHeldBack,
  type MetricHealth,
  MetricPanelSql,
  type MetricPanelSqlQuery,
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
  environmentNamed,
  metricUrl,
  type ToolContext,
  ToolError,
} from "./agentTools";
import { artifactText } from "./artifacts";
import { notFound } from "./http";
import {
  type CompiledMetric,
  CompileRefused,
  type CompileRequest,
  CompilerUnavailable,
  compileMetric,
  dialectOf,
} from "./metricCompiler";
import { byHealth, type GraphNode, HEALTH_ORDER, metricHealth } from "./metricLayer";
import { scopedEnvironment } from "./metricReads";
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

/** There is no SQL for a request: the message says why to an agent, `reason` to the console. */
class NoSql extends Error {
  constructor(
    readonly reason: NonNullable<MetricPanelSql["missing"]>["reason"],
    message: string,
  ) {
    super(message);
  }
}
/** The project has no metrics by these names. */
class NoMetric extends Error {
  constructor(readonly names: string[]) {
    super(`No metric named ${and_(names.map((n) => `"${n}"`))}.`);
  }
}

/** What the database says about the request: everything needed before compiling it. */
async function readRequest(
  scope: Scope,
  environment: { slug: string; name: string },
  names: string[],
) {
  const [rows, rule, graph, where] = await Promise.all([
    getDb()
      .select({
        name: schema.metrics.name,
        label: schema.metrics.label,
        models: schema.metrics.models,
        timeDimension: schema.metrics.timeDimension,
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
  if (missing.length) throw new NoMetric(missing);
  if (!where) throw new NoSql("refused", `${environment.name} has no warehouse connection.`);
  const metrics = names.flatMap((n) => rows.filter((r) => r.name === n));
  const at = { id: where.id, name: environment.name };
  const ownModels = metrics.flatMap((m) => m.models);
  const [own, manifest] = await Promise.all([
    healthReader(scope, at, graph, ownModels),
    newestManifest(scope, where.id),
  ]);
  return { scope, environment, metrics, rule, graph, where, at, own, manifest };
}

/**
 * Compiles what was read, then reads the health of the tables the SQL turned out to join. Call it
 * outside `withTenant`: compiling can wait its turn for seconds, and a transaction open meanwhile
 * would hold a connection that other requests need. Throws `NoSql` when there is none to give.
 */
async function compileRead(
  read: Awaited<ReturnType<typeof readRequest>>,
  request: Omit<CompileRequest, "metrics">,
) {
  const { scope, environment, metrics, graph, where, at, own, manifest } = read;
  const dialect = dialectOf(where.warehouse);
  if (!dialect) throw new NoSql("refused", `starfield cannot write SQL for ${where.warehouse}.`);
  if (!where.contributes)
    throw new NoSql(
      "branches",
      `${environment.name} builds branches, not the project's agreed metrics. Ask for an environment such as prod.`,
    );
  if (!manifest)
    throw new NoSql(
      "no_build",
      `No finished run in ${environment.name} has stored its metric definitions yet. After the next build, ask again.`,
    );
  if (manifest.size > MAX_MANIFEST_BYTES)
    throw new NoSql(
      "refused",
      "This project's semantic manifest is too large for starfield to compile from.",
    );
  const { tables } = manifest;
  if (!tables)
    throw new NoSql(
      "refused",
      `starfield could not read the manifest of run #${manifest.run}, so it cannot say whether the tables behind this are good. It can after the next build.`,
    );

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
      request: { ...request, metrics: metrics.map((m) => m.name) },
    });
  } catch (e) {
    if (e instanceof CompileRefused) throw new NoSql("refused", e.message);
    if (!(e instanceof CompilerUnavailable)) throw e;
    console.error(`[metric-compiler] ${manifest.key}: ${e.message}`);
    throw new NoSql(
      "unavailable",
      "starfield could not write the SQL just now. Try again in a minute.",
    );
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
        throw new NoSql(
          "refused",
          `The project no longer has ${model.split(".")[2] ?? model}, which run #${manifest.run} in ${environment.name} built and this SQL reads, so starfield cannot say whether its data is good. It can after the next build in ${environment.name}.`,
        );
      if (!m.models.includes(model)) extra.push(model);
    }
    joined.set(m.name, extra);
  }
  const others = [...new Set([...joined.values()].flat())];
  const other = others.length
    ? await withTenant(scope.workspaceId, () => healthReader(scope, at, graph, others))
    : own;
  return {
    compiled: { ...compiled, run: manifest.run, unchecked: [...unchecked].sort() },
    tables,
    /** Models each metric's SQL reads beyond its own, and the health of any of them. */
    joined,
    other,
  };
}

/** Answers `metric_sql`. Each read is a tenant transaction of its own: call it outside `withTenant`. */
export async function askMetricSql(ctx: ToolContext, args: unknown): Promise<Answer> {
  const request = MetricSqlRequest.parse(args ?? {});
  const names = [...new Set(request.metrics)];
  const { project: p } = ctx;
  const scope = { workspaceId: p.workspaceId, projectId: p.id };
  const inTenant = <T>(fn: () => Promise<T>) => withTenant(p.workspaceId, fn);
  const environment = await inTenant(() => environmentNamed(p, request.environment));
  const said = `metric_sql ${names.join(", ")} in ${environment.name}`;
  /** A failure about these metrics: what to do, and the question it is recorded as. */
  const failure = (e: unknown) => {
    if (!(e instanceof NoSql) && !(e instanceof NoMetric)) return e;
    const none = e instanceof NoMetric;
    const message = none ? `${e.message} Call list_metrics for the names.` : e.message;
    return new ToolError(message, `${said}: ${message}`, {
      subject: names.join(", "),
      environment,
      outcome: none ? "no_metric" : "error",
      detail: message,
    });
  };

  const read = await inTenant(() => readRequest(scope, environment, names)).catch((e) => {
    throw failure(e);
  });
  const { metrics, rule, where, own } = read;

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

  const { environment: _, ...asked } = request;
  const { compiled, joined, other } = await compileRead(read, asked).catch((e) => {
    throw failure(e);
  });
  const after = new Map(
    metrics.map((m) => {
      const h = before.get(m.name) as MetricHealth;
      const extra = joined.get(m.name) ?? [];
      return [m.name, extra.length ? worse(h, other(extra)) : h];
    }),
  );
  return answer(after, compiled);
}

/**
 * A metric's SQL for its panel in the console. A person gets it whatever the metric's health, to
 * look into what is wrong, and is told when agents do not. Nothing is recorded: it is no agent's
 * question. Throws 404 for an unknown environment or metric. Call it outside `withTenant`.
 */
export async function readPanelSql(
  project: { id: string; workspaceId: string },
  name: string,
  query: MetricPanelSqlQuery,
): Promise<MetricPanelSql> {
  const scope = { workspaceId: project.workspaceId, projectId: project.id };
  try {
    const read = await withTenant(scope.workspaceId, async () =>
      readRequest(scope, await scopedEnvironment(scope, query.env), [name]),
    );
    const grain = query.grain === "total" ? undefined : query.grain;
    const { compiled, tables, joined, other } = await compileRead(read, {
      grain,
      dimensions: query.split ? [query.split] : [],
      // With one total there is no period to follow, and a row per day would be no summary.
      dimension_grain: grain ?? "month",
      filters: [],
      order: [],
    });
    const metric = read.metrics[0] as (typeof read.metrics)[number];
    const nameOf = (id: string) => read.graph.get(id)?.name ?? id.split(".")[2] ?? id;
    const own = read.own(metric.models);
    const ids = joined.get(name) ?? [];
    const extra = ids.map((id) => ({ name: nameOf(id), health: other([id]) })).sort(byHealth);
    // Judged as `askMetricSql` does, so that this says what agents get: by the metric's own state,
    // then by the worst of it and the tables it joins.
    const worst = ids.length ? worse(own, other(ids)) : own;
    const holds = (h: MetricHealth) => isHeldBack(read.rule, h.state);
    return MetricPanelSql.parse({
      sql: compiled.sql,
      missing: null,
      warehouse: read.where.warehouse,
      definedIn: { id: publicRunId(compiled.run), number: compiled.run },
      splits: splitsOf(metric, compiled.splits, (table) => tables[table], nameOf),
      alsoReads: extra
        .filter((x) => x.health.state !== "healthy")
        .map((x) => ({ model: x.name, health: x.health })),
      unchecked: compiled.unchecked,
      heldBack: holds(own)
        ? { state: own.state, model: null }
        : holds(worst)
          ? {
              state: worst.state,
              model: extra.find((x) => x.health.state === worst.state)?.name ?? null,
            }
          : null,
    });
  } catch (e) {
    if (e instanceof NoMetric) throw notFound("Metric not found");
    if (!(e instanceof NoSql)) throw e;
    const elsewhere =
      e.reason === "branches"
        ? await withTenant(scope.workspaceId, () => contributingEnvironments(scope))
        : [];
    return {
      sql: null,
      missing: { reason: e.reason, detail: e.message, elsewhere },
      warehouse: null,
      definedIn: null,
      splits: [],
      alsoReads: [],
      unchecked: [],
      heldBack: null,
    };
  }
}

/** The names of the environments that build the project's own models, oldest first. */
async function contributingEnvironments(scope: Scope): Promise<string[]> {
  const rows = await getDb()
    .select({ name: schema.environments.name })
    .from(schema.environments)
    .where(
      and(
        eq(schema.environments.workspaceId, scope.workspaceId),
        eq(schema.environments.projectId, scope.projectId),
        eq(schema.environments.contributesToLineage, true),
      ),
    )
    .orderBy(schema.environments.createdAt);
  return rows.map((r) => r.name);
}

/**
 * The columns to choose from, under their short names where those are enough to tell them apart.
 * The metric's own date is left out: "one row per" already splits by it.
 */
function splitsOf(
  metric: { models: string[]; timeDimension: string },
  splits: CompiledMetric["splits"],
  modelAt: (table: string) => string | undefined,
  nameOf: (id: string) => string,
): MetricPanelSql["splits"] {
  const short = (name: string) => name.split("__").at(-1) as string;
  const found = splits.map((s) => {
    const id = s.table ? modelAt(s.table) : undefined;
    return { ...s, id, model: id ? nameOf(id) : null, label: short(s.name) };
  });
  return found
    .filter(
      (s) => !(s.time && s.label === metric.timeDimension && metric.models.includes(s.id ?? "")),
    )
    .map(({ name, time, model, label }) => ({
      name,
      time,
      model,
      label: found.filter((o) => o.label === label && o.model === model).length > 1 ? name : label,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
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
