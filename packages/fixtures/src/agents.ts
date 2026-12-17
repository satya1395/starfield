import {
  type AgentClient,
  type AgentDetail,
  type AgentOutcome,
  type AgentQuestion,
  type AgentRule,
  type AgentSummary,
  type AgentsPage,
  DEFAULT_AGENT_RULE,
  isHeldBack,
  type MetricAgents,
  type MetricDetail,
  type MetricHealthState,
  type MetricList,
  type MetricPanelSql,
  type MetricPanelSqlQuery,
  type ProjectTokenScope,
} from "@starfield/contracts";
import { metricSqlPanel } from "./metricSql";
import { metricDetail, metricsList } from "./metrics";

/**
 * Agents connected to acme-analytics and the questions they asked the MCP server. The seed writes
 * the same agents and questions as rows; the mocks serve them, plus agents connected in the
 * session (`connectAgent`), which wait for a first question.
 */

export type AgentSample = {
  key: string;
  name: string;
  prefix: string;
  client: AgentClient;
  createdBy: string;
  createdDaysAgo: number;
  expiresInDays: number;
  scopes: ProjectTokenScope[];
};

export const AGENT_SAMPLES: AgentSample[] = [
  {
    key: "claude",
    name: "Claude Code",
    prefix: "sfp_v-Gc0Q…",
    client: "claude_code",
    createdBy: "Uma Torres",
    createdDaysAgo: 2,
    expiresInDays: 88,
    scopes: ["metrics:read", "models:read", "runs:read"],
  },
  {
    key: "release",
    name: "Release checker",
    prefix: "sfp_L5oMR7…",
    client: "other",
    createdBy: "Uma Torres",
    createdDaysAgo: 9,
    expiresInDays: 81,
    scopes: ["metrics:read", "runs:read"],
  },
  {
    key: "finance",
    name: "Finance notebook",
    prefix: "sfp_9QkT2a…",
    client: "cursor",
    createdBy: "Uma Torres",
    createdDaysAgo: 40,
    expiresInDays: 17,
    scopes: ["metrics:read"],
  },
  {
    key: "support",
    name: "Support bot",
    prefix: "sfp_cR8wLx…",
    client: "other",
    createdBy: "Uma Torres",
    createdDaysAgo: 0,
    expiresInDays: 60,
    scopes: ["metrics:read", "models:read"],
  },
];

export type AgentQuestionSample = {
  agent: string;
  minutesAgo: number;
  tool: string;
  metric: string | null;
  /** What a model or run tool asked about. */
  subject: string | null;
  env: "prod" | "staging";
  outcome: AgentOutcome;
  warned: boolean;
  /** Held back by the project's rule (the default holds Broken back). */
  held: boolean;
  detail: string | null;
};

const read = (
  agent: string,
  minutesAgo: number,
  metric: string,
  outcome: AgentOutcome,
  env: "prod" | "staging" = "prod",
): AgentQuestionSample => ({
  agent,
  minutesAgo,
  tool: "read_metric",
  metric,
  subject: null,
  env,
  outcome,
  warned: outcome !== "healthy" && outcome !== "no_metric",
  held: outcome === "broken",
  detail: null,
});
const listed = (agent: string, minutesAgo: number): AgentQuestionSample => ({
  agent,
  minutesAgo,
  tool: "list_metrics",
  metric: null,
  subject: null,
  env: "prod",
  outcome: "listed",
  warned: true,
  held: false,
  detail: "8 metrics, 6 not healthy, 1 held back",
});

/** A model or run tool's call: what it asked about, and its answer in a few words. */
const asked = (
  agent: string,
  minutesAgo: number,
  tool: string,
  subject: string | null,
  detail: string,
): AgentQuestionSample => ({
  agent,
  minutesAgo,
  tool,
  metric: null,
  subject,
  env: "prod",
  outcome: "listed",
  warned: true,
  held: false,
  detail,
});

/**
 * Newest first. The metrics are ones both the seeded project and the mock metric layer define;
 * neither has built Staging, so a metric there is Broken and the default rule holds it back.
 */
