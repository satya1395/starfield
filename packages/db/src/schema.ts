import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Every tenant-owned table carries workspace_id. Row-level security policies (in migrations)
 * filter on `current_setting('app.workspace_id')`, which the API sets per request.
 * Relative times ("18 min ago") are never stored; the API formats them from timestamps.
 */

export const workspaceRole = pgEnum("workspace_role", ["owner", "admin", "member", "service"]);
export const projectRole = pgEnum("project_role", ["admin", "developer", "viewer"]);
export const runStatus = pgEnum("run_status", [
  "queued",
  "running",
  "succeeded",
  "warning",
  "failed",
  "cancelled",
]);
export const runKind = pgEnum("run_kind", ["scheduled", "manual", "ci", "merge"]);
export const stepState = pgEnum("step_state", ["pass", "fail", "run", "skip", "pending", "cancel"]);
export const logLevel = pgEnum("log_level", ["INFO", "WARN", "ERROR"]);
export const connectionType = pgEnum("connection_type", [
  "Snowflake",
  "BigQuery",
  "Databricks",
  "Redshift",
  "Postgres",
  "DuckDB",
]);
export const environmentKind = pgEnum("environment_kind", [
  "production",
  "staging",
  "ci",
  "custom",
]);
export const jobTrigger = pgEnum("job_trigger", [
  "hourly",
  "daily",
  "weekly",
  "cron",
  "pr",
  "merge",
]);
export const channelKind = pgEnum("channel_kind", [
  "slack",
  "pagerduty",
  "email",
  "github",
  "webhook",
  "teams",
]);
export const severity = pgEnum("severity", ["error", "warning", "info"]);
/** How a member authenticates. Mirrors `WorkspaceMember.identity` in @starfield/contracts. */
export const identityKind = pgEnum("identity_kind", ["okta", "sso", "local", "token"]);

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};
const workspaceRef = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });

export const workspaces = pgTable("workspaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  region: text("region").notNull().default("us-east-1"),
  defaultDbtVersion: text("default_dbt_version").notNull().default("1.12"),
  /** IANA zone job schedules and daily summaries run in; each job may override it. */
  timezone: text("timezone").notNull().default("UTC"),
  /** `domain` = anyone with joinDomain in their email joins as member on sign-in; `invite` = invited only. */
  joinPolicy: text("join_policy").notNull().default("invite"),
  joinDomain: text("join_domain"),
  workosOrganizationId: text("workos_organization_id").unique(),
  /** `trial` (limits in TRIAL_LIMITS, @starfield/contracts) or `team` (no platform limits yet). */
  plan: text("plan").notNull().default("trial"),
  /** End of the trial; null on paid plans. Runs and new projects stop once it passes. */
  trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
  /**
   * Per-workspace support knobs, shaped by `WorkspaceOverrides` in @starfield/contracts
   * and read by `planOf` ahead of `TRIAL_LIMITS`. Written only by support (the `/api/staff/*`
   * routes or SQL); null means "every default applies". Never shown to workspace users.
   */
  overrides: jsonb("overrides").$type<Record<string, unknown>>(),
  ...timestamps,
});

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  workosUserId: text("workos_user_id").unique(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  ...timestamps,
});

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: workspaceRole("role").notNull().default("member"),
    identity: identityKind("identity").notNull().default("okta"),
    mfa: boolean("mfa").notNull().default(true),
    groups: jsonb("groups").$type<string[]>().notNull().default([]),
    prefs: jsonb("prefs")
      .$type<{ failures: boolean; digest: boolean; mentions: boolean }>()
      .notNull()
      .default({ failures: true, digest: true, mentions: false }),
    lastActiveAt: timestamp("last_active_at", { withTimezone: true }),
    deprovisionedAt: timestamp("deprovisioned_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex("memberships_workspace_user_idx").on(t.workspaceId, t.userId)],
);

export const teams = pgTable(
  "teams",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    meta: text("meta").notNull().default(""),
    groupName: text("group_name").notNull().default(""),
    ...timestamps,
  },
  (t) => [uniqueIndex("teams_workspace_slug_idx").on(t.workspaceId, t.slug)],
);

