/**
 * The MCP server's tools beyond metrics: models and lineage (`models:read`), runs and failing
 * tests (`runs:read`). Each reads what the console's own screens read, through the same
 * functions where there are some, and answers in a shape an agent can quote: names, states,
 * counts and links, never rows from the warehouse. `routes/mcp.ts` speaks the protocol, records
 * every call and dispatches here.
 */

import {
  type AgentOutcome,
  type LineageGraph,
  type NodeStatus,
  type ProjectTokenScope,
  TOKEN_SCOPE_LABELS,
} from "@starfield/contracts";
import { and, asc, desc, eq, gte, inArray, notInArray } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getDb, schema } from "../db";
import { env } from "../env";
import { publicRunId } from "../routes/mappers";
import { readLineage, readModelColumns, readModelDetail } from "../routes/models";
import { readMetricList } from "./metricReads";

type Project = typeof schema.projects.$inferSelect;
type Environment = { slug: string; name: string };

/** What one call asked and was told, as the Agents page stores it. */
export type Asked = {
  metric?: string | null;
  subject?: string | null;
  environment?: Environment | null;
  outcome: AgentOutcome;
  warned?: boolean;
  held?: boolean;
  detail?: string | null;
  /** metric_sql: the SQL it was given. */
  sql?: string | null;
};

/** A mistake the agent can read and correct; `line` is what the audit log says about it. */
export class ToolError extends Error {
  constructor(
    message: string,
    readonly line?: string,
    readonly asked?: Asked,
  ) {
    super(message);
  }
}

/** A tool's answer, the audit line that records it, and what it asked: one entry per metric. */
export type Answer = { value: unknown; line: string; asked: Asked | Asked[] };

/** What a tool needs: the token's project, its workspace's slug for links, and its scopes. */
export type ToolContext = { project: Project; workspaceSlug: string };

/** A metric's page in the console, for an answer to link to. */
export const metricUrl = (ctx: ToolContext, envSlug: string, metric: string) =>
  `${env.PUBLIC_ORIGIN}/w/${ctx.workspaceSlug}/p/${ctx.project.slug}/metrics?${new URLSearchParams({ env: envSlug, metric })}`;

/** The environment's slug and name, or a tool error that lists the ones there are. */
export async function environmentNamed(p: Project, slug: string): Promise<Environment> {
  const rows = await getDb()
    .select({ slug: schema.environments.slug, name: schema.environments.name })
    .from(schema.environments)
    .where(
      and(
        eq(schema.environments.workspaceId, p.workspaceId),
        eq(schema.environments.projectId, p.id),
      ),
    )
    .orderBy(asc(schema.environments.slug));
  const found = rows.find((r) => r.slug === slug);
  if (!found)
    throw new ToolError(
      `No environment "${slug}". This project's environments: ${rows.map((r) => r.slug).join(", ")}.`,
    );
  return found;
}

const environmentArg = {
  type: "string",
  description:
    "Environment slug, such as prod or staging. Defaults to prod (production). Builds and their results differ per environment.",
};
const modelName = {
  type: "string",
  description: "The model's name (or a seed's, snapshot's or source's), as search_models gives it.",
};

