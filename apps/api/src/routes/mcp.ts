import {
  agentGuidance,
  heldBackGuidance,
  isHeldBack,
  MCP_PATH,
  type MetricHealth,
  MetricSqlRequest,
  tokenScopes,
} from "@starfield/contracts";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { withTenant } from "../db";
import { env } from "../env";
import { countCall } from "../lib/agentLimit";
import { recordAgentCall } from "../lib/agentLog";
import { readAgentRule } from "../lib/agentReads";
import {
  type Answer,
  type Asked,
  callScopedTool,
  environmentNamed as environmentOf,
  missingScope,
  SCOPE_INSTRUCTIONS,
  SCOPED_TOOLS,
  scopeOfTool,
  ToolError,
  metricUrl as urlOf,
} from "../lib/agentTools";
import { type Refusal, requireApiToken, type TokenVars } from "../lib/apiTokens";
import { readMetricDetail, readMetricList } from "../lib/metricReads";
import { askMetricSql } from "../lib/metricSql";
import { defineRoute, newRouter } from "../lib/openapi";

/**
 * The MCP server (Model Context Protocol, Streamable HTTP transport) that lets any agent read the
 * project's metric layer with a project API token of scope `metrics:read`, and, when its token
 * also holds them, models and lineage (`models:read`) and runs and failing tests (`runs:read`):
 * those tools live in `lib/agentTools.ts`. A token sees only the tools its scopes allow.
 *
 * Stateless: every POST carries one JSON-RPC message and gets one JSON answer; there is no
 * session, and no server-sent event stream (GET answers 405, which the transport allows). The
 * token picks the project, so tools take no workspace or project. Every tool call is written to
 * the workspace's audit log, with the token's name and the health the answer carried, and to
 * `agent_questions`, which the Agents page counts.
 */

/** Newest first; an unknown version a client asks for gets the first. */
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS = `starfield holds this project's dbt metrics: their agreed definitions and whether each can be trusted right now.
Prefer a metric here over writing your own SQL for the same number. Every metric comes with its health, worked out from the latest builds:
- healthy: current and tested; present it normally.
- test_warning: current; a test warned. Mention it if it matters to the question.
- failed_test: current, but it includes rows that failed a test. Say so with the number.
- old_data: a build behind it failed, so it is only true up to an earlier build. Never present it as today's figure; say which build it is true up to.
- broken: it has no trustworthy build. Do not use it; say why.
Each metric's \`guidance\` says this in one sentence for its own state.
To get a figure, call metric_sql and run the SQL it returns, unchanged, with your own access to the project's warehouse. starfield writes the SQL from the agreed definition; it does not run it. Without access to the warehouse, give your user the SQL and the health, and no figure.
A metric marked heldBack is one this project does not share while it is in that state: you get its name, state and reason only. Do not give a figure for it; tell your user why.`;

const withGuidance = (h: MetricHealth) => ({ ...h, guidance: agentGuidance(h) });

/** A metric the project's rule holds back: its name, state and reason, nothing to quote. */
const heldBack = (name: string, label: string, h: MetricHealth, url: string) => ({
  name,
  label,
  heldBack: true,
  health: { state: h.state, reason: h.reason, guidance: heldBackGuidance(name, h.reason) },
  url,
});

const environmentArg = {
  type: "string",
  description:
    "Environment slug, such as prod or staging. Defaults to prod (production). Health differs per environment.",
};

const { $schema: _, ...metricSqlInput } = z.toJSONSchema(MetricSqlRequest, { io: "input" });