export const connections = pgTable(
  "connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    type: connectionType("type").notNull(),
    account: text("account").notNull(),
    region: text("region").notNull().default("us-east-1"),
    role: text("role").notNull().default(""),
    authMethod: text("auth_method").notNull(),
    /** AWS Secrets Manager ARN; the plaintext credential never lives in Postgres. */
    secretArn: text("secret_arn").notNull().default(""),
    /** Per-type, non-secret settings (host, database, user…); see ConnectionDetails. */
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    /** Set when the API last stored credentials for this connection (drives the UI status only). */
    credentialsSetAt: timestamp("credentials_set_at", { withTimezone: true }),
    credentialsSetBy: text("credentials_set_by"),
    /** Project slugs allowed to use the connection; null = all. */
    allowedProjectIds: jsonb("allowed_project_ids").$type<string[] | null>(),
    lastTestAt: timestamp("last_test_at", { withTimezone: true }),
    lastTestStatus: text("last_test_status").notNull().default("never"),
    lastTestMessage: text("last_test_message").notNull().default(""),
    keyExpiresAt: timestamp("key_expires_at", { withTimezone: true }),
    ownerTeam: text("owner_team").notNull().default(""),
    allowed: text("allowed").notNull().default("all teams"),
    ...timestamps,
  },
  (t) => [uniqueIndex("connections_workspace_slug_idx").on(t.workspaceId, t.slug)],
);

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    repoFullName: text("repo_full_name").notNull(),
    repoBranch: text("repo_branch").notNull().default("main"),
    repoSubdirectory: text("repo_subdirectory").notNull().default("/"),
    ownerTeam: text("owner_team").notNull(),
    dbtVersion: text("dbt_version").notNull().default("1.12"),
    timezone: text("timezone").notNull().default("UTC"),
    logRetention: text("log_retention").notNull().default("90d"),
    artifacts: boolean("artifacts").notNull().default(true),
    modelsCount: integer("models_count").notNull().default(0),
    paused: boolean("paused").notNull().default(false),
    archived: boolean("archived").notNull().default(false),
    schedulerPaused: boolean("scheduler_paused").notNull().default(false),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    /**
     * The built-in sample: code baked into the runner image, a temporary DuckDB database per run,
     * click-to-run only. Does not count against the plan's project limit.
     */
    sample: boolean("sample").notNull().default(false),
    /**
     * What agents get for each metric state that is not healthy (contracts' AgentRule). Null:
     * the defaults (send with a warning, hold Broken back).
     */
    agentRule: jsonb("agent_rule").$type<Record<string, string>>(),
    /**
     * The GitHub installation a run's clone token is minted from (docs/GITHUB-APP.md); null for
     * a local checkout, the sample or a seeded repository.
     */
    installationId: bigint("installation_id", { mode: "number" }),
    /**
     * Set when the repository left the installation (or the installation was deleted): the
     * project keeps its history and its next run fails with a sentence instead of a clone error.
     */
    githubDisconnectedAt: timestamp("github_disconnected_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex("projects_workspace_slug_idx").on(t.workspaceId, t.slug)],
);

export const projectGrants = pgTable(
  "project_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** exactly one of userId / groupName is set */
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    groupName: text("group_name"),
    role: projectRole("role").notNull(),
    ...timestamps,
  },
  (t) => [index("project_grants_project_idx").on(t.projectId)],
);

export const environments = pgTable(
  "environments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    kind: environmentKind("kind").notNull(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => connections.id),
    database: text("database").notNull().default(""),
    schema: text("schema").notNull(),
    size: text("size").notNull().default("XS"),
    threads: integer("threads").notNull().default(8),
    role: text("role").notNull().default(""),
    /**
     * Whether runs here write the project's models and lineage. Was inferred from kind (CI did
     * not); explicit so an upgrade probe on another dbt line cannot overwrite the
     * project's graph with a build from a different version.
     */
    contributesToLineage: boolean("contributes_to_lineage").notNull().default(true),
    ...timestamps,
  },
  (t) => [uniqueIndex("environments_project_slug_idx").on(t.projectId, t.slug)],
);

