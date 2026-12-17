import {
  AgentClient,
  type AgentDetail,
  AgentOutcome,
  type AgentQuestion,
  type AgentRule,
  type AgentSummary,
  type AgentsPage,
  agentRuleOf,
  BASE_TOKEN_SCOPE,
  type MetricAgents,
  type MetricDetail,
  MetricHealthState,
  tokenScopes,
} from "@starfield/contracts";
import { and, count, desc, eq, gte, inArray, isNotNull, max, notInArray, sql } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { getDb, schema } from "../db";
import { readMetricList } from "./metricReads";

type Scope = { workspaceId: string; projectId: string };

const WEEK_MS = 7 * 86_400_000;
const RECENT = 20;

const q = schema.agentQuestions;
const t = schema.apiTokens;

const toQuestion = (r: typeof q.$inferSelect): AgentQuestion => ({
  id: r.id,
  at: r.createdAt.toISOString(),
  agentId: r.tokenId,
  agentName: r.agentName,
  tool: r.tool,
  metric: r.metric,
  subject: r.subject,
  environment: r.environmentName,
  environmentSlug: r.environmentSlug,
  outcome: AgentOutcome.catch("error").parse(r.outcome),
  warned: r.warned,
  held: r.held,
  detail: r.detail,
});

/** The project's rule for metrics that are not healthy, with the defaults filled in. */
export async function readAgentRule(scope: Scope): Promise<AgentRule> {
  const [row] = await getDb()
    .select({ rule: schema.projects.agentRule })
    .from(schema.projects)
    .where(
      and(
        eq(schema.projects.workspaceId, scope.workspaceId),
        eq(schema.projects.id, scope.projectId),
      ),
    );
  return agentRuleOf(row?.rule);
}

/** The project's agent tokens (scope metrics:read), with their last 7 days in two counts. */
async function agentRows(scope: Scope, tokenId?: string): Promise<AgentSummary[]> {
  const db = getDb();
  const tokens = await db
    .select({
      id: t.id,
      name: t.name,
      prefix: t.prefix,
      client: t.client,
      createdBy: schema.users.name,
      createdAt: t.createdAt,
      expiresAt: t.expiresAt,
      scope: t.scope,
    })
    .from(t)
    // The creator's name through their membership of this workspace (users has no RLS).
    .leftJoin(
      schema.memberships,
      and(
        eq(schema.memberships.userId, t.createdByUserId),
        eq(schema.memberships.workspaceId, scope.workspaceId),
      ),
    )
    .leftJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
    .where(
      and(
        eq(t.workspaceId, scope.workspaceId),
        eq(t.projectId, scope.projectId),
        // Every token that can reach the MCP server; it may hold more scopes besides.
        sql`${BASE_TOKEN_SCOPE} = any(string_to_array(${t.scope}, ' '))`,
        tokenId ? eq(t.id, tokenId) : undefined,
      ),
    )
    .orderBy(desc(t.createdAt));
  if (tokens.length === 0) return [];
  const since = new Date(Date.now() - WEEK_MS);
  const ids = tokens.map((x) => x.id);
  const [week, last] = await Promise.all([
    db
      .select({
        tokenId: q.tokenId,
        questions: count(),
        warned: sql<number>`count(*) filter (where ${q.warned})`.mapWith(Number),
      })
      .from(q)
      .where(
        and(eq(q.workspaceId, scope.workspaceId), inArray(q.tokenId, ids), gte(q.createdAt, since)),
      )
      .groupBy(q.tokenId),
    db
      .select({ tokenId: q.tokenId, at: max(q.createdAt) })
      .from(q)
      .where(and(eq(q.workspaceId, scope.workspaceId), inArray(q.tokenId, ids)))
      .groupBy(q.tokenId),
  ]);
  // The most recently active first; agents still waiting for a first question after them.
  const rows = tokens.map((x) => {
    const w = week.find((r) => r.tokenId === x.id);
    const l = last.find((r) => r.tokenId === x.id)?.at;
    return {
      id: x.id,
      name: x.name,
      prefix: x.prefix,
      client: AgentClient.nullable().catch(null).parse(x.client),
      createdBy: x.createdBy ?? null,
      createdAt: x.createdAt.toISOString(),
      expiresAt: x.expiresAt?.toISOString() ?? null,
      lastQuestionAt: l ? new Date(l).toISOString() : null,
      questions: w?.questions ?? 0,
      warned: w?.warned ?? 0,
      scopes: tokenScopes(x.scope),
    };
  });
  return rows.sort(
    (a, b) =>
      (b.lastQuestionAt ?? "").localeCompare(a.lastQuestionAt ?? "") ||
      b.createdAt.localeCompare(a.createdAt),
  );
}

export async function readAgentsPage(scope: Scope): Promise<AgentsPage> {
  const [agents, recent, rule] = await Promise.all([
    agentRows(scope),
    getDb()
      .select()
      .from(q)
      .where(and(eq(q.workspaceId, scope.workspaceId), eq(q.projectId, scope.projectId)))
      .orderBy(desc(q.createdAt))
      .limit(RECENT),
    readAgentRule(scope),
  ]);
  return { agents, recent: recent.map(toQuestion), rule };
}