const TOOLS = [
  {
    name: "list_metrics",
    title: "List metrics",
    description:
      "Every metric defined in the project, worst health first: its name, label, description, type, the models it is built on, and its health in the environment with one sentence of guidance on how to present it.",
    inputSchema: { type: "object", properties: { environment: environmentArg } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "read_metric",
    title: "Read a metric",
    description:
      "One metric's agreed definition (formula, filter, time dimension, dimensions, inputs, owner and file), its health in the environment with guidance, its health after each of the last runs, and its lineage from sources to the metric with the state of each step.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "The metric's name, as list_metrics gives it." },
        environment: environmentArg,
      },
      required: ["name"],
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "metric_sql",
    title: "Get a metric's SQL",
    description:
      "The SQL that computes one or more metrics from their agreed definitions, in the dialect of the project's warehouse, split by time and dimensions and filtered as you ask, with each metric's health. starfield does not run it: run it yourself, unchanged, and give the health with the number. A metric the project holds back gets no SQL.",
    inputSchema: metricSqlInput,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

const ListArgs = z.object({ environment: z.string().min(1).default("prod") });
const ReadArgs = ListArgs.extend({ name: z.string().min(1) });

const Message = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).nullable().optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

type Id = string | number | null;
const rpcError = (c: Context, id: Id, code: number, message: string, status = 200) =>
  c.json({ jsonrpc: "2.0", id, error: { code, message } }, status as 200);

/** 401 and 403 with the header OAuth-style clients look for; the sentence names no token. */
const refuse = (c: Context, r: Refusal) =>
  c.json({ message: r.message }, r.status, {
    "WWW-Authenticate": `Bearer realm="starfield", error="${r.status === 401 ? "invalid_token" : "insufficient_scope"}"`,
  });

/** A tool's answer: the JSON as text for any client, and as structured content for those that read it. */
const toolResult = (value: unknown, isError = false) => ({
  content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  structuredContent: value,
  isError,
});

type TokenContext = Context<{ Variables: TokenVars }>;

const record = (c: TokenContext, tool: string, text: string, asked: Asked | Asked[]) =>
  recordAgentCall({ token: c.get("token"), project: c.get("project") }, "MCP", tool, text, asked);

const environmentNamed = (c: TokenContext, slug: string) => environmentOf(c.get("project"), slug);

const contextOf = (c: TokenContext) => ({
  project: c.get("project"),
  workspaceSlug: c.get("workspace").slug,
});

/** A tool reads in one tenant transaction. `metric_sql` opens its own, around its compiling. */
const callTool = (c: TokenContext, name: string, args: unknown): Promise<Answer> =>
  name === "metric_sql"
    ? askMetricSql(contextOf(c), args)
    : withTenant(c.get("workspace").id, () => readTool(c, name, args));

async function readTool(c: TokenContext, name: string, args: unknown): Promise<Answer> {
  const p = c.get("project");
  const ctx = contextOf(c);
  const needs = scopeOfTool(name);
  if (needs) {
    if (!tokenScopes(c.get("token").scope).includes(needs))
      throw new ToolError(missingScope(name, needs));
    return callScopedTool(ctx, name, args);
  }
  const scope = { workspaceId: p.workspaceId, projectId: p.id };
  const metricUrl = (envSlug: string, metric: string) => urlOf(ctx, envSlug, metric);
  switch (name) {
    case "list_metrics": {
      const a = ListArgs.parse(args ?? {});
      const environment = await environmentNamed(c, a.environment);
      const [list, rule] = await Promise.all([
        readMetricList(scope, environment.slug),
        readAgentRule(scope),
      ]);
      const unhealthy = list.metrics.filter((m) => m.health.state !== "healthy").length;
      const held = list.metrics.filter((m) => isHeldBack(rule, m.health.state)).length;
      const value = {
        project: p.name,
        environment: list.environment,
        lastRun: list.lastRun,
        counts: list.counts,
        metrics: list.metrics.map((m) =>
          isHeldBack(rule, m.health.state)
            ? heldBack(m.name, m.label, m.health, metricUrl(environment.slug, m.name))
            : {
                name: m.name,
                label: m.label,
                description: m.description,
                type: m.type,
                builtOn: m.models,
                health: withGuidance(m.health),
                url: metricUrl(environment.slug, m.name),
              },
        ),
      };
      const detail = `${list.metrics.length} metrics, ${unhealthy} not healthy${
        held ? `, ${held} held back` : ""
      }`;
      return {
        value,
        line: `list_metrics in ${environment.name}: ${detail}`,
        asked: { environment, outcome: "listed", warned: unhealthy > 0, detail },
      };
    }
    case "read_metric": {
      const a = ReadArgs.parse(args ?? {});
      const environment = await environmentNamed(c, a.environment);
      const [m, rule] = await Promise.all([
        readMetricDetail(scope, environment.slug, a.name),
        readAgentRule(scope),
      ]);
      if (!m)
        throw new ToolError(
          `No metric named "${a.name}". Call list_metrics for the names.`,
          `read_metric ${a.name} in ${environment.name}: no such metric`,
          { metric: a.name, environment, outcome: "no_metric" },
        );
      const asked = {
        metric: m.name,
        environment,
        outcome: m.health.state,
        warned: m.health.state !== "healthy",
      };
      if (isHeldBack(rule, m.health.state))
        return {
          value: {
            ...heldBack(m.name, m.label, m.health, metricUrl(environment.slug, m.name)),
            environment: m.environment,
          },
          line: `read_metric ${m.name} in ${environment.name}: ${m.health.state}, held back`,
          asked: { ...asked, held: true },
        };
      const value = {
        name: m.name,
        label: m.label,
        description: m.description,
        environment: m.environment,
        definition: {
          type: m.type,
          formula: m.formula,
          filter: m.filter,
          timeDimension: m.timeDimension,
          dimensions: m.dimensions,
          inputs: m.inputs,
          builtOn: m.models,
          owner: m.owner,
          file: m.file,
        },
        health: withGuidance(m.health),
        history: m.history,
        lineage: m.lineage,
        url: metricUrl(environment.slug, m.name),
      };
      return {
        value,
        line: `read_metric ${m.name} in ${environment.name}: ${m.health.state}`,
        asked,
      };
    }
    default:
      throw new ToolError(`Unknown tool "${name}".`);
  }
}

/** A browser on another site must not drive the server with a token it holds (DNS rebinding). */
function originAllowed(origin: string | undefined) {
  if (!origin) return true;
  return origin === env.WEB_ORIGIN || origin === env.PUBLIC_ORIGIN;
}

const guard = requireApiToken("metrics:read", refuse);

export const mcpRoutes = newRouter<TokenVars>()
  .openapi(
    defineRoute("post", MCP_PATH, {
      tags: ["metrics"],
      summary: "MCP server: one JSON-RPC message per request, with a project API token",
      guard,
    }),
    async (c) => {
      if (!originAllowed(c.req.header("origin")))
        return c.json({ message: "Requests from this origin are not allowed" }, 403);
      const version = c.req.header("mcp-protocol-version");
      if (version && !PROTOCOL_VERSIONS.includes(version))
        return rpcError(c, null, -32600, `Unsupported MCP-Protocol-Version ${version}`, 400);
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        return rpcError(c, null, -32700, "Parse error", 400);
      }
      const parsed = Message.safeParse(raw);
      if (!parsed.success)
        return rpcError(c, null, -32600, "Expected one JSON-RPC 2.0 request", 400);
      const msg = parsed.data;
      // A notification (no id) gets no answer.
      if (msg.id === undefined) return c.body(null, 202);
      const id = msg.id;
      const result = (value: unknown) => c.json({ jsonrpc: "2.0", id, result: value });
      switch (msg.method) {
        case "initialize": {
          const asked = String(msg.params?.protocolVersion ?? "");
          return result({
            protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "starfield", title: "starfield metrics", version: "1.0.0" },
            instructions: [
              INSTRUCTIONS,
              ...tokenScopes(c.get("token").scope).flatMap((s) => SCOPE_INSTRUCTIONS[s] ?? []),
            ].join("\n"),
          });
        }
        case "ping":
          return result({});
        case "tools/list":
          return result({
            tools: [
              ...TOOLS,
              ...SCOPED_TOOLS.filter((t) =>
                tokenScopes(c.get("token").scope).includes(t.scope),
              ).map((t) => t.tool),
            ],
          });
        case "tools/call": {
          // Every outcome is recorded here, failures included, so the log holds every call that
          // is answered. Over the limit, `countCall` records one a minute.
          const name = String(msg.params?.name ?? "");
          // A tool error, not HTTP 429: clients hand it to the model, which is the one to wait.
          const over = await countCall(c.var, "MCP", name);
          if (over)
            return result(
              toolResult({ error: over.message, retryAfterSeconds: over.retryAfterSeconds }, true),
            );
          const failed = (detail: string): Asked => ({ outcome: "error", detail });
          try {
            const answer = await callTool(c, name, msg.params?.arguments);
            await record(c, name, answer.line, answer.asked);
            return result(toolResult(answer.value));
          } catch (e) {
            if (e instanceof ToolError) {
              await record(
                c,
                name,
                e.line ?? `${name}: ${e.message}`,
                e.asked ?? failed(e.message),
              );
              return result(toolResult({ error: e.message }, true));
            }
            if (e instanceof z.ZodError) {
              const why = e.issues
                .map((i) => `${i.path.join(".") || "arguments"} ${i.message}`)
                .join("; ");
              await record(
                c,
                name,
                `${name}: invalid arguments (${why})`,
                failed(`Invalid arguments: ${why}`),
              );
              return rpcError(c, id, -32602, `Invalid arguments for ${name}: ${why}`);
            }
            if (e instanceof HTTPException && e.status === 404) {
              await record(c, name, `${name}: ${e.message}`, failed(e.message));
              return result(toolResult({ error: e.message }, true));
            }
            throw e;
          }
        }
        default:
          return rpcError(c, id, -32601, `Method not found: ${msg.method}`);
      }
    },
  )
  .openapi(
    defineRoute("get", MCP_PATH, {
      tags: ["metrics"],
      summary: "MCP server: no event stream is offered (405)",
    }),
    (c) => c.body(null, 405, { Allow: "POST" }),
  );