export const channels = pgTable(
  "channels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    kind: channelKind("kind").notNull(),
    target: text("target").notNull().default(""),
    /** Secrets Manager ARN (Slack webhook URL, PagerDuty routing key…); never the value itself. */
    secretArn: text("secret_arn").notNull().default(""),
    ownerTeam: text("owner_team").notNull().default(""),
    allowed: text("allowed").notNull().default("allowed: all projects"),
    ...timestamps,
  },
  (t) => [uniqueIndex("channels_workspace_slug_idx").on(t.workspaceId, t.slug)],
);

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    environmentId: uuid("environment_id")
      .notNull()
      .references(() => environments.id),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    commands: jsonb("commands").$type<string[]>().notNull(),
    trigger: jobTrigger("trigger").notNull().default("daily"),
    cron: text("cron"),
    enabled: boolean("enabled").notNull().default(true),
    threads: integer("threads").notNull().default(8),
    timeout: text("timeout").notNull().default("45 min"),
    generateDocs: boolean("generate_docs").notNull().default(false),
    defer: boolean("defer").notNull().default(false),
    notifyChannelIds: jsonb("notify_channel_ids").$type<string[]>().notNull().default([]),
    nextRunLabel: text("next_run_label").notNull().default(""),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    lastScheduledAt: timestamp("last_scheduled_at", { withTimezone: true }),
    schedulerArn: text("scheduler_arn"),
    /**
     * dbt line this job builds with; null follows the project's pin. Set only on an upgrade
     * probe: the API refuses it unless the job's environment does not contribute to
     * lineage, and on pull-request jobs.
     */
    dbtVersion: text("dbt_version"),
    ...timestamps,
  },
  (t) => [uniqueIndex("jobs_project_slug_idx").on(t.projectId, t.slug)],
);

export const runs = pgTable(
  "runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    jobName: text("job_name").notNull(),
    environmentId: uuid("environment_id")
      .notNull()
      .references(() => environments.id),
    status: runStatus("status").notNull().default("queued"),
    kind: runKind("kind").notNull().default("manual"),
    trigger: text("trigger").notNull(),
    triggeredByUserId: uuid("triggered_by_user_id").references(() => users.id),
    triggeredByLabel: text("triggered_by_label").notNull().default("Scheduler"),
    commands: jsonb("commands").$type<string[]>().notNull(),
    overridden: boolean("overridden").notNull().default(false),
    gitSha: text("git_sha"),
    gitMessage: text("git_message"),
    /** The pull request a `ci` run builds; names its schema in the CI environment. */
    prNumber: integer("pr_number"),
    result: text("result").notNull().default(""),
    progressPct: integer("progress_pct"),
    progressLabel: text("progress_label"),
    durationMs: integer("duration_ms"),
    retries: integer("retries").notNull().default(0),
    fixedOnRetry: boolean("fixed_on_retry").notNull().default(false),
    notified: boolean("notified").notNull().default(false),
    storedFailures: text("stored_failures"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    artifactsPrefix: text("artifacts_prefix"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    runnerId: text("runner_id"),
    /** SHA-256 of the per-run token minted at claim; only that token may report on this run. Cleared at finish. */
    runnerTokenHash: text("runner_token_hash"),
    runnerTokenExpiresAt: timestamp("runner_token_expires_at", { withTimezone: true }),
    /** Runner protocol version the claiming runner spoke; tells when an old version can be retired. */
    runnerProtocol: integer("runner_protocol"),
    cancelRequested: boolean("cancel_requested").notNull().default(false),
    requeues: integer("requeues").notNull().default(0),
    /**
     * Runner tasks started for this run by the queued sweep (ECS launch mode only).
     * Bounded: no relaunch inside the grace window, and the run is failed past the cap, so a run
     * no runner can claim cannot burn Fargate tasks forever.
     */
    launchAttempts: integer("launch_attempts").notNull().default(0),
    lastLaunchedAt: timestamp("last_launched_at", { withTimezone: true }),
    /** GitHub check run opened for a pull-request run; null for every other run. */
    checkRunId: bigint("check_run_id", { mode: "number" }),
    /** Full head SHA the check was opened on (`git_sha` also stores the full SHA; the API
     * mapper truncates it to 7 characters for the UI). */
    checkHeadSha: text("check_head_sha"),
    /** Exact dbt version the run built with, recorded at claim; evidence that outlives job edits. */
    dbtVersion: text("dbt_version"),
    /**
     * The run this one re-runs. A re-run is a new queued run, not a restart: the
     * original row stays exactly as it finished, and this is the only link between them.
     */
    rerunOfRunId: uuid("rerun_of_run_id").references((): AnyPgColumn => runs.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("runs_project_number_idx").on(t.projectId, t.number),
    index("runs_project_created_idx").on(t.projectId, t.createdAt),
  ],
);

export const runSteps = pgTable(
  "run_steps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    index: integer("index").notNull(),
    name: text("name").notNull(),
    command: text("command"),
    state: stepState("state").notNull().default("pending"),
    seconds: integer("seconds").notNull().default(0),
    sub: text("sub").notNull().default(""),
    progress: integer("progress"),
    errors: integer("errors").notNull().default(0),
    warnings: integer("warnings").notNull().default(0),
  },
  (t) => [uniqueIndex("run_steps_run_index_idx").on(t.runId, t.index)],
);

export const runLogs = pgTable(
  "run_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    step: integer("step").notNull(),
    n: integer("n").notNull(),
    ts: text("ts").notNull(),
    level: logLevel("level").notNull().default("INFO"),
    msg: text("msg").notNull(),
    hl: boolean("hl").notNull().default(false),
    /** Routine lines are stored but collapsed in the UI; group id ties them together. */
    collapseGroup: integer("collapse_group"),
  },
  (t) => [index("run_logs_run_step_idx").on(t.runId, t.step, t.n)],
);

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    severity: severity("severity").notNull().default("info"),
    text: text("text").notNull(),
    rule: text("rule").notNull().default(""),
    channel: text("channel").notNull().default(""),
    to: text("to").notNull().default(""),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("notifications_workspace_created_idx").on(t.workspaceId, t.createdAt)],
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    actorUserId: uuid("actor_user_id").references(() => users.id),
    actorLabel: text("actor_label").notNull(),
    tag: text("tag").notNull(),
    text: text("text").notNull(),
    projectSlug: text("project_slug").notNull().default("workspace"),
    source: text("source").notNull().default("UI"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_events_workspace_created_idx").on(t.workspaceId, t.createdAt)],
);

