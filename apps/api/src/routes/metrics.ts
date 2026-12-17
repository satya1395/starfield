import {
  MetricDetail,
  type MetricHealthState,
  type MetricHistoryPoint,
  MetricList,
} from "@starfield/contracts";
import { and, desc, eq, gte, inArray, isNotNull, lte } from "drizzle-orm";
import { getDb, schema } from "../db";
import { type AppContext, requireProject, requireUser, requireWorkspace } from "../lib/context";
import { notFound } from "../lib/http";
import {
  byHealth,
  type GraphNode,
  HEALTH_ORDER,
  lineageSteps,
  metricHealth,
} from "../lib/metricLayer";
import {
  apply,
  environmentState,
  iso,
  namesUpstream,
  projectGraph,
  type ResultRow,
  resultColumns,
  resultsIn,
  type Scope,
  testsOf,
} from "../lib/metricState";
import { defineRoute, newRouter } from "../lib/openapi";
import { publicRunId } from "./mappers";

type Vars = AppContext["var"];
const guard = [requireUser, requireWorkspace, requireProject] as const;

/**
 * Metrics: the project's metric layer (`metrics` rows, from the manifest) and each metric's
 * health in one environment, worked out on every read from that environment's `run_results`
 * (`lib/metricLayer.ts`, read through `lib/metricState.ts`). Nothing about health is stored, so it cannot disagree with Runs.
 */

const HISTORY_RUNS = 14;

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
