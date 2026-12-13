import type {
  AttentionItem,
  HomeSummary,
  Me,
  Notification,
  ProjectDetail,
  ProjectSummary,
  SearchIndex,
} from "@starfield/contracts";

/**
 * In-memory fixture state for the mock API. Shapes follow @starfield/contracts so the
 * real API can replace handlers one endpoint at a time. Mutations (trigger run,
 * mark read) update this state so the UI behaves like the real thing.
 */

export const me: Me = {
  user: { id: "u_uma", name: "Uma Torres", email: "uma@acme.example", initials: "UT" },
  workspaces: [
    { id: "ws_acme", slug: "acme-data", name: "Acme Data", role: "admin" },
    { id: "ws_lab", slug: "acme-labs", name: "Acme Labs", role: "member" },
  ],
};

export const workspaces = {
  "acme-data": { id: "ws_acme", slug: "acme-data", name: "Acme Data" },
  "acme-labs": { id: "ws_lab", slug: "acme-labs", name: "Acme Labs" },
} as const;

export const projects: Record<string, ProjectSummary[]> = {
  "acme-data": [
    {
      id: "p_analytics",
      slug: "acme-analytics",
      name: "acme-analytics",
      health: "failing",
      lastRun: { status: "failed", when: "18 min ago", job: "daily_build" },
      openIssues: 9,
      ownerTeam: "Data Platform",
    },
    {
      id: "p_finance",
      slug: "finance-dw",
      name: "finance-dw",
      health: "healthy",
      lastRun: { status: "succeeded", when: "1 h ago", job: "nightly" },
      openIssues: 0,
      ownerTeam: "Finance Analytics",
    },
    {
      id: "p_mkt",
      slug: "marketing-attribution",
      name: "marketing-attribution",
      health: "warning",
      lastRun: { status: "warning", when: "3 h ago", job: "hourly_attribution" },
      openIssues: 2,
      ownerTeam: "Growth",
    },
    {
      id: "p_ml",
      slug: "ml-features",
      name: "ml-features",
      health: "running",
      lastRun: { status: "running", when: "just now", job: "feature_refresh" },
      openIssues: 1,
      ownerTeam: "ML Platform",
    },
    {
      id: "p_legacy",
      slug: "legacy-reporting",
      name: "legacy-reporting",
      health: "paused",
      lastRun: { status: "succeeded", when: "12 d ago", job: "weekly" },
      openIssues: 0,
      ownerTeam: "BI",
    },
  ],
  "acme-labs": [
    {
      id: "p_sandbox",
      slug: "sandbox",
      name: "sandbox",
      health: "healthy",
      lastRun: null,
      openIssues: 0,
      ownerTeam: "Labs",
    },
  ],
};

const environments: ProjectDetail["environments"] = [
  {
    id: "env_prod",
    slug: "prod",
    name: "Production",
    kind: "production",
    connection: "snowflake-prod",
    schema: "ANALYTICS",
    lastRunAt: "18 min ago",
    threads: 8,
  },
  {
    id: "env_staging",
    slug: "staging",
    name: "Staging",
    kind: "staging",
    connection: "snowflake-dev",
    schema: "ANALYTICS_STAGING",
    lastRunAt: "2 h ago",
    threads: 8,
  },
  {
    id: "env_ci",
    slug: "ci",
    name: "CI",
    kind: "ci",
    connection: "snowflake-dev",
    schema: "PR_<number>",
    lastRunAt: "41 min ago",
    threads: 8,
  },
];