// ---------------------------------------------------------------------------
// Step 5b: quality, sources, issues, alerts, repository, settings, governance
// ---------------------------------------------------------------------------

export const testStatus = pgEnum("test_status", ["fail", "warn", "pass"]);
export const freshnessState = pgEnum("freshness_state", ["fresh", "stale", "error"]);
export const issueStatus = pgEnum("issue_status", ["open", "muted", "resolved"]);
export const issueSeverity = pgEnum("issue_severity", ["error", "warning"]);

const projectRef = () =>
  uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" });

export const models = pgTable(
  "models",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    projectId: projectRef(),
    name: text("name").notNull(),
    path: text("path").notNull().default(""),
    materialization: text("materialization").notNull().default("view"),
    folder: text("folder").notNull().default(""),
    downstream: integer("downstream").notNull().default(0),
    hasTests: boolean("has_tests").notNull().default(true),
    suggestedTests: jsonb("suggested_tests").$type<string[]>().notNull().default([]),
    // --- from the manifest.json of the run that last built the project (0013) ---
    /** dbt's `unique_id` (`model.pkg.name`, `seed.…`, `snapshot.…`, `source.…`); "" until ingested. */
    uniqueId: text("unique_id").notNull().default(""),
    description: text("description").notNull().default(""),
    /** Warehouse schema the node materialises into, as dbt resolved it. */
    schema: text("schema").notNull().default(""),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    owner: text("owner").notNull().default(""),
    columns: jsonb("columns")
      .$type<{ name: string; type: string; description: string; tests: string[] }[]>()
      .notNull()
      .default([]),
    /** Parent `unique_id`s — the lineage edges, kept on the row rather than in a join table. */
    upstream: jsonb("upstream").$type<string[]>().notNull().default([]),
    rawSql: text("raw_sql").notNull().default(""),
    compiledSql: text("compiled_sql").notNull().default(""),
    // --- last execution, from run_results of the run that built it ---
    lastBuiltRunId: uuid("last_built_run_id").references(() => runs.id, { onDelete: "set null" }),
    lastBuiltAt: timestamp("last_built_at", { withTimezone: true }),
    lastStatus: text("last_status").notNull().default(""),
    lastRows: integer("last_rows"),
    lastDurationMs: integer("last_duration_ms"),
    ...timestamps,
  },
  (t) => [uniqueIndex("models_project_name_idx").on(t.projectId, t.name)],
);

