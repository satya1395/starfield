import { AgentDetail, AgentsPage } from "@starfield/contracts";
import { readAgentDetail, readAgentsPage } from "../lib/agentReads";
import { type AppContext, requireProject, requireUser, requireWorkspace } from "../lib/context";
import { notFound } from "../lib/http";
import { defineRoute, newRouter } from "../lib/openapi";

type Vars = AppContext["var"];
const guard = [requireUser, requireWorkspace, requireProject] as const;

/**
 * Agents: the project's `metrics:read` tokens and what they asked the MCP server
 * (`agent_questions`, written by `routes/mcp.ts`). Readable by every project member; connecting
 * and revoking are the admin-only `create_token` and `revoke_token` settings actions.
 */
export const agentRoutes = newRouter<Vars>()
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/agents", {
      tags: ["agents"],
      summary: "List the project's agents and their latest questions",
      guard,
      response: AgentsPage,
    }),
    async (c) => {
      const p = c.get("project");
      return c.json(await readAgentsPage({ workspaceId: p.workspaceId, projectId: p.id }));
    },
  )
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/agents/:agent", {
      tags: ["agents"],
      summary: "Get one agent: the metrics it reads and its latest questions",
      guard,
      response: AgentDetail,
    }),
    async (c) => {
      const p = c.get("project");
      const id = c.req.param("agent") ?? "";
      // Not a uuid: no such agent, rather than a database error.
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
        throw notFound("Agent not found");
      const detail = await readAgentDetail({ workspaceId: p.workspaceId, projectId: p.id }, id);
      if (!detail) throw notFound("Agent not found");
      return c.json(detail);
    },
  );
