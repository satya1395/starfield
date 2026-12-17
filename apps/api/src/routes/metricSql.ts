import { MetricSql } from "@starfield/contracts";
import { z } from "zod";
import { countCall } from "../lib/agentLimit";
import { recordAgentCall } from "../lib/agentLog";
import { ToolError } from "../lib/agentTools";
import { requireApiToken, type TokenVars } from "../lib/apiTokens";
import { askMetricSql } from "../lib/metricSql";
import { defineRoute, newRouter } from "../lib/openapi";

/** `metric_sql` for a program that does not speak MCP: the same token, answer and log. */
export const metricSqlRoutes = newRouter<TokenVars>().openapi(
  defineRoute("post", "/api/metrics/sql", {
    tags: ["metrics"],
    summary: "Compile metrics to SQL, with their health, using a project API token",
    guard: requireApiToken("metrics:read", (c, r) => c.json({ message: r.message }, r.status)),
    // `body` is left unset: a refused request is recorded like an answered one.
    response: MetricSql,
  }),
  async (c) => {
    const over = await countCall(c.var, "API", "metric_sql");
    if (over)
      return c.json({ message: over.message }, 429, {
        "Retry-After": String(over.retryAfterSeconds),
      });
    const by = { token: c.get("token"), project: c.get("project") };
    const record = (text: string, asked: Parameters<typeof recordAgentCall>[4]) =>
      recordAgentCall(by, "API", "metric_sql", text, asked);
    const refused = async (message: string, e?: ToolError) => {
      await record(
        e?.line ?? `metric_sql: ${message}`,
        e?.asked ?? { outcome: "error", detail: message },
      );
      return message;
    };
    try {
      const body: unknown = await c.req.json().catch(() => null);
      const a = await askMetricSql(
        { project: by.project, workspaceSlug: c.get("workspace").slug },
        body,
      );
      await record(a.line, a.asked);
      return c.json(a.value as MetricSql);
    } catch (e) {
      if (e instanceof ToolError) return c.json({ message: await refused(e.message, e) }, 422);
      if (e instanceof z.ZodError)
        return c.json({ message: await refused(z.prettifyError(e)) }, 400);
      throw e;
    }
  },
);
