import {
  MetricDetail,
  type MetricHealthState,
  MetricList,
  type MetricRunRef,
  type NodeKind,
} from "@starfield/contracts";
import { and, desc, eq, inArray, not, sql } from "drizzle-orm";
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

/**
 * Latest results in the environment for these nodes and the tests on them, and each node's latest
 * success. A skipped test did not run, so it leaves the result before it in place, as on Tests.
 */
async function environmentState(
  scope: Scope,
  environmentId: string,
  nodeNames: string[],
): Promise<{ states: Map<string, NodeState>; tests: TestState[] }> {
  const db = getDb();
  const states = new Map<string, NodeState>();
  if (nodeNames.length === 0) return { states, tests: [] };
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
  const testModel = new Map(testRows.map((t) => [t.name, t.model]));
  const rr = schema.runResults;
  const inEnvironment = and(
    eq(rr.workspaceId, scope.workspaceId),
    eq(schema.runs.workspaceId, scope.workspaceId),
    eq(schema.runs.projectId, scope.projectId),
    eq(schema.runs.environmentId, environmentId),
  );
  const columns = {
    name: rr.name,
    type: rr.type,
    status: rr.status,
    message: rr.message,
    failures: rr.failures,
    number: schema.runs.number,
    at: rr.createdAt,
  };
  const [latest, good] = await Promise.all([
    db
      .selectDistinctOn([rr.type, rr.name], columns)
      .from(rr)
      .innerJoin(schema.runs, eq(schema.runs.id, rr.runId))
      .where(
        and(
          inEnvironment,
          inArray(rr.name, [...nodeNames, ...testModel.keys()]),
          not(and(eq(rr.type, "test"), eq(rr.status, "skipped")) ?? sql`false`),
        ),
      )
      .orderBy(rr.type, rr.name, desc(schema.runs.number), desc(rr.step), desc(rr.createdAt)),
    db
      .selectDistinctOn([rr.type, rr.name], columns)
      .from(rr)
      .innerJoin(schema.runs, eq(schema.runs.id, rr.runId))
      .where(
        and(
          inEnvironment,
          inArray(rr.name, nodeNames),
          inArray(rr.type, ["model", "seed", "snapshot"]),
          eq(rr.status, "success"),
        ),
      )
      .orderBy(rr.type, rr.name, desc(schema.runs.number), desc(rr.step), desc(rr.createdAt)),
  ]);
  const ref = (r: { number: number; at: Date | string }): MetricRunRef => ({
    id: publicRunId(r.number),
    number: r.number,
    at: iso(r.at),
  });
  const tests: TestState[] = [];
  for (const r of latest) {
    if (r.type === "test") {
      const model = testModel.get(r.name);
      if (model)
        tests.push({
          name: r.name,
          model,
          status: r.status,
          failures: r.failures ?? 0,
          message: r.message,
        });
      continue;
    }
    states.set(r.name, {
      latest: { status: r.status, message: r.message, run: ref(r) },
      lastGood: null,
    });
  }
  for (const r of good) {
    const state = states.get(r.name) ?? { latest: null, lastGood: null };
    state.lastGood = ref(r);
    states.set(r.name, state);
  }
  tests.sort((a, b) => a.name.localeCompare(b.name));
  return { states, tests };
}

/** The scoped environment (`?env=`, production's slug `prod` by default). */
async function scopedEnvironment(scope: Scope, slug: string) {
  const [row] = await getDb()
    .select({
      id: schema.environments.id,
      slug: schema.environments.slug,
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
      const { states, tests } = await environmentState(
        scope,
        env.id,
        namesUpstream(
          rows.flatMap((m) => m.models),
          graph,
        ),
      );
      const metrics = rows
        .map((m) => ({
          name: m.name,
          label: m.label,
          description: m.description,
          type: m.type,
          models: m.models.map((id) => graph.get(id)?.name ?? id.split(".").pop() ?? id),
          health: metricHealth({ models: m.models, graph, states, tests, environment: env.name }),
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
      const { states, tests } = await environmentState(
        scope,
        env.id,
        namesUpstream(m.models, graph),
      );
      return c.json(
        MetricDetail.parse({
          name: m.name,
          label: m.label,
          description: m.description,
          type: m.type,
          models: m.models.map((id) => graph.get(id)?.name ?? id.split(".").pop() ?? id),
          health: metricHealth({ models: m.models, graph, states, tests, environment: env.name }),
          formula: m.formula,
          filter: m.filter,
          timeDimension: m.timeDimension,
          dimensions: m.dimensions,
          inputs: m.inputs,
          owner: m.owner,
          file: m.file,
          environment: { slug: env.slug, name: env.name },
          lineage: lineageSteps({ models: m.models, graph, states, tests }),
        }),
      );
    },
  );