export const tests = pgTable(
  "tests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    projectId: projectRef(),
    name: text("name").notNull(),
    model: text("model").notNull(),
    type: text("type").notNull(),
    severity: text("severity").notNull().default("error"),
    status: testStatus("status").notNull().default("pass"),
    rows: integer("rows").notNull().default(0),
    /** 14 chars g/w/f oldest → newest, maintained by the runner. */
    history: text("history").notNull().default("gggggggggggggg"),
    muted: boolean("muted").notNull().default(false),
    description: text("description").notNull().default(""),
    file: text("file").notNull().default(""),
    owner: text("owner").notNull().default(""),
    config: jsonb("config").$type<{ key: string; value: string }[]>().notNull().default([]),
    /** The SQL dbt last compiled for this test, from the manifest; "" until a run reports it. */
    compiledSql: text("compiled_sql").notNull().default(""),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex("tests_project_name_idx").on(t.projectId, t.name)],
);

/**
 * The project's metric layer: one row per metric in dbt's semantic layer, from the manifest of the
 * environments that record lineage (like `models`). A metric's health is never stored: it is read
 * from the latest results of the models it is built on, per environment (`lib/metricLayer.ts`).
 */
export const metrics = pgTable(
  "metrics",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    projectId: projectRef(),
    name: text("name").notNull(),
    /** dbt's `unique_id` (`metric.pkg.name`). */
    uniqueId: text("unique_id").notNull().default(""),
    label: text("label").notNull().default(""),
    description: text("description").notNull().default(""),
    /** dbt's metric type: simple, ratio, derived, cumulative or conversion. */
    type: text("type").notNull().default("simple"),
    /** The definition in one line (`sum(amount)`, `gross_sales / orders_placed`). */
    formula: text("formula").notNull().default(""),
    /** The metric's own filter, as written in its YAML; "" when it has none. */
    filter: text("filter").notNull().default(""),
    timeDimension: text("time_dimension").notNull().default(""),
    /** Dimensions it can be split by, from the semantic models it reads. */
    dimensions: jsonb("dimensions").$type<string[]>().notNull().default([]),
    /** `unique_id`s of the models it is built on, through its semantic models and input metrics. */
    models: jsonb("models").$type<string[]>().notNull().default([]),
    /** Names of the metrics it is computed from (ratio and derived metrics). */
    inputs: jsonb("inputs").$type<string[]>().notNull().default([]),
    owner: text("owner").notNull().default(""),
    /** Repo-relative path of the YAML file that declares it. */
    file: text("file").notNull().default(""),
    ...timestamps,
  },
  (t) => [uniqueIndex("metrics_project_name_idx").on(t.projectId, t.name)],
);

export const sources = pgTable(
  "sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    projectId: projectRef(),
    name: text("name").notNull(),
    loader: text("loader").notNull(),
    schedule: text("schedule").notNull().default(""),
    lagMinutes: integer("lag_minutes").notNull().default(0),
    warnAfter: text("warn_after").notNull().default("2h"),
    errorAfter: text("error_after").notNull().default("12h"),
    lastLoadedAt: timestamp("last_loaded_at", { withTimezone: true }),
    rows: text("rows").notNull().default(""),
    usedBy: integer("used_by").notNull().default(0),
    file: text("file").notNull().default(""),
    loadedAtField: text("loaded_at_field").notNull().default(""),
    columns: integer("columns").notNull().default(0),
    downstream: jsonb("downstream").$type<string[]>().notNull().default([]),
    note: text("note").notNull().default(""),
    history: text("history").notNull().default("gggggggggggggggggggggggg"),
    /** Alerts for this source are suppressed until this instant (read by alerts/evaluate.ts). */
    snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex("sources_project_name_idx").on(t.projectId, t.name)],
);