export function projectDetail(workspace: string, slug: string): ProjectDetail | null {
  const ws = workspaces[workspace as keyof typeof workspaces];
  const summary = projects[workspace]?.find((p) => p.slug === slug);
  if (!ws || !summary) return null;
  return {
    workspace: ws,
    project: {
      id: summary.id,
      workspaceId: ws.id,
      slug: summary.slug,
      name: summary.name,
      repository: {
        provider: "github",
        fullName: `acme/${summary.slug}`,
        branch: "main",
        subdirectory: "",
      },
      description: "",
      ownerTeam: summary.ownerTeam,
      paused: summary.health === "paused",
      archived: summary.health === "archived",
    },
    environments: slug === "acme-analytics" ? environments : environments.slice(0, 2),
    dbtVersion: "1.9.11",
    dbtLine: "1.9",
    syncedAgo: "2 min ago",
    // Mock mode signs you in as someone who may change things; a test that wants the read-only
    // screen overrides this handler with `role: "viewer"`.
    role: "admin",
  };
}

// --- Runs live in ./runs (list + detail state machine) ------------------
import { runsForEnv, startRun } from "./runs";

export { startRun };

// --- Home ------------------------------------------------------------------

const attentionProd: AttentionItem[] = [
  {
    id: "att_tests",
    kind: "tests",
    severity: "error",
    title: "2 tests failing since run #4812",
    body: "not_null_orders_customer_id · unique_payments_id · blocking fct_orders and 3 downstream models",
    primary: { label: "Open run #4812", to: "runs/run_4812" },
    secondary: { label: "Snooze 1h", action: "snooze" },
  },
  {
    id: "att_stripe",
    kind: "source",
    severity: "warning",
    title: "stripe.payments is stale",
    body: "Last loaded 14 h ago · SLA 6 h · hourly_freshness has warned 3 times",
    primary: { label: "View source", to: "sources" },
    secondary: { label: "Snooze 1h", action: "snooze" },
  },
  {
    id: "att_key",
    kind: "credential",
    severity: "warning",
    title: "snowflake-prod key pair expires in 6 days",
    body: "Rotate the key in Workspace → Connections before Sep 10",
    primary: { label: "Rotate key", to: "environments" },
    secondary: { label: "Remind me later", action: "remind" },
  },
];

export function homeSummary(env: string): HomeSummary {
  const runs = runsForEnv(env);
  const running = runs.some((r) => r.status === "running");
  const lastRun = runs.find((r) => r.status !== "running") ?? null;
  const isProd = env === "prod";
  return {
    attention: isProd ? attentionProd : [],
    lastRun,
    failingTests: isProd
      ? [
          { name: "not_null_orders_customer_id", model: "orders", rows: 214 },
          { name: "unique_stg_payments_payment_id", model: "stg_payments", rows: 3 },
        ]
      : [],
    failingSince: isProd ? { label: "#4812", runId: "run_4812", when: "18m ago" } : null,
    scheduled: isProd
      ? [
          {
            id: "job_hourly",
            name: "hourly_freshness",
            next: "in 22 min",
            cron: "0 * * * *",
            at: "15:00",
          },
          {
            id: "job_daily",
            name: "daily_build",
            next: running ? "Running now" : "Tomorrow",
            cron: "0 6 * * *",
            at: running ? null : "06:00",
          },
          {
            id: "job_weekly",
            name: "weekly_full_refresh",
            next: "Sun",
            cron: "0 2 * * 0",
            at: "02:00",
          },
        ]
      : [
          {
            id: "job_staging",
            name: "staging_build",
            next: running ? "Running now" : "in 3 h 40 m",
            cron: "0 */4 * * *",
            at: running ? null : "16:00",
          },
        ],
    ci: isProd ? { branch: "main", label: "slim builds" } : null,
    schedulerPaused: false,
    mainJob: isProd
      ? { id: "job_daily", name: "daily_build" }
      : { id: "job_staging", name: "staging_build" },
    tiles: isProd
      ? {
          tests: { pass: 316, warn: 4, fail: 2, total: 322 },
          freshness: {
            fresh: 11,
            total: 12,
            rows: [
              { name: "stripe.payments", age: "7h ago", state: "stale" },
              { name: "shopify.orders", age: "12m ago", state: "fresh" },
              { name: "hubspot.contacts", age: "31m ago", state: "fresh" },
            ],
          },
          duration: {
            job: "daily_build",
            medianMs: 352_000,
            priorMedianMs: 326_000,
            points: [
              318_000, 322_000, 330_000, 325_000, 341_000, 336_000, 348_000, 344_000, 352_000,
              349_000, 358_000, 355_000, 361_000, 401_000,
            ],
            since: "Aug 21",
            slowest: { name: "fct_orders", ms: 108_000 },
          },
        }
      : { tests: null, freshness: null, duration: null },
    strip: runs
      .filter((r) => r.status !== "running" && r.status !== "queued")
      .slice(0, 14)
      .reverse()
      .map((r) => ({ id: r.id, status: r.status })),
  };
}

