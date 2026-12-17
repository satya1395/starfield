import { swaggerUI } from "@hono/swagger-ui";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { authRoutes } from "./auth/routes";
import { noteRequestError, requestLog } from "./lib/requestLog";
import { agentRoutes } from "./routes/agents";
import { firstRunRoutes } from "./routes/firstRun";
import { githubRoutes } from "./routes/github";
import { internalRoutes } from "./routes/internal";
import { jobRoutes } from "./routes/jobs";
import { mcpRoutes } from "./routes/mcp";
import { metricSqlRoutes } from "./routes/metricSql";
import { metricRoutes } from "./routes/metrics";
import { modelRoutes } from "./routes/models";
import { onboardingRoutes } from "./routes/onboarding";
import { projectSettingsRoutes } from "./routes/projectSettings";
import { projectRoutes } from "./routes/projects";
import { qualityRoutes } from "./routes/quality";
import { runnerRoutes } from "./routes/runner";
import { runRoutes } from "./routes/runs";
import { staffRoutes } from "./routes/staff";
import { upgradeReportRoutes } from "./routes/upgradeReport";
import { workspaceRoutes } from "./routes/workspace";
import { workspaceAdminRoutes } from "./routes/workspaceAdmin";
import { webhookRoutes } from "./webhooks/github";

export const VERSION = "0.1.0";

/**
 * The HTTP app. Same-origin under /api; the SPA proxies to it in dev and CloudFront routes
 * /api/* to it in production. Read models are validated against @starfield/contracts on the
 * way out, so the web app and the API cannot drift.
 */
export function createApp() {
  const app = new OpenAPIHono();

  app.use("/api/*", requestLog);

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      noteRequestError(c.req.raw, err.message);
      return c.json({ message: err.message }, err.status);
    }
    if (err instanceof ZodError) {
      noteRequestError(c.req.raw, `Invalid request: ${err.issues[0]?.path.join(".") ?? ""}`);
      return c.json({ message: "Invalid request", issues: err.issues }, 400);
    }
    console.error(err);
    noteRequestError(c.req.raw, err instanceof Error ? err.message : String(err));
    return c.json({ message: "Internal error" }, 500);
  });

  const health = createRoute({
    method: "get",
    path: "/api/health",
    tags: ["system"],
    summary: "Check the API is up",
    responses: {
      200: {
        description: "Service is up",
        content: {
          "application/json": {
            schema: z.object({ ok: z.boolean(), service: z.string(), version: z.string() }),
          },
        },
      },
    },
  });
  app.openapi(health, (c) => c.json({ ok: true, service: "starfield-api", version: VERSION }, 200));

  app.route("/", authRoutes);
  // Before the tenant routes: /api/workspaces/slug-available must not be read as a workspace slug.
  app.route("/", onboardingRoutes);
  app.route("/", workspaceRoutes);
  app.route("/", firstRunRoutes);
  app.route("/", githubRoutes);
  app.route("/", projectRoutes);
  app.route("/", jobRoutes);
  app.route("/", runRoutes);
  app.route("/", qualityRoutes);
  app.route("/", modelRoutes);
  app.route("/", metricRoutes);
  app.route("/", agentRoutes);
  app.route("/", mcpRoutes);
  app.route("/", metricSqlRoutes);
  app.route("/", projectSettingsRoutes);
  app.route("/", upgradeReportRoutes);
  app.route("/", workspaceAdminRoutes);
  app.route("/", runnerRoutes);
  app.route("/", internalRoutes);
  // Staff/support console: bearer STAFF_API_TOKEN only, cross-tenant, no session.
  app.route("/", staffRoutes);
  app.route("/", webhookRoutes);

  app.doc("/api/openapi.json", {
    openapi: "3.1.0",
    info: { title: "starfield API", version: VERSION },
  });
  app.get("/api/docs", swaggerUI({ url: "/api/openapi.json" }));

  return app;
}