/** Reads of a metric that got an answer: not a missing metric, not a failed call. */
const answeredRead = (scope: Scope, envSlug: string, since: Date) =>
  and(
    eq(q.workspaceId, scope.workspaceId),
    eq(q.projectId, scope.projectId),
    eq(q.environmentSlug, envSlug),
    isNotNull(q.metric),
    notInArray(q.outcome, ["no_metric", "error"]),
    gte(q.createdAt, since),
  );

/**
 * One agent: its token, or its name once the token is gone (a revoke sets the token to null). Two
 * tokens may share a name, so a name alone does not tell agents apart.
 */
const agentKey = sql<string>`coalesce(${q.tokenId}::text, 'name:' || ${q.agentName})`;

/** For the Metrics page: per metric, agents' questions about it in this environment, 7 days. */
export async function readMetricAgents(
  scope: Scope,
  envSlug: string,
): Promise<Record<string, MetricAgents>> {
  const rows = await getDb()
    .select({
      metric: q.metric,
      questions: count(),
      agents: sql<number>`count(distinct ${agentKey})`.mapWith(Number),
    })
    .from(q)
    .where(answeredRead(scope, envSlug, new Date(Date.now() - WEEK_MS)))
    .groupBy(q.metric);
  return Object.fromEntries(
    rows.flatMap((r) =>
      r.metric ? [[r.metric, { questions: r.questions, agents: r.agents }]] : [],
    ),
  );
}

/**
 * For a metric's panel: which agents asked about it here in 7 days, and what the latest got. Both
 * reads are grouped in SQL, so a busy metric costs one row per agent, not one per question.
 */
export async function readMetricAgentDetail(
  scope: Scope,
  envSlug: string,
  metric: string,
  heldBack: boolean,
): Promise<NonNullable<MetricDetail["agents"]>> {
  const db = getDb();
  const where = and(
    answeredRead(scope, envSlug, new Date(Date.now() - WEEK_MS)),
    eq(q.metric, metric),
  );
  const [counts, latest] = await Promise.all([
    db
      .select({ key: agentKey, asked: count(), lastAt: max(q.createdAt) })
      .from(q)
      .where(where)
      .groupBy(agentKey),
    db
      .selectDistinctOn([agentKey], {
        key: agentKey,
        tokenId: q.tokenId,
        name: q.agentName,
        outcome: q.outcome,
        held: q.held,
      })
      .from(q)
      .where(where)
      .orderBy(agentKey, desc(q.createdAt)),
  ]);
  const last = new Map(latest.map((r) => [r.key, r]));
  const byAgent = counts.flatMap((c) => {
    const r = last.get(c.key);
    if (!r || !c.lastAt) return [];
    return [
      {
        agentId: r.tokenId,
        name: r.name,
        asked: c.asked,
        lastAt: c.lastAt.toISOString(),
        state: MetricHealthState.catch("broken").parse(r.outcome),
        held: r.held,
      },
    ];
  });
  return {
    questions: counts.reduce((n, c) => n + c.asked, 0),
    heldBack,
    byAgent: byAgent.sort((a, b) => b.asked - a.asked || b.lastAt.localeCompare(a.lastAt)),
  };
}

/** One agent: the metrics it reads, with their health now in the environment it asked about. */
export async function readAgentDetail(scope: Scope, tokenId: string): Promise<AgentDetail | null> {
  const [agent] = await agentRows(scope, tokenId);
  if (!agent) return null;
  const db = getDb();
  const mine = and(eq(q.workspaceId, scope.workspaceId), eq(q.tokenId, tokenId));
  const [asked, questions] = await Promise.all([
    db
      .select({ metric: q.metric, env: q.environmentSlug, asked: count() })
      .from(q)
      .where(
        and(
          mine,
          isNotNull(q.metric),
          isNotNull(q.environmentSlug),
          // A metric that does not exist, or a call that failed, is not one it reads.
          notInArray(q.outcome, ["no_metric", "error"]),
          gte(q.createdAt, new Date(Date.now() - WEEK_MS)),
        ),
      )
      .groupBy(q.metric, q.environmentSlug),
    db.select().from(q).where(mine).orderBy(desc(q.createdAt)).limit(RECENT),
  ]);
  // One metric asked in two environments counts once, in the environment it was asked about most.
  const byMetric = new Map<string, { asked: number; env: string; most: number }>();
  for (const r of asked) {
    if (!r.metric || !r.env) continue;
    const held = byMetric.get(r.metric);
    if (!held) byMetric.set(r.metric, { asked: r.asked, env: r.env, most: r.asked });
    else {
      held.asked += r.asked;
      if (r.asked > held.most) Object.assign(held, { env: r.env, most: r.asked });
    }
  }
  const envs = [...new Set([...byMetric.values()].map((m) => m.env))];
  const health = new Map<string, MetricHealthState>();
  for (const slug of envs) {
    // An environment deleted since it was asked about has no health now; anything else is an error.
    const list = await readMetricList(scope, slug).catch((e: unknown) => {
      if (e instanceof HTTPException && e.status === 404) return null;
      throw e;
    });
    for (const m of list?.metrics ?? []) health.set(`${slug}:${m.name}`, m.health.state);
  }
  return {
    agent,
    metrics: [...byMetric.entries()]
      .map(([name, m]) => ({
        name,
        asked: m.asked,
        environmentSlug: m.env,
        health: health.get(`${m.env}:${name}`) ?? null,
      }))
      .sort((a, b) => b.asked - a.asked || a.name.localeCompare(b.name)),
    questions: questions.map(toQuestion),
  };
}