export const AGENT_QUESTION_SAMPLES: AgentQuestionSample[] = [
  asked("claude", 1, "lineage", "gross_sales", "4 upstream, 0 downstream, 1 not passing"),
  read("claude", 2, "gross_sales", "old_data"),
  listed("claude", 3),
  asked("release", 60, "failing_tests", null, "1 failing, 1 warning"),
  asked("release", 61, "run_status", null, "run #4812 failed, 1 failed"),
  read("release", 62, "average_order", "old_data"),
  read("release", 63, "new_customers", "broken", "staging"),
  read("claude", 210, "new_customers", "test_warning"),
  { ...read("claude", 211, "average_order", "old_data"), tool: "metric_sql" },
  read("claude", 1450, "gross_sales", "old_data"),
  read("claude", 1452, "orders_placed", "old_data"),
  listed("release", 1500),
  read("claude", 2890, "new_customers", "test_warning"),
  read("finance", 4320, "orders_placed", "old_data"),
  read("finance", 4321, "margin", "no_metric"),
  read("finance", 4330, "gross_sales", "old_data"),
];

const ENV_NAMES = { prod: "Production", staging: "Staging" } as const;
const DAY = 86_400_000;

let connected: AgentSummary[] = [];
let revoked = new Set<string>();

function summaries(now: Date): AgentSummary[] {
  const week = now.getTime() - 7 * DAY;
  const samples = AGENT_SAMPLES.filter((a) => !revoked.has(a.key)).map((a) => {
    const asked = AGENT_QUESTION_SAMPLES.filter((q) => q.agent === a.key);
    const inWeek = asked.filter((q) => now.getTime() - q.minutesAgo * 60_000 >= week);
    const last = asked[0];
    return {
      id: a.key,
      name: a.name,
      prefix: a.prefix,
      client: a.client,
      createdBy: a.createdBy,
      createdAt: new Date(now.getTime() - a.createdDaysAgo * DAY).toISOString(),
      expiresAt: new Date(now.getTime() + a.expiresInDays * DAY).toISOString(),
      lastQuestionAt: last
        ? new Date(now.getTime() - last.minutesAgo * 60_000).toISOString()
        : null,
      questions: inWeek.length,
      warned: inWeek.filter((q) => q.warned).length,
      scopes: a.scopes,
    };
  });
  return [...connected, ...samples].sort(
    (a, b) =>
      (b.lastQuestionAt ?? "").localeCompare(a.lastQuestionAt ?? "") ||
      b.createdAt.localeCompare(a.createdAt),
  );
}

function question(q: AgentQuestionSample, i: number, now: Date): AgentQuestion {
  const agent = AGENT_SAMPLES.find((a) => a.key === q.agent);
  return {
    id: `q${i}`,
    at: new Date(now.getTime() - q.minutesAgo * 60_000).toISOString(),
    agentId: revoked.has(q.agent) ? null : q.agent,
    agentName: agent?.name ?? q.agent,
    tool: q.tool,
    metric: q.metric,
    subject: q.subject,
    environment: ENV_NAMES[q.env],
    environmentSlug: q.env,
    outcome: q.outcome,
    warned: q.warned,
    held: q.held,
    detail: q.detail,
  };
}

let rule: AgentRule = DEFAULT_AGENT_RULE;
export const agentRule = () => rule;
/** The mock's set_agent_rule. */
export function setAgentRule(next: AgentRule) {
  rule = next;
}

const inLastWeek = (q: AgentQuestionSample) => q.minutesAgo <= 7 * 24 * 60;
const answeredRead = (q: AgentQuestionSample, env: string) =>
  q.env === env && q.metric !== null && q.outcome !== "no_metric" && q.outcome !== "error";

/** The Metrics page: the metric layer, agents' questions per metric (7 days) and the rule. */
export function metricsPage(env: string): MetricList {
  const agents: Record<string, MetricAgents> = {};
  for (const q of AGENT_QUESTION_SAMPLES) {
    if (!answeredRead(q, env) || !inLastWeek(q) || !q.metric) continue;
    const names = new Set(
      AGENT_QUESTION_SAMPLES.filter((x) => x.metric === q.metric && answeredRead(x, env)).map(
        (x) => x.agent,
      ),
    );
    agents[q.metric] = { questions: (agents[q.metric]?.questions ?? 0) + 1, agents: names.size };
  }
  return { ...metricsList(env), agents, agentRule: rule };
}

