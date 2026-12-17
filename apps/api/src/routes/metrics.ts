import {
  isHeldBack,
  MetricDetail,
  MetricList,
  MetricPanelSql,
  MetricPanelSqlQuery,
} from "@starfield/contracts";
import { readAgentRule, readMetricAgentDetail, readMetricAgents } from "../lib/agentReads";
import {
  type AppContext,
  requireProject,
  requireProjectUnscoped,
  requireUser,
  requireWorkspace,
} from "../lib/context";
import { notFound } from "../lib/http";
import { readMetricDetail, readMetricList } from "../lib/metricReads";
import { readPanelSql } from "../lib/metricSql";
import { defineRoute, newRouter } from "../lib/openapi";

type Vars = AppContext["var"];
const guard = [requireUser, requireWorkspace, requireProject] as const;

/**
 * Metrics: the project's metric layer and each metric's health in one environment (`?env=`,
 * production's slug `prod` by default). The reads live in `lib/metricReads.ts`, shared with the
 * MCP server.
 */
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
      const envSlug = c.req.query("env") ?? "prod";
      const list = await readMetricList(scope, envSlug);
      // The page also shows how often agents asked for each metric, and which are held back.
      const [agents, agentRule] = await Promise.all([
        readMetricAgents(scope, list.environment.slug),
        readAgentRule(scope),
      ]);
      return c.json({ ...list, agents, agentRule });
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
      const detail = await readMetricDetail(
        scope,
        c.req.query("env") ?? "prod",
        c.req.param("metric") ?? "",
      );
      if (!detail) throw notFound("Metric not found");
      const rule = await readAgentRule(scope);
      const agents = await readMetricAgentDetail(
        scope,
        detail.environment.slug,
        detail.name,
        isHeldBack(rule, detail.health.state),
      );
      return c.json({ ...detail, agents });
    },
  )
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/metrics/:metric/sql", {
      tags: ["metrics"],
      summary: "Compile a metric to SQL for its page: rows per period, and one column to split by",
      // It waits for the compiler, so it holds no transaction: `readPanelSql` opens its own.
      guard: [requireUser, requireProjectUnscoped],
      query: MetricPanelSqlQuery,
      response: MetricPanelSql,
    }),
    async (c) =>
      c.json(
        await readPanelSql(
          c.get("project"),
          c.req.param("metric") ?? "",
          MetricPanelSqlQuery.parse(c.req.query()),
        ),
      ),
  );