export const issues = pgTable(
  "issues",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    projectId: projectRef(),
    key: text("key").notNull(),
    title: text("title").notNull(),
    kind: text("kind").notNull(),
    severity: issueSeverity("severity").notNull(),
    status: issueStatus("status").notNull().default("open"),
    count: integer("count").notNull().default(1),
    trend: text("trend").notNull().default("00000000000001"),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    jobs: jsonb("jobs").$type<string[]>().notNull().default([]),
    models: jsonb("models").$type<string[]>().notNull().default([]),
    regressed: boolean("regressed").notNull().default(false),
    example: text("example").notNull().default(""),
    full: text("full").notNull().default(""),
    hint: text("hint").notNull().default(""),
    occurrences: jsonb("occurrences")
      .$type<{ runNumber: number; job: string; at: string }[]>()
      .notNull()
      .default([]),
    more: integer("more").notNull().default(0),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    /** Muted until this instant; the engine reopens the issue once it passes. */
    mutedUntil: timestamp("muted_until", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex("issues_project_key_idx").on(t.projectId, t.key)],
);

export const alertRules = pgTable(
  "alert_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    projectId: projectRef(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    event: text("event").notNull(),
    severity: text("severity").notNull().default("any"),
    jobs: jsonb("jobs").$type<string[]>().notNull().default([]),
    selector: text("selector").notNull().default(""),
    channelIds: jsonb("channel_ids").$type<string[]>().notNull().default([]),
    throttle: text("throttle").notNull().default("once per issue"),
    threshold: text("threshold").notNull().default("10m"),
    enabled: boolean("enabled").notNull().default(true),
    lastFiredAt: timestamp("last_fired_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex("alert_rules_project_slug_idx").on(t.projectId, t.slug)],
);

export const alertDeliveries = pgTable(
  "alert_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    projectId: projectRef(),
    severity: severity("severity").notNull().default("info"),
    text: text("text").notNull(),
    rule: text("rule").notNull(),
    channel: text("channel").notNull(),
    /** Whether the channel accepted the message; `text` carries the failure detail when false. */
    ok: boolean("ok").notNull().default(true),
    /** Run the alert was raised for; null for channel test sends. */
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("alert_deliveries_project_created_idx").on(t.projectId, t.createdAt)],
);

/** GitHub-derived cache for the Repository screen (refreshed by webhooks in step 6). */
export const repositories = pgTable("repositories", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: workspaceRef(),
  projectId: projectRef().unique(),
  installation: text("installation").notNull().default(""),
  sha: text("sha").notNull().default(""),
  packages: jsonb("packages").$type<string[]>().notNull().default([]),
  webhook: text("webhook").notNull().default(""),
  syncingUntil: timestamp("syncing_until", { withTimezone: true }),
  branches: jsonb("branches").$type<{ name: string; note: string }[]>().notNull().default([]),
  deliveries: jsonb("deliveries")
    .$type<{ event: string; description: string; code: number; at: string }[]>()
    .notNull()
    .default([]),
  commits: jsonb("commits")
    .$type<
      {
        sha: string;
        message: string;
        author: string;
        initials: string;
        when: string;
        run: string | null;
        status: string | null;
      }[]
    >()
    .notNull()
    .default([]),
  pulls: jsonb("pulls")
    .$type<
      {
        number: number;
        title: string;
        author: string;
        models: number;
        ci: "passed" | "failed" | "running";
      }[]
    >()
    .notNull()
    .default([]),
  deployKey: text("deploy_key").notNull().default(""),
  permissions: text("permissions").notNull().default(""),
  installedBy: text("installed_by").notNull().default(""),
  ...timestamps,
});