/** A metric's panel: its detail, and which agents asked about it here in 7 days. */
export function metricPanel(name: string, env: string, now = new Date()): MetricDetail | null {
  const d = metricDetail(name, env);
  if (!d) return null;
  const mine = AGENT_QUESTION_SAMPLES.filter(
    (q) => q.metric === name && answeredRead(q, env) && inLastWeek(q),
  );
  const byAgent = new Map<string, NonNullable<MetricDetail["agents"]>["byAgent"][number]>();
  for (const q of mine) {
    const held = byAgent.get(q.agent);
    if (held) held.asked += 1;
    else
      byAgent.set(q.agent, {
        agentId: revoked.has(q.agent) ? null : q.agent,
        name: AGENT_SAMPLES.find((a) => a.key === q.agent)?.name ?? q.agent,
        asked: 1,
        lastAt: new Date(now.getTime() - q.minutesAgo * 60_000).toISOString(),
        state: q.outcome as MetricHealthState,
        held: q.held,
      });
  }
  return {
    ...d,
    agents: {
      questions: mine.length,
      heldBack: isHeldBack(rule, d.health.state),
      byAgent: [...byAgent.values()].sort((a, b) => b.asked - a.asked),
    },
  };
}

/** The SQL section of a metric's panel, under the rule as it stands. */
export const metricPanelSql = (name: string, q: MetricPanelSqlQuery): MetricPanelSql | null =>
  metricSqlPanel(name, q, rule);

export function agentsPage(now = new Date()): AgentsPage {
  return {
    agents: summaries(now),
    recent: AGENT_QUESTION_SAMPLES.map((q, i) => question(q, i, now)),
    rule,
  };
}

export function agentDetail(id: string, now = new Date()): AgentDetail | null {
  const agent = summaries(now).find((a) => a.id === id);
  if (!agent) return null;
  const mine = AGENT_QUESTION_SAMPLES.map((q, i) => ({ q, i })).filter(({ q }) => q.agent === id);
  const counts = new Map<string, { asked: number; env: "prod" | "staging" }>();
  for (const { q } of mine) {
    if (!q.metric || q.outcome === "no_metric" || q.outcome === "error") continue;
    if (now.getTime() - q.minutesAgo * 60_000 < now.getTime() - 7 * DAY) continue;
    const held = counts.get(q.metric);
    counts.set(q.metric, { asked: (held?.asked ?? 0) + 1, env: held?.env ?? q.env });
  }
  const health = (env: string, name: string): MetricHealthState | null =>
    metricsList(env).metrics.find((m) => m.name === name)?.health.state ?? null;
  return {
    agent,
    metrics: [...counts.entries()]
      .map(([name, c]) => ({
        name,
        asked: c.asked,
        environmentSlug: c.env,
        health: health(c.env, name),
      }))
      .sort((a, b) => b.asked - a.asked || a.name.localeCompare(b.name)),
    questions: mine.map(({ q, i }) => question(q, i, now)),
  };
}

/** The mock's create_token for a metrics:read token: an agent that has not asked anything yet. */
export function connectAgent(input: {
  id: string;
  name: string;
  prefix: string;
  client: AgentClient | null;
  days: number;
  scopes: ProjectTokenScope[];
}): string {
  const id = input.id;
  const now = new Date();
  connected = [
    {
      id,
      name: input.name,
      prefix: input.prefix,
      client: input.client,
      createdBy: "Uma Torres",
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + input.days * DAY).toISOString(),
      lastQuestionAt: null,
      questions: 0,
      warned: 0,
      scopes: input.scopes,
    },
    ...connected,
  ];
  return id;
}

export function revokeAgent(id: string) {
  connected = connected.filter((a) => a.id !== id);
  if (AGENT_SAMPLES.some((a) => a.key === id)) revoked = new Set([...revoked, id]);
}

/** Tests start from the samples alone. */
export function resetAgents() {
  connected = [];
  revoked = new Set();
  rule = DEFAULT_AGENT_RULE;
}
