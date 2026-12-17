import { MetricDetail, MetricList } from "@starfield/contracts";
import { type AppContext, requireProject, requireUser, requireWorkspace } from "../lib/context";
import { notFound } from "../lib/http";
import { readMetricDetail, readMetricList } from "../lib/metricReads";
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
      return c.json(await readMetricList(scope, c.req.query("env") ?? "prod"));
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
      return c.json(detail);
    },
  );