export const projectEnvVars = pgTable(
  "project_env_vars",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    projectId: projectRef(),
    key: text("key").notNull(),
    /** Plain values inline; secrets hold a Secrets Manager ARN and are masked in the API. */
    value: text("value").notNull().default(""),
    secret: boolean("secret").notNull().default(false),
    ...timestamps,
  },
  (t) => [uniqueIndex("project_env_vars_key_idx").on(t.projectId, t.key)],
);

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    /** null = workspace-wide token */
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    hash: text("hash").notNull().default(""),
    /** One or more scopes, space-separated (`metrics:read models:read`); see contracts. */
    scope: text("scope").notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    /** The current minute of calls and how many it holds, for the limit on agents. */
    windowStartedAt: timestamp("window_started_at", { withTimezone: true }),
    windowCalls: integer("window_calls").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** For agent tokens: where the agent runs (claude_code, cursor, other); null for others. */
    client: text("client"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("api_tokens_workspace_idx").on(t.workspaceId),
    // Authentication looks a token up by its hash; seeded and legacy rows have none.
    uniqueIndex("api_tokens_hash_idx").on(t.hash).where(sql`${t.hash} <> ''`),
  ],
);

/**
 * One tool call an agent made through the MCP server, with what it was told. Written next to the
 * audit row, as fields the Agents page can count. The token's name is copied so a revoked agent's
 * questions keep their name.
 */
export const agentQuestions = pgTable(
  "agent_questions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    tokenId: uuid("token_id").references(() => apiTokens.id, { onDelete: "set null" }),
    agentName: text("agent_name").notNull(),
    tool: text("tool").notNull(),
    /** The metric read_metric or metric_sql was asked for; null for list_metrics. */
    metric: text("metric"),
    /** What a model or run tool asked about: a model's name, a search, a run number. */
    subject: text("subject"),
    /** The environment's slug and name; null when the call failed before choosing one. */
    environmentSlug: text("environment_slug"),
    environmentName: text("environment_name"),
    /** A metric health state, or listed, no_metric, error. */
    outcome: text("outcome").notNull(),
    /** The answer carried at least one metric that is not healthy. */
    warned: boolean("warned").notNull().default(false),
    /** The metric was held back by the project's rule. */
    held: boolean("held").notNull().default(false),
    /** list_metrics: "8 metrics, 6 not healthy"; an error's message. */
    detail: text("detail"),
    /** metric_sql: the SQL the agent was given. */
    sql: text("sql"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agent_questions_project_created_idx").on(t.projectId, t.createdAt),
    index("agent_questions_token_created_idx").on(t.tokenId, t.createdAt),
  ],
);

export const invites = pgTable(
  "invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role").notNull().default("member"),
    /** Random url-safe secret in the invitation link; generated in code, never guessable. */
    token: text("token").notNull().unique(),
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true })
      .notNull()
      .default(sql`now() + interval '7 days'`),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    declinedAt: timestamp("declined_at", { withTimezone: true }),
    /** Project grants the invitation carries: `{ projectId, role }[]`. */
    grants: jsonb("grants")
      .$type<{ projectId: string; role: "admin" | "developer" | "viewer" }[]>()
      .notNull()
      .default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("invites_workspace_idx").on(t.workspaceId), index("invites_email_idx").on(t.email)],
);

export const groups = pgTable(
  "groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    name: text("name").notNull(),
    oktaId: text("okta_id").notNull().default(""),
    people: integer("people").notNull().default(0),
    mappings: jsonb("mappings")
      .$type<{ project: string; role: "admin" | "developer" | "viewer" }[]>()
      .notNull()
      .default([]),
    syncedAt: timestamp("synced_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex("groups_workspace_name_idx").on(t.workspaceId, t.name)],
);

export const serviceAccounts = pgTable("service_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: workspaceRef(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  owner: text("owner").notNull().default(""),
  tokens: integer("tokens").notNull().default(1),
  scopes: text("scopes").notNull().default(""),
  enabled: boolean("enabled").notNull().default(true),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  ...timestamps,
});

export const accessRequests = pgTable("access_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: workspaceRef(),
  requester: text("requester").notNull(),
  email: text("email").notNull(),
  team: text("team").notNull().default(""),
  projectSlug: text("project_slug").notNull(),
  role: projectRole("role").notNull(),
  reason: text("reason").notNull().default(""),
  external: boolean("external").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const budgets = pgTable("budgets", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: workspaceRef(),
  team: text("team").notNull(),
  projects: text("projects").notNull().default(""),
  spend: integer("spend_tenths").notNull().default(0),
  budget: integer("budget").notNull().default(0),
  alert: boolean("alert").notNull().default(false),
});