// --- Notifications & search ----------------------------------------------

export const notifications: Notification[] = [
  {
    id: "n1",
    severity: "error",
    text: "daily_build #4812 failed · 2 tests failed",
    rule: "Run failed",
    channel: "#data-alerts",
    when: "18 min ago",
    to: "runs/run_4812",
    projectSlug: "acme-analytics",
    read: false,
  },
  {
    id: "n2",
    severity: "warning",
    text: "stripe.payments stale for 14 h",
    rule: "Source stale",
    channel: "#data-alerts",
    when: "38 min ago",
    to: "sources",
    projectSlug: "acme-analytics",
    read: false,
  },
  {
    id: "n3",
    severity: "warning",
    text: "snowflake-prod key pair expires in 6 days",
    rule: "Credential expiry",
    channel: "email",
    when: "3 h ago",
    to: "environments",
    projectSlug: "acme-analytics",
    read: false,
  },
  {
    id: "n4",
    severity: "info",
    text: "ci_pr_1284 succeeded · 31 models",
    rule: "CI finished",
    channel: "GitHub check",
    when: "41 min ago",
    to: "runs/run_4810",
    projectSlug: "acme-analytics",
    read: true,
  },
  {
    id: "n5",
    severity: "info",
    text: "Nikhil invited you to marketing-attribution as Developer",
    rule: "Membership",
    channel: "in-app",
    when: "yesterday",
    to: "settings",
    projectSlug: "marketing-attribution",
    read: true,
  },
];

export const searchIndex: SearchIndex = {
  jobs: [
    { id: "job_daily", name: "daily_build", meta: "Daily at 06:00 · Production" },
    { id: "job_hourly", name: "hourly_freshness", meta: "Hourly · Production" },
    { id: "job_weekly", name: "weekly_full_refresh", meta: "Sunday 02:00 · Production" },
    { id: "job_staging", name: "staging_build", meta: "Every 6 h · Staging" },
  ],
  runs: runsForEnv("prod").map((r) => ({
    id: r.id,
    label: `#${r.number} · ${r.job}`,
    meta: `${r.status} · ${r.when}`,
  })),
  tests: [
    { id: "t1", name: "not_null_orders_customer_id", model: "fct_orders" },
    { id: "t2", name: "unique_payments_id", model: "stg_stripe__payments" },
    { id: "t3", name: "accepted_values_orders_status", model: "fct_orders" },
    { id: "t4", name: "relationships_orders_customers", model: "fct_orders" },
  ],
  sources: [
    { id: "s1", name: "stripe.payments", loader: "Fivetran" },
    { id: "s2", name: "salesforce.accounts", loader: "Fivetran" },
    { id: "s3", name: "postgres.orders", loader: "Airbyte" },
  ],
  models: [
    { id: "m1", name: "fct_orders", path: "models/marts/fct_orders.sql" },
    { id: "m2", name: "dim_customers", path: "models/marts/dim_customers.sql" },
    {
      id: "m3",
      name: "stg_stripe__payments",
      path: "models/staging/stripe/stg_stripe__payments.sql",
    },
    { id: "m4", name: "int_orders_joined", path: "models/intermediate/int_orders_joined.sql" },
  ],
};