/** The tools a scope adds, as `tools/list` describes them. */
export const SCOPED_TOOLS: { scope: ProjectTokenScope; tool: Record<string, unknown> }[] = [
  {
    scope: "models:read",
    tool: {
      name: "search_models",
      title: "Search models",
      description:
        "Find models, seeds, snapshots and sources by words in their name, folder or description. Each comes with how its last build in the environment went and its test results. Leave query empty to list them all.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Words to look for; empty lists every node." },
          environment: environmentArg,
        },
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
  },
  {
    scope: "models:read",
    tool: {
      name: "read_model",
      title: "Read a model",
      description:
        "One model: its description, owner, path and schema, how its last build in the environment went, its recent builds, its columns with their types and tests, what it is built from and what is built on it, and the metrics defined on it with their health.",
      inputSchema: {
        type: "object",
        properties: { name: modelName, environment: environmentArg },
        required: ["name"],
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
  },
  {
    scope: "models:read",
    tool: {
      name: "lineage",
      title: "Lineage of a model",
      description:
        "What a model is built from (upstream, back to its sources) and what is built on it (downstream), with how each step's last build went and its tests. To find why a metric is not healthy, follow its model upstream to the first step that failed.",
      inputSchema: {
        type: "object",
        properties: {
          name: modelName,
          direction: {
            type: "string",
            enum: ["upstream", "downstream", "both"],
            description: "Which way to follow it. Defaults to both.",
          },
          depth: {
            type: "integer",
            minimum: 1,
            maximum: 20,
            description: "How many steps to follow. Defaults to every step.",
          },
          environment: environmentArg,
        },
        required: ["name"],
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
  },
  {
    scope: "runs:read",
    tool: {
      name: "run_status",
      title: "Run status",
      description:
        "The latest runs in the environment, and one run in detail: its commands, when it ran, and every model, test or source that failed, warned or was skipped, with dbt's message. Without a run number, the latest finished run.",
      inputSchema: {
        type: "object",
        properties: {
          run: {
            type: "integer",
            minimum: 1,
            description: "A run's number, such as 4812, in any environment.",
          },
          page: {
            type: "integer",
            minimum: 1,
            description: "Problems come 100 at a time; page 2 is the next 100.",
          },
          environment: environmentArg,
        },
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
  },
  {
    scope: "runs:read",
    tool: {
      name: "failing_tests",
      title: "Failing tests",
      description:
        "Every test failing or warning in the environment now, from its latest result in that environment's runs: its model, severity, how many rows it found, the run it last ran in, and the metrics it can affect (built on its model or downstream of it) with their health. Muted tests are marked.",
      inputSchema: { type: "object", properties: { environment: environmentArg } },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
  },
];

/** The scope a tool needs, or undefined for a tool every token may call. */
export const scopeOfTool = (name: string) => SCOPED_TOOLS.find((t) => t.tool.name === name)?.scope;

/** Why a token cannot call a tool, in words its user can act on. */
export const missingScope = (name: string, scope: ProjectTokenScope) =>
  `This agent's token cannot read ${TOKEN_SCOPE_LABELS[scope].toLowerCase()}: ${name} needs the ${scope} scope. Connect it again on the project's Agents page with ${TOKEN_SCOPE_LABELS[scope]} ticked.`;

/** What `initialize` adds to the server's instructions for each scope a token holds. */
export const SCOPE_INSTRUCTIONS: Partial<Record<ProjectTokenScope, string>> = {
  "models:read":
    "search_models, read_model and lineage show the dbt models behind the metrics: what each is built from, its columns and tests, and how its last build went. When a metric is not healthy, follow its model upstream with lineage to the step that failed.",
  "runs:read":
    "run_status shows recent runs and what failed in one; failing_tests lists the tests failing in an environment now and the metrics they can affect.",
};

const SearchArgs = z.object({
  query: z.string().default(""),
  environment: z.string().min(1).default("prod"),
});
const ModelArgs = z.object({
  name: z.string().min(1),
  environment: z.string().min(1).default("prod"),
});
const LineageArgs = ModelArgs.extend({
  direction: z.enum(["upstream", "downstream", "both"]).default("both"),
  depth: z.number().int().min(1).max(20).optional(),
});
const RunArgs = z.object({
  run: z.number().int().min(1).optional(),
  page: z.number().int().min(1).default(1),
  environment: z.string().min(1).default("prod"),
});

/** Answers with more nodes than this are cut, and say so. */
const MAX_NODES = 100;
const MAX_MESSAGE = 400;
const bad = (s: NodeStatus) => s === "fail" || s === "warn";

type Affected = { name: string; state: string; builtOn: string[]; direct: boolean };

/**
 * For each node, the metrics it feeds: those built on it (`direct`) and those built on anything
 * downstream of it, with their health in the environment. A failed test on `stg_orders` reaches
 * every metric on `orders`. Empty when the project's metric layer has not been read yet.
 */
async function metricsFed(p: Project, envSlug: string, graph: LineageGraph) {
  const fed = new Map<string, Affected[]>();
  let metrics: { name: string; models: string[]; health: { state: string } }[] = [];
  try {
    metrics = (await readMetricList({ workspaceId: p.workspaceId, projectId: p.id }, envSlug))
      .metrics;
  } catch (e) {
    if (!(e instanceof HTTPException && e.status === 404)) throw e;
  }
  const parents = new Map<string, string[]>();
  for (const e of graph.edges) parents.set(e.to, [...(parents.get(e.to) ?? []), e.from]);
  for (const m of metrics) {
    const seen = new Set<string>();
    const todo = [...m.models];
    while (todo.length) {
      const id = todo.pop() as string;
      if (seen.has(id)) continue;
      seen.add(id);
      todo.push(...(parents.get(id) ?? []));
    }
    for (const id of seen)
      fed.set(id, [
        ...(fed.get(id) ?? []),
        { name: m.name, state: m.health.state, builtOn: m.models, direct: m.models.includes(id) },
      ]);
  }
  return fed;
}

/** How far back a test's last result in an environment is looked for. */
const TEST_WINDOW_DAYS = 30;

/**
 * Each test's latest result in one environment's own runs, with the model it checks. Read from
 * `run_results`, not the shared `tests` table, which any environment that feeds lineage updates:
 * an answer about production must not carry a staging result.
 */
async function testResultsIn(p: Project, envSlug: string) {
  const db = getDb();
  const rr = schema.runResults;
  const since = new Date(Date.now() - TEST_WINDOW_DAYS * 86_400_000);
  const [latest, known] = await Promise.all([
    db
      .selectDistinctOn([rr.name], {
        name: rr.name,
        status: rr.status,
        rows: rr.failures,
        run: schema.runs.number,
        at: schema.runs.finishedAt,
      })
      .from(rr)
      .innerJoin(schema.runs, eq(schema.runs.id, rr.runId))
      .innerJoin(schema.environments, eq(schema.environments.id, schema.runs.environmentId))
      .where(
        and(
          eq(rr.workspaceId, p.workspaceId),
          eq(schema.runs.projectId, p.id),
          eq(schema.environments.slug, envSlug),
          eq(rr.type, "test"),
          // A test skipped because its model failed says nothing new: its last executed result
          // stands, as on the Metrics page.
          notInArray(rr.status, ["skipped", "skip"]),
          gte(schema.runs.createdAt, since),
        ),
      )
      .orderBy(rr.name, desc(schema.runs.number), desc(rr.step), desc(rr.createdAt)),
    db
      .select({
        name: schema.tests.name,
        model: schema.tests.model,
        type: schema.tests.type,
        severity: schema.tests.severity,
        muted: schema.tests.muted,
      })
      .from(schema.tests)
      .where(and(eq(schema.tests.workspaceId, p.workspaceId), eq(schema.tests.projectId, p.id))),
  ]);
  const about = new Map(known.map((t) => [t.name, t]));
  return latest.map((r) => {
    const v = r.status.toLowerCase();
    const status = v === "pass" || v === "success" ? "pass" : v === "warn" ? "warn" : "fail";
    const t = about.get(r.name);
    return {
      name: r.name,
      model: t?.model ?? null,
      // Tests are described only by runs that feed the project's lineage. One that exists only
      // in this environment (a new test on a branch) has no model on record, and says so.
      ...(t ? {} : { note: "Not in the project's lineage yet: added in this environment only." }),
      type: t?.type ?? null,
      severity: t?.severity ?? null,
      muted: t?.muted ?? false,
      status,
      rows: r.rows ?? 0,
      run: r.run,
      at: r.at?.toISOString() ?? null,
    };
  });
}

export async function callScopedTool(
  ctx: ToolContext,
  name: string,
  args: unknown,
): Promise<Answer> {
  const p = ctx.project;
  const base = `${env.PUBLIC_ORIGIN}/w/${ctx.workspaceSlug}/p/${p.slug}`;
  const modelUrl = (envSlug: string, model: string) =>
    `${base}/models/${encodeURIComponent(model)}?${new URLSearchParams({ env: envSlug })}`;
  const runUrl = (n: number) => `${base}/runs/${publicRunId(n)}`;
  const notFound = (what: string, line: string, asked: Asked) =>
    new ToolError(what, line, { ...asked, outcome: "not_found" });

  switch (name) {
    case "search_models": {
      const a = SearchArgs.parse(args ?? {});
      const environment = await environmentNamed(p, a.environment);
      const [graph, described] = await Promise.all([
        readLineage(p, environment.slug),
        getDb()
          .select({ name: schema.models.name, description: schema.models.description })
          .from(schema.models)
          .where(
            and(eq(schema.models.workspaceId, p.workspaceId), eq(schema.models.projectId, p.id)),
          ),
      ]);
      const about = new Map(described.map((d) => [d.name, d.description]));
      const words = a.query.toLowerCase().split(/\s+/).filter(Boolean);
      const hay = (n: LineageGraph["nodes"][number]) =>
        `${n.id} ${n.folder} ${about.get(n.id) ?? ""}`.toLowerCase();
      const rank = (n: LineageGraph["nodes"][number]) => {
        const id = n.id.toLowerCase();
        const q = a.query.toLowerCase().trim();
        return id === q ? 0 : id.startsWith(q) ? 1 : id.includes(q) ? 2 : 3;
      };
      const found = graph.nodes
        .filter((n) => words.every((w) => hay(n).includes(w)))
        .sort((x, y) => rank(x) - rank(y) || x.id.localeCompare(y.id));
      const shown = found.slice(0, 25);
      const value = {
        environment,
        query: a.query,
        total: found.length,
        ...(found.length > shown.length
          ? { note: `Showing ${shown.length} of ${found.length}; search with more words.` }
          : {}),
        lastRun: graph.lastRun ? { number: graph.lastRun.number, when: graph.lastRun.when } : null,
        models: shown.map((n) => ({
          name: n.id,
          kind: n.kind,
          materialization: n.materialization,
          folder: n.folder,
          description: about.get(n.id) ?? "",
          lastBuild: n.status,
          tests: n.tests,
          url: modelUrl(environment.slug, n.id),
        })),
      };
      const detail = `${found.length} found`;
      return {
        value,
        line: `search_models${a.query ? ` "${a.query}"` : ""} in ${environment.name}: ${found.length} found`,
        asked: {
          subject: a.query || null,
          environment,
          outcome: "listed",
          warned: shown.some((n) => bad(n.status)),
          detail,
        },
      };
    }

    case "read_model": {
      const a = ModelArgs.parse(args ?? {});
      const environment = await environmentNamed(p, a.environment);
      const [detail, columns, graph, results] = await Promise.all([
        readModelDetail(p, a.name, environment.slug),
        readModelColumns(p, a.name),
        readLineage(p, environment.slug),
        testResultsIn(p, environment.slug),
      ]);
      if (!detail || !columns)
        throw notFound(
          `No model named "${a.name}". Call search_models to find it.`,
          `read_model ${a.name} in ${environment.name}: no such model`,
          { subject: a.name, environment, outcome: "not_found" },
        );
      const fed = await metricsFed(p, environment.slug, graph);
      const d = detail.decision;
      // Tests from this environment's own runs; the build line without the shared tests' count.
      const tests = results
        .filter((t) => t.model === detail.id)
        .sort((x, y) => (x.status === "pass" ? 1 : 0) - (y.status === "pass" ? 1 : 0));
      const passed = tests.filter((t) => t.status === "pass").length;
      const testsLine = tests.length
        ? `${passed} of ${tests.length} test${tests.length === 1 ? "" : "s"} pass`
        : `no test results in ${environment.name}`;
      const built = d.title
        .split(" · ")
        .filter((part) => !/tests? pass$|^no tests$/.test(part))
        .join(" · ");
      const summary = `${built} · ${testsLine}`;
      const lastStatus = detail.history.at(-1)?.status;
      const value = {
        name: detail.id,
        kind: detail.kind,
        materialization: detail.materialization,
        description: detail.description,
        owner: detail.owner,
        tags: detail.tags,
        path: detail.path,
        schema: detail.schema,
        environment,
        lastBuild: {
          summary,
          status: lastStatus ?? "unknown",
          run: d.run ? { number: d.run.number, url: runUrl(d.run.number) } : null,
        },
        recentBuilds: { note: detail.historyNote, builds: detail.history },
        tests: tests.map((t) => ({
          name: t.name,
          status: t.status,
          rows: t.rows,
          run: t.run,
          at: t.at,
          muted: t.muted,
        })),
        testsFrom: `Each test's latest result in ${environment.name}'s runs of the last ${TEST_WINDOW_DAYS} days.`,
        builtFrom: detail.neighbours
          .filter((n) => n.direction === "upstream")
          .map((n) => ({ name: n.id, lastBuild: n.status })),
        builtOn: detail.neighbours
          .filter((n) => n.direction === "downstream")
          .map((n) => ({ name: n.id, lastBuild: n.status })),
        columns: columns.columns.map((c) => ({
          name: c.name,
          type: c.type,
          description: c.description,
          // A column's test, matched to its result the way the Columns tab matches them.
          tests: c.tests.map((label) => {
            const kind = label.label.split(" ")[0] ?? label.label;
            const hit = tests.find((t) => t.name.includes(kind) && t.name.includes(c.name));
            return { test: label.label, status: hit?.status ?? "not run" };
          }),
        })),
        metrics: (fed.get(detail.id) ?? []).map((m) => ({
          name: m.name,
          state: m.state,
          ...(m.direct ? {} : { through: m.builtOn }),
        })),
        url: modelUrl(environment.slug, detail.id),
      };
      return {
        value,
        line: `read_model ${detail.id} in ${environment.name}: ${summary}`,
        asked: {
          subject: detail.id,
          environment,
          outcome: "listed",
          warned:
            (lastStatus !== undefined && bad(lastStatus)) ||
            tests.some((t) => !t.muted && (t.status === "fail" || t.status === "warn")),
          detail: summary,
        },
      };
    }

    case "lineage": {
      const a = LineageArgs.parse(args ?? {});
      const environment = await environmentNamed(p, a.environment);
      const graph = await readLineage(p, environment.slug);
      const metrics = await metricsFed(p, environment.slug, graph);
      const start = graph.nodes.find((n) => n.id === a.name);
      if (!start)
        throw notFound(
          `No model named "${a.name}". Call search_models to find it.`,
          `lineage ${a.name} in ${environment.name}: no such model`,
          { subject: a.name, environment, outcome: "not_found" },
        );
      const depth = a.depth ?? Number.POSITIVE_INFINITY;
      /** Breadth first, so each node keeps its shortest distance. */
      const walk = (next: (id: string) => string[]) => {
        const seen = new Map<string, number>();
        let frontier = [start.id];
        for (let d = 1; d <= depth && frontier.length; d++) {
          const step: string[] = [];
          for (const id of frontier)
            for (const n of next(id))
              if (n !== start.id && !seen.has(n)) {
                seen.set(n, d);
                step.push(n);
              }
          frontier = step;
        }
        return seen;
      };
      const up =
        a.direction === "downstream"
          ? new Map<string, number>()
          : walk((id) => graph.edges.filter((e) => e.to === id).map((e) => e.from));
      const down =
        a.direction === "upstream"
          ? new Map<string, number>()
          : walk((id) => graph.edges.filter((e) => e.from === id).map((e) => e.to));
      const byId = new Map(graph.nodes.map((n) => [n.id, n]));
      const node = (id: string, direction: string, distance: number) => {
        const n = byId.get(id);
        return {
          name: id,
          direction,
          distance,
          kind: n?.kind,
          lastBuild: n?.status,
          tests: n?.tests,
          metrics: (metrics.get(id) ?? [])
            .filter((m) => m.direct)
            .map((m) => ({ name: m.name, state: m.state })),
        };
      };
      const all = [
        node(start.id, "self", 0),
        ...[...up].sort((x, y) => x[1] - y[1]).map(([id, d]) => node(id, "upstream", d)),
        ...[...down].sort((x, y) => x[1] - y[1]).map(([id, d]) => node(id, "downstream", d)),
      ];
      // Nearest first in both directions, so a cut keeps what is closest (the sort is stable).
      const nodes = all.sort((x, y) => x.distance - y.distance).slice(0, MAX_NODES);
      const kept = new Set(nodes.map((n) => n.name));
      const problems = nodes.filter((n) => n.lastBuild && bad(n.lastBuild));
      const detail = `${up.size} upstream, ${down.size} downstream${
        problems.length ? `, ${problems.length} not passing` : ""
      }`;
      return {
        value: {
          environment,
          name: start.id,
          direction: a.direction,
          ...(all.length > nodes.length
            ? {
                note: `Showing the nearest ${nodes.length} of ${all.length}; pass depth to narrow it.`,
              }
            : {}),
          lastRun: graph.lastRun
            ? { number: graph.lastRun.number, when: graph.lastRun.when }
            : null,
          nodes,
          edges: graph.edges.filter((e) => kept.has(e.from) && kept.has(e.to)),
          url: modelUrl(environment.slug, start.id),
        },
        line: `lineage ${start.id} in ${environment.name}: ${detail}`,
        asked: {
          subject: start.id,
          environment,
          outcome: "listed",
          warned: problems.length > 0,
          detail,
        },
      };
    }

    case "run_status": {
      const a = RunArgs.parse(args ?? {});
      const environment = await environmentNamed(p, a.environment);
      const db = getDb();
      const r = schema.runs;
      const fields = {
        id: r.id,
        number: r.number,
        job: r.jobName,
        status: r.status,
        trigger: r.trigger,
        commands: r.commands,
        result: r.result,
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
        durationMs: r.durationMs,
        environment: schema.environments.slug,
        environmentName: schema.environments.name,
      };
      const inProject = and(eq(r.workspaceId, p.workspaceId), eq(r.projectId, p.id));
      const inEnv = and(inProject, eq(schema.environments.slug, environment.slug));
      const [recent, [picked]] = await Promise.all([
        db
          .select(fields)
          .from(r)
          .innerJoin(schema.environments, eq(schema.environments.id, r.environmentId))
          .where(inEnv)
          .orderBy(desc(r.number))
          .limit(5),
        db
          .select(fields)
          .from(r)
          .innerJoin(schema.environments, eq(schema.environments.id, r.environmentId))
          .where(
            a.run
              ? and(inProject, eq(r.number, a.run))
              : and(inEnv, inArray(r.status, ["succeeded", "warning", "failed", "cancelled"])),
          )
          .orderBy(desc(r.number))
          .limit(1),
      ]);
      if (!picked) {
        if (a.run)
          throw notFound(`No run #${a.run} in this project.`, `run_status #${a.run}: no such run`, {
            subject: `#${a.run}`,
            environment,
            outcome: "not_found",
          });
      }
      const results = picked
        ? await db
            .select({
              name: schema.runResults.name,
              type: schema.runResults.type,
              status: schema.runResults.status,
              message: schema.runResults.message,
              failures: schema.runResults.failures,
            })
            .from(schema.runResults)
            .where(
              and(
                eq(schema.runResults.workspaceId, p.workspaceId),
                eq(schema.runResults.runId, picked.id),
              ),
            )
            .orderBy(asc(schema.runResults.step), asc(schema.runResults.createdAt))
        : [];
      // A node run twice in one run (dbt seed, then dbt build) counts once, as its last result.
      const last = new Map(results.map((x) => [`${x.type}:${x.name}`, x]));
      const word = (s: string) => {
        const v = s.toLowerCase();
        if (v === "success" || v === "pass") return "ok";
        if (v === "warn") return "warn";
        if (v === "skipped" || v === "skip") return "skipped";
        if (v === "fail" || v === "error" || v.includes("error")) return "fail";
        return v;
      };
      const counts = { ok: 0, warn: 0, fail: 0, skipped: 0 };
      const problems: Record<string, unknown>[] = [];
      for (const x of last.values()) {
        const w = word(x.status);
        if (w in counts) counts[w as keyof typeof counts] += 1;
        if (w !== "ok")
          problems.push({
            name: x.name,
            type: x.type,
            status: w,
            ...(x.failures ? { rows: x.failures } : {}),
            ...(x.message ? { message: x.message.slice(0, MAX_MESSAGE) } : {}),
          });
      }
      const order = { fail: 0, warn: 1, skipped: 2 } as Record<string, number>;
      const from = (a.page - 1) * MAX_NODES;
      problems.sort((x, y) => (order[x.status as string] ?? 3) - (order[y.status as string] ?? 3));
      const brief = (x: (typeof recent)[number]) => ({
        number: x.number,
        job: x.job,
        status: x.status,
        trigger: x.trigger,
        startedAt: x.startedAt?.toISOString() ?? null,
        finishedAt: x.finishedAt?.toISOString() ?? null,
        url: runUrl(x.number),
      });
      const value = {
        environment,
        recent: recent.map(brief),
        run: picked
          ? {
              ...brief(picked),
              environment: picked.environment,
              commands: picked.commands,
              result: picked.result,
              durationMs: picked.durationMs,
              counts,
              problems: problems.slice(from, from + MAX_NODES),
              ...(problems.length > from + MAX_NODES || a.page > 1
                ? {
                    note: `Problems ${Math.min(from + 1, problems.length)}–${Math.min(from + MAX_NODES, problems.length)} of ${problems.length}${
                      problems.length > from + MAX_NODES ? `; pass page ${a.page + 1} for more` : ""
                    }.`,
                  }
                : {}),
            }
          : null,
        ...(picked ? {} : { note: `No run has finished in ${environment.name} yet.` }),
      };
      const detail = picked
        ? `run #${picked.number} ${picked.status}${counts.fail ? `, ${counts.fail} failed` : ""}`
        : "no finished run";
      // A run asked for by number may be in another environment: record the one it ran in.
      const ranIn = picked
        ? { slug: picked.environment, name: picked.environmentName }
        : environment;
      return {
        value,
        line: `run_status${a.run ? ` #${a.run}` : ""} in ${ranIn.name}: ${detail}`,
        asked: {
          subject: a.run ? `#${a.run}` : null,
          environment: ranIn,
          outcome: "listed",
          warned: picked ? picked.status === "failed" || picked.status === "warning" : false,
          detail,
        },
      };
    }

    case "failing_tests": {
      const a = SearchArgs.pick({ environment: true }).parse(args ?? {});
      const environment = await environmentNamed(p, a.environment);
      const [results, graph] = await Promise.all([
        testResultsIn(p, environment.slug),
        readLineage(p, environment.slug),
      ]);
      const fed = await metricsFed(p, environment.slug, graph);
      const rows = results.filter((t) => t.status === "fail" || t.status === "warn");
      const rank = (t: (typeof rows)[number]) => (t.muted ? 2 : t.status === "fail" ? 0 : 1);
      rows.sort((x, y) => rank(x) - rank(y) || x.name.localeCompare(y.name));
      const live = rows.filter((t) => !t.muted);
      const failing = live.filter((t) => t.status === "fail").length;
      const warning = live.length - failing;
      const value = {
        environment,
        note: `Each test's latest result in ${environment.name}'s runs of the last ${TEST_WINDOW_DAYS} days. A metric listed under a test is built on its model or on something downstream of it.`,
        failing,
        warning,
        muted: rows.length - live.length,
        tests: rows.map((t) => ({
          name: t.name,
          model: t.model,
          type: t.type,
          severity: t.severity,
          status: t.status,
          rows: t.rows,
          run: t.run,
          at: t.at,
          muted: t.muted,
          ...("note" in t ? { note: t.note } : {}),
          metrics: (t.model ? (fed.get(t.model) ?? []) : []).map((m) => ({
            name: m.name,
            state: m.state,
            ...(m.direct ? {} : { through: m.builtOn }),
          })),
          url: `${base}/tests?${new URLSearchParams({ q: t.name })}`,
        })),
      };
      const detail = `${failing} failing, ${warning} warning`;
      return {
        value,
        line: `failing_tests in ${environment.name}: ${detail}`,
        asked: { environment, outcome: "listed", warned: live.length > 0, detail },
      };
    }

    default:
      throw new ToolError(`Unknown tool "${name}".`);
  }
}