/**
 * One GitHub App installation, owned by exactly one workspace (docs/GITHUB-APP.md). The
 * installation id is GitHub's and is the primary key, so a second workspace cannot claim it.
 * No repository inventory is kept: the wizard searches GitHub live.
 */
export const githubInstallations = pgTable(
  "github_installations",
  {
    installationId: bigint("installation_id", { mode: "number" }).primaryKey(),
    workspaceId: workspaceRef(),
    /** The org or user the App is installed on, e.g. "satya1395". */
    accountLogin: text("account_login").notNull(),
    /** "Organization" | "User". */
    accountType: text("account_type").notNull().default("Organization"),
    /** "all" | "selected" — which repository search strategy the wizard uses. */
    repositorySelection: text("repository_selection").notNull().default("selected"),
    /** Repositories the installation covers; refreshed by webhooks, shown on Get started. */
    repositoryCount: integer("repository_count").notNull().default(0),
    /** GitHub suspends an installation rather than deleting it; null = live. */
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
    connectedBy: uuid("connected_by").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("github_installations_workspace_idx").on(t.workspaceId)],
);

export const workspaceSettings = pgTable("workspace_settings", {
  workspaceId: workspaceRef().primaryKey(),
  sso: jsonb("sso")
    .$type<{
      provider: string;
      domains: string;
      requireSso: boolean;
      scim: boolean;
      jit: boolean;
    }>()
    .notNull(),
  security: jsonb("security")
    .$type<{
      session: string;
      secrets: string;
      allowlist: string;
      approval: boolean;
      requireCi: boolean;
      noOverrides: boolean;
      rotation: boolean;
    }>()
    .notNull(),
  streams: jsonb("streams")
    .$type<{ id: string; name: string; target: string; enabled: boolean }[]>()
    .notNull()
    .default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Step 6: runner results and artifacts
// ---------------------------------------------------------------------------

export const runResults = pgTable(
  "run_results",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    step: integer("step").notNull(),
    uniqueId: text("unique_id").notNull(),
    type: text("type").notNull(),
    name: text("name").notNull(),
    status: text("status").notNull(),
    executionMs: integer("execution_ms").notNull().default(0),
    rows: integer("rows"),
    failures: integer("failures"),
    /** Source nodes only: dbt's freshness age in minutes. `rows` means rows and stays null here. */
    freshnessMinutes: integer("freshness_minutes"),
    /** Source nodes only: dbt's `max_loaded_at` for the source, as the runner reported it. */
    maxLoadedAt: timestamp("max_loaded_at", { withTimezone: true }),
    message: text("message").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("run_results_run_idx").on(t.runId)],
);

export const artifacts = pgTable(
  "artifacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    size: integer("size").notNull().default(0),
    storageKey: text("storage_key").notNull(),
    contentType: text("content_type").notNull().default("application/octet-stream"),
    /**
     * On a `manifest.json` that was parsed: the tables its metrics can read, by full name, with the
     * `unique_id` of the model that builds each. Null on every other file.
     */
    tables: jsonb("tables").$type<Record<string, string>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("artifacts_run_name_idx").on(t.runId, t.name)],
);

/**
 * Compute a workspace used: one row per finished runner-executed run, written when the run
 * closes. Kept apart from `runs` so deleting a project (or its runs) never gives minutes back.
 */
export const usageRecords = pgTable(
  "usage_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    projectSlug: text("project_slug").notNull().default(""),
    /** Run duration rounded up to whole minutes, at least 1. */
    minutes: integer("minutes").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("usage_records_workspace_created_idx").on(t.workspaceId, t.createdAt),
    uniqueIndex("usage_records_run_idx").on(t.runId),
  ],
);

/** One `dbt debug` against a connection, executed by a runner task. */
export const connectionTests = pgTable(
  "connection_tests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceRef(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("queued"),
    message: text("message").notNull().default(""),
    requestedBy: text("requested_by").notNull().default(""),
    runnerId: text("runner_id"),
    runnerTokenHash: text("runner_token_hash"),
    runnerTokenExpiresAt: timestamp("runner_token_expires_at", { withTimezone: true }),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("connection_tests_connection_idx").on(t.connectionId, t.createdAt)],
);
