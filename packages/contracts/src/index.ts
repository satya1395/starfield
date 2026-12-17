import { z } from "zod";
import dbtVersions from "../dbt-versions.json" with { type: "json" };

/**
 * Domain contracts shared by web and api. These are the wire shapes; the database
 * schema in @starfield/db may differ (secrets, internal columns).
 */

// ---------------------------------------------------------------------------
// dbt lines
// ---------------------------------------------------------------------------

/**
 * A project pins a dbt *line* (minor version) from the list the runner image ships; the
 * executor picks `/opt/dbt/<line>/bin/dbt`. Patch releases inside a line apply with the next
 * image. New projects get `DBT_DEFAULT_LINE`; a line lives at least 12 months after the next
 * one ships and its retirement is announced in the product 90 days ahead
 * (docs/RELEASES.md rule 4). The numbers come from `dbt-versions.json`, the single source the
 * image, the API and the UI all read, so the UI can show "1.12 · dbt 1.12.4".
 */
export const DbtLine = z.enum(["1.9", "1.10", "1.11", "1.12"]);
export type DbtLine = z.infer<typeof DbtLine>;

export interface DbtLineInfo {
  /** Exact dbt-core version this line resolves to today. */
  dbt: string;
  /** ISO date the line stops being offered, or null while it has no retirement date. */
  retires: string | null;
  adapters: Record<string, string>;
}

export const DBT_LINES: Record<DbtLine, DbtLineInfo> = dbtVersions.lines;
export const DBT_DEFAULT_LINE = dbtVersions.default as DbtLine;
/** Newest first, the order the UI lists them. */
export const DBT_LINE_ORDER: DbtLine[] = [...DbtLine.options].reverse();

/** The version a line resolves to today, shown next to the line everywhere. */
export const dbtVersionOf = (line: DbtLine): string => DBT_LINES[line].dbt;

/**
 * Old rows and fixtures still carry values from before the list existed ("1.8", "workspace
 * default"); anything not offered resolves to the default line.
 */
export const asDbtLine = (v: string | null | undefined): DbtLine =>
  DbtLine.safeParse(v).success ? (v as DbtLine) : DBT_DEFAULT_LINE;

/** Warehouse kinds a connection can point at. Declared early: several read models use it. */
export const ConnectionType = z.enum([
  "Snowflake",
  "BigQuery",
  "Databricks",
  "Redshift",
  "Postgres",
  "DuckDB",
]);
export type ConnectionType = z.infer<typeof ConnectionType>;

export const RunStatus = z.enum([
  "queued",
  "running",
  "succeeded",
  "warning",
  "failed",
  "cancelled",
]);
export type RunStatus = z.infer<typeof RunStatus>;

export const WorkspaceRole = z.enum(["owner", "admin", "member", "service"]);
export type WorkspaceRole = z.infer<typeof WorkspaceRole>;

export const ProjectRole = z.enum(["admin", "developer", "viewer"]);
export type ProjectRole = z.infer<typeof ProjectRole>;

export const Workspace = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  region: z.string(),
  defaultDbtVersion: z.string(),
});
export type Workspace = z.infer<typeof Workspace>;

export const Project = z.object({
  id: z.string(),
  workspaceId: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string().default(""),
  repository: z.object({
    provider: z.literal("github"),
    fullName: z.string(),
    branch: z.string(),
    subdirectory: z.string(),
  }),
  ownerTeam: z.string(),
  paused: z.boolean().default(false),
  archived: z.boolean().default(false),
});
export type Project = z.infer<typeof Project>;

/** A connection is a workspace-level credential reference. Secrets never appear here. */
export const Connection = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  type: z.enum(["snowflake", "bigquery", "databricks", "redshift", "postgres"]),
  account: z.string(),
  authMethod: z.enum(["keypair", "password", "oauth", "service_account"]),
  keyExpiresAt: z.string().datetime().nullable(),
  ownerTeam: z.string(),
});
export type Connection = z.infer<typeof Connection>;

export const Environment = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  kind: z.enum(["production", "staging", "ci", "custom"]),
  connectionId: z.string(),
  schema: z.string(),
  threads: z.number().int().min(1).max(64),
});
export type Environment = z.infer<typeof Environment>;

export const Job = z.object({
  id: z.string(),
  projectId: z.string(),
  environmentId: z.string(),
  name: z.string(),
  description: z.string().default(""),
  commands: z.array(z.string().min(1)).min(1),
  trigger: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("schedule"),
      cron: z.string(),
      timezone: z.string().default("UTC"),
    }),
    z.object({ kind: z.literal("pull_request") }),
    z.object({ kind: z.literal("manual") }),
  ]),
  enabled: z.boolean().default(true),
  notifyChannelIds: z.array(z.string()).default([]),
});
export type Job = z.infer<typeof Job>;

export const Run = z.object({
  id: z.string(),
  number: z.number().int(),
  projectId: z.string(),
  jobId: z.string().nullable(),
  environmentId: z.string(),
  status: RunStatus,
  trigger: z.enum(["schedule", "manual", "pull_request", "api"]),
  triggeredBy: z.string().nullable(),
  commands: z.array(z.string()),
  overridden: z.boolean().default(false),
  startedAt: z.string().datetime().nullable(),
  finishedAt: z.string().datetime().nullable(),
  durationMs: z.number().int().nullable(),
  gitSha: z.string().nullable(),
  summary: z.string().default(""),
});
export type Run = z.infer<typeof Run>;

export const RunListQuery = z.object({
  projectId: z.string(),
  environmentId: z.string().optional(),
  status: RunStatus.optional(),
  jobId: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.number().int().min(1).max(100).default(25),
});
export type RunListQuery = z.infer<typeof RunListQuery>;

export const Paginated = <T extends z.ZodTypeAny>(item: T) =>
  z.object({
    items: z.array(item),
    nextCursor: z.string().nullable(),
    total: z.number().int().optional(),
  });

// ---------------------------------------------------------------------------
// Read models for the web app. Aggregates the UI needs, served by the API.
// ---------------------------------------------------------------------------

export const Me = z.object({
  user: z.object({ id: z.string(), name: z.string(), email: z.string(), initials: z.string() }),
  workspaces: z.array(
    z.object({ id: z.string(), slug: z.string(), name: z.string(), role: WorkspaceRole }),
  ),
});
export type Me = z.infer<typeof Me>;

// ---------------------------------------------------------------------------
// Onboarding — the front door: sign-in, creating a workspace, accepting an invitation.
// ---------------------------------------------------------------------------

/** Who may sign in to a workspace. `domain` admits anyone with the owner's email domain. */
export const JoinPolicy = z.enum(["domain", "invite"]);
export type JoinPolicy = z.infer<typeof JoinPolicy>;

/**
 * Free-mail providers. "Anyone at <domain>" on one of these would admit strangers, so neither
 * workspace creation nor the sign-in domain join accepts them.
 */
const PUBLIC_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "gmx.com",
  "gmx.de",
  "mail.com",
  "yandex.com",
  "yandex.ru",
  "zoho.com",
  "qq.com",
  "163.com",
  "126.com",
  "hey.com",
  "fastmail.com",
  "tutanota.com",
]);
export const isPublicEmailDomain = (domain: string) =>
  PUBLIC_EMAIL_DOMAINS.has(domain.trim().toLowerCase());

/** One invitation waiting for the signed-in email, as the create-workspace screen lists it. */
export const PendingInvite = z.object({
  token: z.string(),
  workspaceName: z.string(),
  workspaceInitials: z.string(),
  inviterName: z.string(),
  role: WorkspaceRole,
  /** "2 projects", or "" when the invitation grants none. */
  projects: z.string(),
  /** "expires in 6 days" / "expired". */
  expires: z.string(),
});
export type PendingInvite = z.infer<typeof PendingInvite>;

export const InviteState = z.enum(["ok", "mismatch", "expired", "accepted", "declined"]);
export type InviteState = z.infer<typeof InviteState>;

/**
 * The invitation screen's whole read model, resolved against the signed-in user: the API
 * decides the state so the screen never re-derives it from dates or emails.
 */
export const InviteDetail = z.object({
  token: z.string(),
  state: InviteState,
  workspace: z.object({ name: z.string(), slug: z.string() }),
  inviter: z.object({ name: z.string(), email: z.string(), initials: z.string() }),
  /** "sent Tuesday". */
  sent: z.string(),
  /** "September 8" — the day it expires or expired. */
  expiresOn: z.string(),
  role: WorkspaceRole,
  /** The role in plain words: "run and edit jobs, no settings or access changes". */
  roleDescription: z.string(),
  projects: z.array(z.object({ slug: z.string(), role: ProjectRole })),
  /** The address the invitation was sent to. */
  email: z.string(),
  /** The address the caller is signed in as. */
  signedInAs: z.string(),
});
export type InviteDetail = z.infer<typeof InviteDetail>;

/** Where accepting an invitation lands: the first granted project, else the workspace. */
export const InviteAccepted = z.object({
  workspaceSlug: z.string(),
  projectSlug: z.string().nullable(),
});
export type InviteAccepted = z.infer<typeof InviteAccepted>;

export const SlugAvailability = z.object({
  slug: z.string(),
  available: z.boolean(),
  /** Empty when available; otherwise why not, in words the form can show. */
  reason: z.string(),
});
export type SlugAvailability = z.infer<typeof SlugAvailability>;

export const WorkspaceCreateInput = z.object({
  name: z.string().trim().min(1).max(60),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(40)
    .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, "Lower-case letters, numbers and dashes"),
  /** IANA zone; the browser's zone is the default the form offers. */
  timezone: z.string().min(1),
  joinPolicy: JoinPolicy,
});
export type WorkspaceCreateInput = z.infer<typeof WorkspaceCreateInput>;

export const WorkspaceCreated = z.object({ slug: z.string(), name: z.string() });
export type WorkspaceCreated = z.infer<typeof WorkspaceCreated>;

export const ProjectHealth = z.enum([
  "healthy",
  "failing",
  "warning",
  "running",
  "paused",
  "archived",
]);
export type ProjectHealth = z.infer<typeof ProjectHealth>;

export const ProjectSummary = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  health: ProjectHealth,
  lastRun: z.object({ status: RunStatus, when: z.string(), job: z.string() }).nullable(),
  openIssues: z.number().int(),
  ownerTeam: z.string(),
  /** The built-in sample project (absent = not the sample). */
  sample: z.boolean().optional(),
});
export type ProjectSummary = z.infer<typeof ProjectSummary>;

/** Tiny, cheap read model for the four project-sidebar badges — no polling. */
export const ProjectBadges = z.object({
  runFailed: z.boolean(),
  testsFailed: z.number().int(),
  staleSources: z.boolean(),
  openIssues: z.number().int(),
});
export type ProjectBadges = z.infer<typeof ProjectBadges>;

export const EnvironmentSummary = z.object({
  id: z.string(),
  slug: z.enum(["prod", "staging", "ci"]).or(z.string()),
  name: z.string(),
  kind: z.enum(["production", "staging", "ci", "custom"]),
  connection: z.string(),
  schema: z.string(),
  lastRunAt: z.string().nullable(),
  threads: z.number().int().default(8),
});
export type EnvironmentSummary = z.infer<typeof EnvironmentSummary>;

export const ProjectDetail = z.object({
  project: Project,
  environments: z.array(EnvironmentSummary),
  workspace: z.object({ id: z.string(), slug: z.string(), name: z.string() }),
  /** Exact version the project's line resolves to today, for display. */
  dbtVersion: z.string(),
  /** The pinned line itself, for anything that offers "follow the project". */
  dbtLine: DbtLine,
  syncedAgo: z.string(),
  /**
   * The caller's **effective** role on this project, exactly as `requireProject` resolved it:
   * workspace owner/admin/service is `admin`, anyone else gets their highest project grant.
   * The console hides job and run controls from a `viewer` with it; it is a display
   * hint, never the enforcement — the route guards are (docs/code-map/auth-and-tenancy.md).
   */
  role: ProjectRole,
});
export type ProjectDetail = z.infer<typeof ProjectDetail>;

export const AttentionItem = z.object({
  id: z.string(),
  kind: z.enum(["tests", "source", "credential", "run"]),
  severity: z.enum(["error", "warning"]),
  title: z.string(),
  body: z.string(),
  primary: z.object({ label: z.string(), to: z.string() }),
  secondary: z
    .object({ label: z.string(), action: z.enum(["snooze", "remind", "logs"]) })
    .nullable(),
});
export type AttentionItem = z.infer<typeof AttentionItem>;

export const RunRow = z.object({
  id: z.string(),
  number: z.number().int(),
  job: z.string(),
  trigger: z.string(),
  status: RunStatus,
  result: z.string(),
  duration: z.string().nullable(),
  when: z.string(),
  overridden: z.boolean(),
  kind: z.enum(["scheduled", "manual", "ci", "merge"]),
});
export type RunRow = z.infer<typeof RunRow>;

/**
 * Home read model: what needs a decision now. Recent runs come from `GET /runs?pageSize=6`
 * (shared cache with the Runs screen); counts that carry no decision are not sent at all.
 */
export const HomeSummary = z.object({
  attention: z.array(AttentionItem),
  lastRun: RunRow.nullable(),
  failingTests: z.array(z.object({ name: z.string(), model: z.string(), rows: z.number().int() })),
  /** The run the current failures date from; one owner for a fact every row shared. */
  failingSince: z
    .object({
      label: z.string(),
      runId: z.string(),
      /** Elapsed time since that run ("18m ago"). */
      when: z.string().nullable().default(null),
    })
    .nullable(),
  scheduled: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      next: z.string(),
      /** The schedule itself: a cron expression, or a webhook line for pull-request / merge jobs. */
      cron: z.string().nullable(),
      /** Clock time of the next fire, "06:00", when known. */
      at: z.string().nullable(),
    }),
  ),
  /** The Scheduled card's footer: the pull-request job, when the project has one. */
  ci: z.object({ branch: z.string(), label: z.string() }).nullable().default(null),
  schedulerPaused: z.boolean(),
  mainJob: z.object({ id: z.string(), name: z.string() }),
  /**
   * The three glance tiles beside "Last run" (Home board). Tests and sources are project-level
   * rows written by production runs only, so every tile is null outside Production and the
   * screen says "Production only". Duration is the scheduled job's median over 14 days.
   */
  tiles: z.object({
    tests: z
      .object({
        pass: z.number().int(),
        warn: z.number().int(),
        fail: z.number().int(),
        total: z.number().int(),
      })
      .nullable(),
    freshness: z
      .object({
        fresh: z.number().int(),
        total: z.number().int(),
        /** The three most-lagging sources, worst first. */
        rows: z.array(
          z.object({
            name: z.string(),
            age: z.string(),
            state: z.enum(["fresh", "stale", "error"]),
          }),
        ),
      })
      .nullable(),
    duration: z
      .object({
        job: z.string(),
        medianMs: z.number().int(),
        /** Median of the 14 days before; null when there were no runs then. */
        priorMedianMs: z.number().int().nullable(),
        /** Durations of the job's last runs, oldest first, for the sparkline. */
        points: z.array(z.number().int()),
        /** Date label of the first point ("Aug 21"). */
        since: z.string().nullable().default(null),
        slowest: z.object({ name: z.string(), ms: z.number().int() }).nullable(),
      })
      .nullable(),
  }),
  /** Result of the last finished runs in this environment, oldest first, for the strip. */
  strip: z.array(z.object({ id: z.string(), status: RunStatus })),
});
export type HomeSummary = z.infer<typeof HomeSummary>;

export const Notification = z.object({
  id: z.string(),
  severity: z.enum(["error", "warning", "info"]),
  text: z.string(),
  rule: z.string(),
  channel: z.string(),
  when: z.string(),
  /** Relative route within the project, e.g. `runs/run_42`. */
  to: z.string(),
  /** Project the notification belongs to, so any shell can route to it. */
  projectSlug: z.string(),
  read: z.boolean(),
});
export type Notification = z.infer<typeof Notification>;

export const SearchIndex = z.object({
  jobs: z.array(z.object({ id: z.string(), name: z.string(), meta: z.string() })),
  runs: z.array(z.object({ id: z.string(), label: z.string(), meta: z.string() })),
  tests: z.array(z.object({ id: z.string(), name: z.string(), model: z.string() })),
  sources: z.array(z.object({ id: z.string(), name: z.string(), loader: z.string() })),
  models: z.array(z.object({ id: z.string(), name: z.string(), path: z.string() })),
});
export type SearchIndex = z.infer<typeof SearchIndex>;

export const RunTriggerRequest = z.object({
  jobId: z.string(),
  environmentSlug: z.string(),
  commands: z.array(z.string()).optional(),
});
export type RunTriggerRequest = z.infer<typeof RunTriggerRequest>;

// ---------------------------------------------------------------------------
// Runs list + run detail
// ---------------------------------------------------------------------------

export const Actor = z.object({ name: z.string(), initials: z.string().nullable() });
export type Actor = z.infer<typeof Actor>;

export const RunListItem = RunRow.extend({
  triggeredBy: Actor,
  /** Present while running: percent complete and a caption like "dbt run · 87/142 models". */
  progress: z.object({ pct: z.number(), label: z.string() }).nullable(),
  /** Name of the step that failed, from `run_steps`; null unless the run failed there. */
  failedStep: z.string().nullable(),
  environmentSlug: z.string(),
  /** Short commit the run built, when it built a specific one. */
  commit: z.string().nullable().default(null),
});
export type RunListItem = z.infer<typeof RunListItem>;

export const RunsQuery = z.object({
  env: z.string().default("prod"),
  status: z.enum(["all", "failed", "running", "succeeded", "warning", "cancelled"]).default("all"),
  job: z.string().default("all"),
  trigger: z.enum(["all", "scheduled", "manual", "ci", "merge"]).default("all"),
  range: z.enum(["24h", "7d", "30d", "90d"]).default("7d"),
  q: z.string().default(""),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(5).max(100).default(12),
});
export type RunsQuery = z.infer<typeof RunsQuery>;

export const RunsPage = z.object({
  items: z.array(RunListItem),
  total: z.number().int(),
  totalAll: z.number().int(),
  running: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
  /** Job names from the `jobs` table for the Job filter. */
  jobs: z.array(z.string()),
  /** The job the "Run now" button starts in this environment; null when the env has no job. */
  mainJob: z.object({ id: z.string(), name: z.string() }).nullable(),
  /** The summary strip (board): runs in range, success rate, median and p95 duration, run time. */
  stats: z.object({
    finished: z.number().int(),
    succeeded: z.number().int(),
    failed: z.number().int(),
    warned: z.number().int(),
    successRate: z.number(),
    /** Runs in the range, all statuses, and the per-day average over the range's days. */
    count: z.number().int().default(0),
    perDayAvg: z.number().default(0),
    medianMs: z.number().int().nullable().default(null),
    p95Ms: z.number().int().nullable().default(null),
    /** Sum of finished runs' durations in the range: the warehouse time the range cost. */
    runTimeMs: z.number().int().default(0),
  }),
  /** Buckets over the selected range, following the same filters as the table. */
  perDay: z.array(
    z.object({ day: z.string(), ok: z.number(), warn: z.number(), fail: z.number() }),
  ),
});
export type RunsPage = z.infer<typeof RunsPage>;

/** Poll target for Home, Runs and Jobs: only the runs that are still moving. */
export const ActiveRuns = z.object({
  running: z.number().int(),
  runs: z.array(
    z.object({
      id: z.string(),
      number: z.number().int(),
      status: RunStatus,
      /** Job slug, so a screen can tell which job is busy. */
      jobId: z.string(),
      progress: z.object({ pct: z.number(), label: z.string() }).nullable(),
    }),
  ),
});
export type ActiveRuns = z.infer<typeof ActiveRuns>;

export const StepState = z.enum(["pass", "fail", "run", "skip", "pending", "cancel"]);
export type StepState = z.infer<typeof StepState>;

export const RunStep = z.object({
  index: z.number().int(),
  name: z.string(),
  duration: z.string().nullable(),
  seconds: z.number(),
  sub: z.string(),
  state: StepState,
  progress: z.number().nullable(),
});
export type RunStep = z.infer<typeof RunStep>;

export const LogLevel = z.enum(["INFO", "WARN", "ERROR"]);
export const LogLine = z.object({
  n: z.number().int(),
  t: z.string(),
  level: LogLevel,
  msg: z.string(),
  hl: z.boolean().optional(),
});
export type LogLine = z.infer<typeof LogLine>;

/** Either a real line or a collapsed run of routine lines the client can expand. */
export const LogEntry = z.union([
  LogLine,
  z.object({ collapsed: z.number().int(), lines: z.array(LogLine) }),
]);
export type LogEntry = z.infer<typeof LogEntry>;

/**
 * A slice of one step's log. `from` is the cursor the client sent (0 = the whole step);
 * `nextSince` is the cursor to send next, so every line transfers exactly once.
 */
export const StepLogs = z.object({
  runId: z.string(),
  step: z.number().int(),
  from: z.number().int(),
  nextSince: z.number().int(),
  entries: z.array(LogEntry),
  streaming: z.boolean(),
});
export type StepLogs = z.infer<typeof StepLogs>;

export const RunModelRow = z.object({
  name: z.string(),
  path: z.string(),
  materialized: z.enum(["view", "table", "incremental", "ephemeral", "seed", "snapshot"]),
  status: z.enum(["success", "error", "skipped", "running"]),
  duration: z.string(),
  seconds: z.number(),
  rows: z.string().nullable(),
  changed: z.boolean(),
});
export type RunModelRow = z.infer<typeof RunModelRow>;

export const TestResultKind = z.enum(["fail", "warn", "pass", "skip"]);
export const RunTestRow = z.object({
  name: z.string(),
  model: z.string(),
  kind: TestResultKind,
  result: z.string(),
  time: z.string(),
  rows: z.number().int(),
  file: z.string(),
});
export type RunTestRow = z.infer<typeof RunTestRow>;

export const RunSourceRow = z.object({
  name: z.string(),
  loader: z.string(),
  state: z.enum(["fresh", "stale", "error"]),
  lastLoaded: z.string(),
  threshold: z.string(),
});
export type RunSourceRow = z.infer<typeof RunSourceRow>;

export const RunArtifact = z.object({
  name: z.string(),
  description: z.string(),
  size: z.string().nullable(),
  available: z.boolean(),
  /** Download href when the artifact is stored; absent for fixture rows. */
  url: z.string().optional(),
});
export type RunArtifact = z.infer<typeof RunArtifact>;

/**
 * Header, banner, steps and config — what a Logs-only visit needs. Models, tests, sources and
 * artifacts load per tab from `GET /runs/:id/{models,tests,sources,artifacts}`.
 */
export const RunDetail = z.object({
  run: RunListItem,
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  wallDuration: z.string().nullable(),
  environment: EnvironmentSummary,
  commit: z.object({ sha: z.string(), message: z.string() }),
  retries: z.number().int(),
  fixedOnRetry: z.boolean(),
  banner: z.object({
    tone: z.enum(["err", "warn", "ok", "neutral", "accent"]),
    title: z.string(),
    body: z.string(),
  }),
  steps: z.array(RunStep),
  config: z.object({
    job: z.string(),
    jobId: z.string(),
    schedule: z.string(),
    target: z.string(),
    warehouse: z.string(),
    dbt: z.string(),
    command: z.string(),
  }),
  /** Tab counts, from `count(*)` on `run_results` / `artifacts`. */
  counts: z.object({
    models: z.number().int(),
    tests: z.number().int(),
    testsFailed: z.number().int(),
    sources: z.number().int(),
    artifacts: z.number().int(),
  }),
  /** Longest model execution in this run, for the Timeline header. */
  slowest: z.object({ name: z.string(), ms: z.number().int() }).nullable().default(null),
  /** First few artifact file names, for the Run config facts. */
  artifactNames: z.array(z.string()).default([]),
});
export type RunDetail = z.infer<typeof RunDetail>;

/** Poll target while a run is in flight (< 500 B); a terminal status triggers one full refetch. */
export const RunStatusUpdate = z.object({
  status: RunStatus,
  progress: z.object({ pct: z.number(), label: z.string() }).nullable(),
  steps: z.array(
    z.object({
      index: z.number().int(),
      state: StepState,
      progress: z.number().nullable(),
      sub: z.string(),
    }),
  ),
});
export type RunStatusUpdate = z.infer<typeof RunStatusUpdate>;

/**
 * The payload of the log stream's `done` event: the run reached a terminal status and
 * the server is about to close the stream, so the client stops reconnecting and refetches once.
 */
export const RunLogStreamDone = z.object({ status: RunStatus });
export type RunLogStreamDone = z.infer<typeof RunLogStreamDone>;

export const RunModelsTab = z.object({
  rows: z.array(RunModelRow),
  succeeded: z.number().int(),
  errors: z.number().int(),
  skipped: z.number().int(),
});
export type RunModelsTab = z.infer<typeof RunModelsTab>;

export const RunTestsTab = z.object({
  rows: z.array(RunTestRow),
  counts: z.object({
    failed: z.number().int(),
    warned: z.number().int(),
    passed: z.number().int(),
    skipped: z.number().int(),
  }),
});
export type RunTestsTab = z.infer<typeof RunTestsTab>;

export const RunSourcesTab = z.object({ rows: z.array(RunSourceRow) });
export type RunSourcesTab = z.infer<typeof RunSourcesTab>;

export const RunArtifactsTab = z.object({ rows: z.array(RunArtifact) });
export type RunArtifactsTab = z.infer<typeof RunArtifactsTab>;

export const RunAction = z.object({
  action: z.enum(["rerun_all", "rerun_from_failure", "rerun_failed_tests", "cancel"]),
});
export type RunAction = z.infer<typeof RunAction>;

/**
 * A re-run is a new queued run, so the action hands back its id for the console to
 * navigate to. `null` for `cancel`, which acts on the run that was asked about.
 */
export const RunActionResult = z.object({ ok: z.boolean(), runId: z.string().nullable() });
export type RunActionResult = z.infer<typeof RunActionResult>;

// Shared detail views for tests and models (used by Run detail, Tests, Issues)
export const FailingRows = z.object({
  test: z.string(),
  /** The SQL that finds the rows, or "" when no run has reported it yet. */
  query: z.string(),
  columns: z.array(z.string()),
  rows: z.array(z.array(z.string().nullable())),
  total: z.number().int(),
  /** Why there are no rows to show, in words for the reader; null when `rows` are real. */
  unavailable: z.string().nullable().default(null),
});
export type FailingRows = z.infer<typeof FailingRows>;

export const CompiledSql = z.object({
  test: z.string(),
  path: z.string(),
  sql: z.string(),
  /** Why there is no SQL to show, in words for the reader; null when `sql` is dbt's own. */
  unavailable: z.string().nullable().default(null),
});
export type CompiledSql = z.infer<typeof CompiledSql>;

// ---------------------------------------------------------------------------
// Lineage and Model detail
//
// Both screens are built from the `manifest.json` of the run that last built the project,
// plus `run_results` for what each node did. Nothing here is derived from a fixture: a node
// the project does not have cannot appear, and a number nobody measured is null.
// ---------------------------------------------------------------------------

export const NodeKind = z.enum(["model", "seed", "snapshot", "source"]);
export type NodeKind = z.infer<typeof NodeKind>;

/** How the node's last execution in the scoped environment went. */
export const NodeStatus = z.enum(["ok", "warn", "fail", "skipped", "unknown"]);
export type NodeStatus = z.infer<typeof NodeStatus>;

export const NodeTests = z.object({
  passed: z.number().int(),
  warned: z.number().int(),
  failed: z.number().int(),
});
export type NodeTests = z.infer<typeof NodeTests>;

/** One box in the graph. The layout is the client's job; the API sends facts, not geometry. */
export const LineageNode = z.object({
  /** URL id and display name — dbt node names are unique within a project. */
  id: z.string(),
  uniqueId: z.string(),
  kind: NodeKind,
  materialization: z.string(),
  folder: z.string(),
  status: NodeStatus,
  rows: z.number().int().nullable(),
  tests: NodeTests,
  hasTests: z.boolean(),
});
export type LineageNode = z.infer<typeof LineageNode>;

export const LineageGraph = z.object({
  nodes: z.array(LineageNode),
  edges: z.array(z.object({ from: z.string(), to: z.string() })),
  counts: z.object({
    nodes: z.number().int(),
    models: z.number().int(),
    seeds: z.number().int(),
    snapshots: z.number().int(),
    sources: z.number().int(),
  }),
  /** The run whose results coloured the nodes, in the scoped environment. */
  lastRun: z.object({ id: z.string(), number: z.number().int(), when: z.string() }).nullable(),
  environment: z.string(),
});
export type LineageGraph = z.infer<typeof LineageGraph>;

export const ModelNeighbour = z.object({
  id: z.string(),
  direction: z.enum(["upstream", "downstream"]),
  status: NodeStatus,
});
export type ModelNeighbour = z.infer<typeof ModelNeighbour>;

/** Header, decision strip and facts rail — the first request Model detail makes. */
export const ModelDetail = z.object({
  id: z.string(),
  uniqueId: z.string(),
  kind: NodeKind,
  materialization: z.string(),
  folder: z.string(),
  path: z.string(),
  schema: z.string(),
  description: z.string(),
  owner: z.string(),
  tags: z.array(z.string()),
  /** `+orders` — the selector the Run button sends. */
  selector: z.string(),
  /** Repository URL for `path`, when the project has a repository cached. */
  github: z.string().nullable(),
  /** The one thing to know, lead with it. */
  decision: z.object({
    tone: z.enum(["ok", "warn", "err", "neutral"]),
    title: z.string(),
    body: z.string(),
    run: z.object({ id: z.string(), number: z.number().int() }).nullable(),
    /** The first warning or failure on this node, if any. */
    failing: z.object({ test: z.string(), rows: z.number().int(), model: z.string() }).nullable(),
  }),
  facts: z.array(z.object({ key: z.string(), value: z.string(), mono: z.boolean() })),
  neighbours: z.array(ModelNeighbour),
  /** Oldest → newest outcome of the last 14 builds in this environment, by run. */
  history: z.array(z.object({ number: z.number().int(), status: NodeStatus })),
  historyNote: z.string(),
  counts: z.object({ columns: z.number().int(), runs: z.number().int() }),
  environment: z.string(),
});
export type ModelDetail = z.infer<typeof ModelDetail>;

export const ModelColumns = z.object({
  columns: z.array(
    z.object({
      name: z.string(),
      type: z.string(),
      description: z.string(),
      tests: z.array(z.object({ label: z.string(), tone: z.enum(["ok", "warn", "err"]) })),
    }),
  ),
  untested: z.number().int(),
  /** Tests worth adding, from `models.suggested_tests`. */
  suggested: z.array(z.string()),
});
export type ModelColumns = z.infer<typeof ModelColumns>;

export const ModelRuns = z.object({
  rows: z.array(
    z.object({
      runId: z.string(),
      number: z.number().int(),
      job: z.string(),
      status: NodeStatus,
      result: z.string(),
      durationMs: z.number().int(),
      rows: z.number().int().nullable(),
      when: z.string(),
    }),
  ),
  page: z.number().int(),
  pages: z.number().int(),
  total: z.number().int(),
});
export type ModelRuns = z.infer<typeof ModelRuns>;

export const ModelSql = z.object({
  path: z.string(),
  source: z.string(),
  compiled: z.string(),
  /** The run whose manifest these came from. */
  run: z.object({ id: z.string(), number: z.number().int() }).nullable(),
});
export type ModelSql = z.infer<typeof ModelSql>;

// ---------------------------------------------------------------------------
// Metrics
//
// The project's metric layer, read from dbt's semantic layer in the manifest. A metric's health
// comes from the latest results, in the scoped environment, of the models it is built on and the
// models upstream of them. The worst state counts: broken, old_data, failed_test, test_warning,
// healthy.
// ---------------------------------------------------------------------------

export const MetricHealthState = z.enum([
  "healthy",
  "test_warning",
  "failed_test",
  "old_data",
  "broken",
]);
export type MetricHealthState = z.infer<typeof MetricHealthState>;

/** A run, and when a node in it was built (`at`, ISO). */
export const MetricRunRef = z.object({
  id: z.string(),
  number: z.number().int(),
  at: z.string(),
});
export type MetricRunRef = z.infer<typeof MetricRunRef>;

export const MetricHealth = z.object({
  state: MetricHealthState,
  /** Why it is not healthy, in one sentence; null when healthy. */
  reason: z.string().nullable(),
  /** The newest run that built the models the metric is built on. */
  lastBuild: MetricRunRef.nullable(),
  /** For old_data: the build the metric is still true up to. Null in every other state. */
  trueUpTo: MetricRunRef.nullable(),
});
export type MetricHealth = z.infer<typeof MetricHealth>;

/**
 * What agents get for a metric that is not healthy, set per project for each state (the Agents
 * page). `warn`: the metric with its health and a sentence on how to present it. `hold`: only its
 * name, state and reason, with nothing to quote.
 */
export const AgentRuleChoice = z.enum(["warn", "hold"]);
export type AgentRuleChoice = z.infer<typeof AgentRuleChoice>;
export const AGENT_RULE_STATES = ["test_warning", "failed_test", "old_data", "broken"] as const;
/** How the audit log and the console name each state the rule covers. */
export const AGENT_RULE_LABELS: Record<(typeof AGENT_RULE_STATES)[number], string> = {
  test_warning: "Test warning",
  failed_test: "Failed test",
  old_data: "Old data",
  broken: "Broken",
};
export const AgentRule = z.object({
  test_warning: AgentRuleChoice,
  failed_test: AgentRuleChoice,
  old_data: AgentRuleChoice,
  broken: AgentRuleChoice,
});
export type AgentRule = z.infer<typeof AgentRule>;
export const DEFAULT_AGENT_RULE: AgentRule = {
  test_warning: "warn",
  failed_test: "warn",
  old_data: "warn",
  broken: "hold",
};
/** A project's stored rule (null or partial) with the defaults filled in. */
export const agentRuleOf = (stored: unknown): AgentRule =>
  AgentRule.catch(DEFAULT_AGENT_RULE).parse({
    ...DEFAULT_AGENT_RULE,
    ...(stored && typeof stored === "object" ? stored : {}),
  });
export const isHeldBack = (rule: AgentRule, state: MetricHealthState) =>
  state !== "healthy" && rule[state] === "hold";

/** The sentence an agent gets with a metric, telling it how to present the metric to its user. */
export function agentGuidance(h: Pick<MetricHealth, "state" | "reason" | "trueUpTo">): string {
  switch (h.state) {
    case "healthy":
      return "Current and tested: present it normally.";
    case "test_warning":
      return `Current, but a test warned: ${h.reason ?? ""} Mention it if it matters.`;
    case "failed_test":
      return `Current, but it includes rows that failed a test: ${h.reason ?? ""} Say so when you give it.`;
    case "old_data":
      return `Do not present this as current. It is only true up to run #${h.trueUpTo?.number ?? "?"}${
        h.trueUpTo ? ` (${h.trueUpTo.at})` : ""
      } because ${h.reason ?? "a later build failed."}`;
    case "broken":
      return `Do not use this metric: ${h.reason ?? "it has no trustworthy build."}`;
  }
}

/** What an agent is told instead, when the project's rule holds a metric back. */
export const heldBackGuidance = (metric: string, reason: string | null) =>
  `starfield is holding ${metric} back: ${reason ?? "it is not healthy."} Do not give a figure for it. Tell your user why, and send them to its page.`;

/** Agents' questions about one metric in one environment over the last 7 days. */
export const MetricAgents = z.object({
  questions: z.number().int(),
  agents: z.number().int(),
});
export type MetricAgents = z.infer<typeof MetricAgents>;

/** A metric's health as it stood when one run in the environment finished. */
export const MetricHistoryPoint = z.object({
  run: z.number().int(),
  state: MetricHealthState,
});
export type MetricHistoryPoint = z.infer<typeof MetricHistoryPoint>;

export const MetricSummary = z.object({
  name: z.string(),
  label: z.string(),
  description: z.string(),
  /** dbt's metric type: simple, ratio, derived, cumulative or conversion. */
  type: z.string(),
  /** Names of the models it is built on. */
  models: z.array(z.string()),
  health: MetricHealth,
  /** Its health after each of the environment's last 14 finished runs, oldest first. */
  history: z.array(MetricHistoryPoint),
});
export type MetricSummary = z.infer<typeof MetricSummary>;

export const MetricList = z.object({
  environment: z.object({ slug: z.string(), name: z.string() }),
  /** The newest finished run in the environment. */
  lastRun: z.object({ id: z.string(), number: z.number().int() }).nullable(),
  counts: z.record(MetricHealthState, z.number().int()),
  /** Worst first, then by name. */
  metrics: z.array(MetricSummary),
  /** The Metrics page only (not the MCP server): agents' questions per metric, 7 days. */
  agents: z.record(z.string(), MetricAgents).optional(),
  /** The Metrics page only: the project's rule, so the page can mark metrics held back. */
  agentRule: AgentRule.optional(),
});
export type MetricList = z.infer<typeof MetricList>;

/** One step from a source to the metric, with what its latest build and tests did. */
export const MetricLineageStep = z.object({
  name: z.string(),
  kind: NodeKind,
  materialization: z.string(),
  status: NodeStatus,
  /** When its latest result was recorded (ISO); null if it never ran in this environment. */
  at: z.string().nullable(),
  tests: NodeTests,
  /** For a source: when it last loaded, as its latest freshness check saw it (ISO). */
  loadedAt: z.string().nullable(),
  /** Failing or warning tests on it, with the rows they flagged. */
  problems: z.array(z.object({ test: z.string(), status: NodeStatus, rows: z.number().int() })),
});
export type MetricLineageStep = z.infer<typeof MetricLineageStep>;

export const MetricDetail = MetricSummary.extend({
  formula: z.string(),
  filter: z.string(),
  timeDimension: z.string(),
  dimensions: z.array(z.string()),
  /** Metrics it is computed from (ratio and derived metrics). */
  inputs: z.array(z.string()),
  owner: z.string(),
  file: z.string(),
  environment: z.object({ slug: z.string(), name: z.string() }),
  /** Sources first, the models it is built on last. */
  lineage: z.array(MetricLineageStep),
  /** The metric's panel only: which agents asked about it here in 7 days, and what they got. */
  agents: z
    .object({
      questions: z.number().int(),
      /** Held back from agents now, by the project's rule. */
      heldBack: z.boolean(),
      byAgent: z.array(
        z.object({
          agentId: z.string().nullable(),
          name: z.string(),
          asked: z.number().int(),
          lastAt: z.string(),
          /** What the latest question was told. */
          state: MetricHealthState,
          held: z.boolean(),
        }),
      ),
    })
    .optional(),
});
export type MetricDetail = z.infer<typeof MetricDetail>;

/**
 * What `metric_sql` takes: a metric by name, how to group it, and which days and rows to count.
 * Filters are fields, never SQL text, because an agent is told to run the SQL it gets as it is.
 * Strict at every level: an argument that is ignored would give a wrong number with no sign of it.
 */
const metricField = z.string().min(1).max(200);
const metricFilterValue = z.union([z.string().max(1000), z.number(), z.boolean()]);
export const METRIC_FILTER_OPERATORS = [
  "=",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "in",
  "not in",
  "is null",
  "is not null",
] as const;
export const MetricSqlRequest = z
  .strictObject({
    metrics: z
      .array(metricField)
      .min(1)
      .max(10)
      .describe("Metric names, as list_metrics gives them. Several come back as columns."),
    grain: z
      .enum(["day", "week", "month", "quarter", "year"])
      .optional()
      .describe("One row per day, week, month and so on. Leave it out for one total."),
    dimensions: z
      .array(metricField)
      .max(10)
      .default([])
      .describe(
        "What to split by, such as order__status, or status when only one dimension has that name. A time dimension takes a grain: customer__first_order__month. A wrong name is answered with the ones there are.",
      ),
    start: z.iso.date().optional().describe("First day to count, YYYY-MM-DD."),
    end: z.iso
      .date()
      .optional()
      .describe("Last day to count, included. With a grain, dates widen to whole periods."),
    filters: z
      .array(
        z.strictObject({
          dimension: metricField,
          operator: z.enum(METRIC_FILTER_OPERATORS),
          value: z
            .union([metricFilterValue, z.array(metricFilterValue).max(200)])
            .optional()
            .describe("A list for in and not in; leave it out for is null and is not null."),
        }),
      )
      .max(20)
      .default([])
      .describe("Conditions on dimensions. Every one must hold."),
    order: z
      .array(metricField)
      .max(10)
      .default([])
      .describe("Metrics or dimensions of this request to sort by; -name sorts downwards."),
    limit: z.number().int().min(1).max(100_000).optional().describe("The most rows to return."),
    environment: z
      .string()
      .min(1)
      .default("prod")
      .describe("Environment slug, such as prod or staging. Defaults to prod (production)."),
  })
  .refine((r) => !r.start || !r.end || r.start <= r.end, {
    path: ["end"],
    message: "is before start",
  });
export type MetricSqlRequest = z.infer<typeof MetricSqlRequest>;

/** The SQL for one request, with the health of every metric in it. starfield has not run it. */
export const MetricSql = z.object({
  project: z.string(),
  environment: z.object({ slug: z.string(), name: z.string() }),
  metrics: z.array(
    z.object({
      name: z.string(),
      label: z.string(),
      /** Kept from agents by the project's rule. One such metric leaves the request with no SQL. */
      heldBack: z.boolean(),
      /** Of every table this request reads for the metric, joined dimensions included. */
      health: MetricHealth.extend({ guidance: z.string() }),
      url: z.string(),
    }),
  ),
  /** Null when a metric is held back. */
  sql: z.string().nullable(),
  /** Whose SQL it is: Snowflake, BigQuery and so on. */
  warehouse: z.string(),
  /** The columns it is split by, under their full names. */
  dimensions: z.array(z.string()),
  /** The days it counts, after widening to whole periods; null where the request set no end. */
  dates: z.object({ start: z.string().nullable(), end: z.string().nullable() }),
  /** The run whose metric definitions it was written from. */
  definedIn: z.object({ id: z.string(), number: z.number().int() }).nullable(),
  /** Tables it reads that no build here reported on, so no health above covers them. */
  unchecked: z.array(z.string()),
  instructions: z.string(),
});
export type MetricSql = z.infer<typeof MetricSql>;

/** What a metric's panel asks its SQL for: one row per period, or one total, and one split. */
export const METRIC_PANEL_GRAINS = ["day", "week", "month", "quarter", "year", "total"] as const;
export const MetricPanelSqlQuery = z.object({
  env: z.string().min(1).default("prod"),
  grain: z.enum(METRIC_PANEL_GRAINS).default("month"),
  /** A column to split by, as `splits` names it. */
  split: z.string().min(1).max(200).optional(),
});
export type MetricPanelSqlQuery = z.infer<typeof MetricPanelSqlQuery>;
export type MetricPanelGrain = MetricPanelSqlQuery["grain"];

/** A metric's SQL for a person in the console: what `metric_sql` compiles, and what to know of it. */
export const MetricPanelSql = z.object({
  sql: z.string().nullable(),
  /** Why there is no SQL; null when there is. */
  missing: z
    .object({
      reason: z.enum(["no_build", "branches", "unavailable", "refused"]),
      detail: z.string(),
      /** For "branches": the environments that build the project's own metrics. */
      elsewhere: z.array(z.string()),
    })
    .nullable(),
  /** Whose SQL it is: Snowflake, BigQuery and so on. Null without SQL. */
  warehouse: z.string().nullable(),
  /** The run whose metric definitions it was written from. */
  definedIn: z.object({ id: z.string(), number: z.number().int() }).nullable(),
  /** The columns it can be split by. A time column (`time`) is split by the period asked for. */
  splits: z.array(
    z.object({
      name: z.string(),
      label: z.string(),
      model: z.string().nullable(),
      time: z.boolean(),
    }),
  ),
  /** Models it reads beyond the metric's own that are not healthy now. */
  alsoReads: z.array(z.object({ model: z.string(), health: MetricHealth })),
  /** Tables it reads that no build here reported on. */
  unchecked: z.array(z.string()),
  /** Set when the project's rule keeps this SQL from agents: the state, and the joined model in it. */
  heldBack: z.object({ state: MetricHealthState, model: z.string().nullable() }).nullable(),
});
export type MetricPanelSql = z.infer<typeof MetricPanelSql>;

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

export const Channel = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["slack", "pagerduty", "email", "github", "webhook", "teams"]),
  target: z.string(),
});
export type Channel = z.infer<typeof Channel>;

export const JobTrigger = z.enum(["hourly", "daily", "weekly", "cron", "pr", "merge"]);
export type JobTrigger = z.infer<typeof JobTrigger>;

/** One row of the Jobs table. The drawer and the form load `JobDetail` from `GET /jobs/:jobId`. */
export const JobSummary = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  environmentName: z.string(),
  /** Warehouse the environment writes to; the row shows its mark, not the connection name. */
  connectionType: ConnectionType,
  /** `ci` fires on pull requests, `merge` when the production branch receives a merge. */
  kind: z.enum(["schedule", "ci", "merge"]),
  trigger: JobTrigger,
  cron: z.string().nullable(),
  scheduleLabel: z.string(),
  enabled: z.boolean(),
  next: z.string(),
  lastRun: z
    .object({
      id: z.string(),
      number: z.number().int(),
      status: RunStatus,
      result: z.string(),
      when: z.string(),
      duration: z.string(),
      overridden: z.boolean(),
    })
    .nullable(),
  running: z.boolean(),
  /** dbt line this job builds with when it differs from the project's pin (an upgrade probe). */
  dbtVersion: DbtLine.nullable(),
  /** Exact version the job builds with today: the override, else the project's pin, resolved. */
  resolvedDbtVersion: z.string(),
  /** Last 30 finished runs, oldest first: g ok · w warn · f fail · . other (the row sparkline). */
  history: z.string().default(""),
});
export type JobSummary = z.infer<typeof JobSummary>;

/** Runs of a job in the last 30 days, for the drawer's stat cards. */
export const JobStats = z.object({
  runs30d: z.number().int(),
  failed30d: z.number().int(),
  /** Percent, null when the job had no run in the window. */
  successRate30d: z.number().nullable(),
  /** Median duration of the window's runs; a stuck run does not skew it. */
  avgDuration: z.string().nullable(),
});
export type JobStats = z.infer<typeof JobStats>;

export const JobRecentRun = z.object({
  id: z.string(),
  number: z.number().int(),
  status: RunStatus,
  duration: z.string(),
  when: z.string(),
  overridden: z.boolean(),
});
export type JobRecentRun = z.infer<typeof JobRecentRun>;

/** Everything the drawer and the edit form need on top of the row. */
export const JobDetail = JobSummary.extend({
  environmentSlug: z.string(),
  connectionName: z.string(),
  schema: z.string(),
  commands: z.array(z.string()),
  threads: z.number().int(),
  timeout: z.string(),
  target: z.string(),
  notifyChannelIds: z.array(z.string()),
  notifyLabel: z.string(),
  generateDocs: z.boolean(),
  defer: z.boolean(),
  stats: JobStats.default({ runs30d: 0, failed30d: 0, successRate30d: null, avgDuration: null }),
  /** The job's last five finished runs, newest first. */
  recent: z.array(JobRecentRun).default([]),
});
export type JobDetail = z.infer<typeof JobDetail>;

export const JobsPage = z.object({
  jobs: z.array(JobSummary),
  schedulerPaused: z.boolean(),
  /** The tile row: across the jobs in scope. */
  stats: z
    .object({
      /** Soonest enabled scheduled job. */
      nextRun: z.object({ job: z.string(), at: z.string() }).nullable(),
      runs30d: z.number().int(),
      failed30d: z.number().int(),
      successRate30d: z.number().nullable(),
      /** Sum over enabled cron jobs of fires per week × median duration ("4h 12m"). */
      scheduledPerWeek: z.string().nullable(),
    })
    .default({
      nextRun: null,
      runs30d: 0,
      failed30d: 0,
      successRate30d: null,
      scheduledPerWeek: null,
    }),
});
export type JobsPage = z.infer<typeof JobsPage>;

export const JobInput = z.object({
  name: z.string().min(1),
  description: z.string(),
  commands: z.array(z.string().min(1)).min(1),
  trigger: JobTrigger,
  cron: z.string().nullable(),
  environmentSlug: z.string(),
  notifyChannelIds: z.array(z.string()),
  generateDocs: z.boolean(),
  defer: z.boolean(),
  threads: z.number().int().min(1).max(32),
  timeout: z.string(),
  /**
   * Build with this dbt line instead of the project's pin. Null follows the project. The API
   * refuses it unless the job's environment does not contribute to lineage, and on
   * pull-request jobs.
   */
  dbtVersion: DbtLine.nullable().default(null),
});
export type JobInput = z.infer<typeof JobInput>;

export const JobAction = z.object({
  action: z.enum(["pause", "resume", "run", "delete"]),
  commands: z.array(z.string()).optional(),
  saveCommands: z.boolean().optional(),
});
export type JobAction = z.infer<typeof JobAction>;

// ---------------------------------------------------------------------------
// Tests screen
// ---------------------------------------------------------------------------

export const TestType = z.enum([
  "not_null",
  "unique",
  "relationships",
  "accepted_values",
  "custom",
]);
export type TestType = z.infer<typeof TestType>;
export const TestSummary = z.object({
  name: z.string(),
  model: z.string(),
  type: TestType,
  status: z.enum(["fail", "warn", "pass"]),
  severity: z.string(),
  rows: z.number().int(),
  lastRun: z.string(),
  /** 14 chars of g/w/f oldest → newest. */
  history: z.string(),
  muted: z.boolean(),
  flaky: z.boolean(),
});
export type TestSummary = z.infer<typeof TestSummary>;

/** Loaded when a test row is expanded: `GET /tests/:test/recent`. */
export const TestDetail = z.object({
  description: z.string(),
  file: z.string(),
  owner: z.string(),
  config: z.array(z.object({ key: z.string(), value: z.string() })),
  recent: z.array(
    z.object({
      run: z.string(),
      runId: z.string(),
      result: z.enum(["fail", "warn", "pass"]),
      when: z.string(),
    }),
  ),
});
export type TestDetail = z.infer<typeof TestDetail>;

export const UncoveredModel = z.object({
  model: z.string(),
  materialization: z.string(),
  folder: z.string(),
  downstream: z.number().int(),
  suggested: z.array(z.string()),
});
export type UncoveredModel = z.infer<typeof UncoveredModel>;

/** A run this screen queued, so the caller can navigate to it. `null` when nothing was queued. */
export const QueuedRun = z.object({ id: z.string(), number: z.number().int() }).nullable();
export type QueuedRun = z.infer<typeof QueuedRun>;
export const QualityActionResult = z.object({ ok: z.boolean(), run: QueuedRun });
export type QualityActionResult = z.infer<typeof QualityActionResult>;

export const TestsPage = z.object({
  tests: z.array(TestSummary),
  total: z.number().int(),
  modelsTotal: z.number().int(),
  covered: z.number().int(),
  /** Latest run whose command ran every test, not a selection; `null` if none has. */
  lastFullRun: z.object({ id: z.string(), number: z.number().int(), when: z.string() }).nullable(),
  uncovered: z.array(UncoveredModel),
  /** False when the requested environment has no test results of its own. */
  scoped: z.boolean(),
});
export type TestsPage = z.infer<typeof TestsPage>;

export const TestsAction = z.object({
  action: z.enum(["mute", "unmute", "rerun", "run_all"]),
  test: z.string().optional(),
  env: z.string().optional(),
});
export type TestsAction = z.infer<typeof TestsAction>;

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

export const SourceSummary = z.object({
  name: z.string(),
  loader: z.string(),
  lagMinutes: z.number().int(),
  warnAfter: z.string(),
  state: z.enum(["fresh", "stale", "error"]),
  usedBy: z.number().int(),
  /** 24 chars of g/w/f oldest → newest. */
  history: z.string(),
  /** ISO timestamp while alerts are snoozed for this source; omitted when it is not snoozed. */
  snoozedUntil: z.string().nullish(),
});
export type SourceSummary = z.infer<typeof SourceSummary>;

/** Loaded when a source row is expanded: `GET /sources/:name/checks`. */
export const SourceChecks = z.object({
  note: z.string(),
  schedule: z.string(),
  rows: z.string(),
  warnAfter: z.string(),
  errorAfter: z.string(),
  file: z.string(),
  loadedAtField: z.string(),
  columns: z.number().int(),
  downstream: z.array(z.string()),
  lastLoaded: z.string(),
  checks: z.array(
    z.object({
      runId: z.string(),
      run: z.string(),
      status: z.enum(["fresh", "stale", "error"]),
      minutes: z.number().int().nullable(),
      when: z.string(),
    }),
  ),
});
export type SourceChecks = z.infer<typeof SourceChecks>;

export const SourcesPage = z.object({
  sources: z.array(SourceSummary),
  loaders: z.array(z.string()),
  /** Latest run that reported source freshness results, or `null` if none has. */
  lastCheck: z.object({ id: z.string(), number: z.number().int(), when: z.string() }).nullable(),
  /** False when the requested environment has no freshness results of its own. */
  scoped: z.boolean(),
});
export type SourcesPage = z.infer<typeof SourcesPage>;

export const SourcesAction = z.object({
  action: z.enum(["check", "check_all", "snooze", "unsnooze", "thresholds"]),
  source: z.string().optional(),
  warnAfter: z.string().optional(),
  errorAfter: z.string().optional(),
  env: z.string().optional(),
});
export type SourcesAction = z.infer<typeof SourcesAction>;

// ---------------------------------------------------------------------------
// Issues
// ---------------------------------------------------------------------------

export const IssueKind = z.enum([
  "Test failure",
  "Compilation",
  "Freshness",
  "Warehouse",
  "Timeout",
  "Credentials",
]);
export const IssueSummary = z.object({
  id: z.string(),
  title: z.string(),
  kind: IssueKind,
  severity: z.enum(["error", "warning"]),
  status: z.enum(["open", "muted", "resolved"]),
  count: z.number().int(),
  lastSeen: z.string(),
  /** ISO timestamp of the last occurrence; the list sorts on this, not the label. */
  lastSeenAt: z.string(),
  jobs: z.array(z.string()),
  models: z.array(z.string()),
  isNew: z.boolean(),
  regressed: z.boolean(),
  example: z.string(),
  /** ISO timestamp while the issue is muted; omitted when it is not muted. */
  mutedUntil: z.string().nullish(),
  /** Id of the run the issue was last seen in; omitted when no run is attached. */
  latestRunId: z.string().nullish(),
  /** When the issue was first seen ("3 days ago"). */
  firstSeen: z.string().nullable().default(null),
  /** 14 digits, oldest day first: occurrences per day for the row sparkline (0–9, capped). */
  trend: z.string().default(""),
});
export type IssueSummary = z.infer<typeof IssueSummary>;

/** Loaded when an issue row is expanded: `GET /issues/:id`. */
export const IssueDetail = z.object({
  full: z.string(),
  hint: z.string(),
  occurrences: z.array(
    z.object({ runId: z.string(), run: z.string(), job: z.string(), when: z.string() }),
  ),
  more: z.number().int(),
  models: z.array(z.string()),
});
export type IssueDetail = z.infer<typeof IssueDetail>;

export const IssuesPage = z.object({
  issues: z.array(IssueSummary),
  /** False when the requested environment has no issues of its own. */
  scoped: z.boolean(),
});
export type IssuesPage = z.infer<typeof IssuesPage>;

export const IssuesAction = z.object({
  action: z.enum(["mute", "resolve", "reopen"]),
  id: z.string(),
});
export type IssuesAction = z.infer<typeof IssuesAction>;

// ---------------------------------------------------------------------------
// Alert rules
// ---------------------------------------------------------------------------

export const AlertEvent = z.enum([
  "run_failed",
  "test_failed",
  "source_stale",
  "issue_new",
  "issue_regressed",
  "run_duration",
  "credential_expiry",
  /** A metric turns Failed test, Old data or Broken (error), or Test warning (warning). */
  "metric_health",
]);
export type AlertEvent = z.infer<typeof AlertEvent>;

export const AlertThrottle = z.enum([
  "immediately",
  "once per issue",
  "once per 6h",
  "once per day",
]);

export const AlertRuleInput = z.object({
  name: z.string().min(1),
  event: AlertEvent,
  severity: z.enum(["any", "error", "warning"]),
  jobs: z.array(z.string()),
  selector: z.string(),
  channelIds: z.array(z.string()).min(1),
  throttle: AlertThrottle,
  threshold: z.string(),
  enabled: z.boolean(),
});
export type AlertRuleInput = z.infer<typeof AlertRuleInput>;

export const AlertRule = AlertRuleInput.extend({ id: z.string(), lastFired: z.string() });
export type AlertRule = z.infer<typeof AlertRule>;

/** One row of the "Recent deliveries" card, straight from `alert_deliveries`. */
export const AlertDelivery = z.object({
  id: z.string(),
  severity: z.enum(["error", "warning", "info"]),
  ok: z.boolean(),
  text: z.string(),
  rule: z.string(),
  channel: z.string(),
  when: z.string(),
  /** Run the alert was raised for, when there was one. */
  runId: z.string().nullable(),
});
export type AlertDelivery = z.infer<typeof AlertDelivery>;

export const AlertsPage = z.object({
  rules: z.array(AlertRule),
  channels: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      kind: z.string(),
      rules: z.number().int(),
      /** Outcome of the last delivery attempted for this channel; `null` = never used. */
      lastDelivery: z.object({ ok: z.boolean(), when: z.string() }).nullable(),
    }),
  ),
  /** Deliveries recorded in the last 7 days, split by outcome. */
  deliveries7d: z.object({ sent: z.number().int(), failed: z.number().int() }),
  recent: z.array(AlertDelivery),
  jobs: z.array(z.string()),
});
export type AlertsPage = z.infer<typeof AlertsPage>;

export const AlertsAction = z.object({
  action: z.enum(["enable", "disable", "delete"]),
  id: z.string(),
});
export type AlertsAction = z.infer<typeof AlertsAction>;

/** Result of `POST /channels/:id/test`: a real `deliver()` call, recorded as a delivery. */
export const ChannelTestResult = z.object({ ok: z.boolean(), detail: z.string() });
export type ChannelTestResult = z.infer<typeof ChannelTestResult>;

// ---------------------------------------------------------------------------
// Workspace fixtures shared by project screens: connections, teams, members
// ---------------------------------------------------------------------------

export const ConnectionTestStatus = z.enum(["queued", "running", "ok", "fail"]);
export type ConnectionTestStatus = z.infer<typeof ConnectionTestStatus>;

export const ConnectionSummary = z.object({
  id: z.string(),
  name: z.string(),
  type: ConnectionType,
  account: z.string(),
  role: z.string(),
  auth: z.enum(["Key-pair", "Password", "OAuth", "Service account", "None"]),
  keyExpiry: z.string().nullable(),
  keyWarning: z.boolean(),
  usedBy: z.string(),
  ownerTeam: z.string(),
  health: z.enum(["connected", "testing", "degraded", "untested"]),
  /** Outcome of the most recent `dbt debug` on this connection, or null when never tested. */
  lastTest: z
    .object({ status: ConnectionTestStatus, message: z.string(), at: z.string() })
    .nullable(),
});
export type ConnectionSummary = z.infer<typeof ConnectionSummary>;

/** Pick-list row: what a `Picker` needs and nothing more. */
export const ConnectionPick = z.object({
  id: z.string(),
  name: z.string(),
  type: ConnectionType,
  account: z.string(),
});
export type ConnectionPick = z.infer<typeof ConnectionPick>;

/** Query for the server-paged, server-filtered Connections table. */
export const ConnectionsQuery = z.object({
  q: z.string().default(""),
  type: z.string().default("all"),
  owner: z.string().default("all"),
  expiring: z.coerce.boolean().default(false),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(200).default(50),
});
export type ConnectionsQuery = z.infer<typeof ConnectionsQuery>;

/**
 * One server-side page of the Connections table. `types` and `ownerTeams` are facets over the
 * whole workspace (ignoring the current filters, like `RunsPage.jobs`), so the filter chips and
 * the owner-team picker don't collapse as the table narrows.
 */
export const ConnectionsPage = z.object({
  items: z.array(ConnectionSummary),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
  expiringCount: z.number().int(),
  types: z.array(ConnectionType),
  ownerTeams: z.array(z.object({ id: z.string(), count: z.number().int() })),
});
export type ConnectionsPage = z.infer<typeof ConnectionsPage>;

export const Team = z.object({
  id: z.string(),
  name: z.string(),
  meta: z.string(),
  group: z.string(),
});
export type Team = z.infer<typeof Team>;

export const WorkspaceMember = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  initials: z.string(),
  role: z.enum(["owner", "admin", "member", "service"]),
  identity: z.enum(["okta", "sso", "local", "token"]),
  mfa: z.boolean(),
  groups: z.array(z.string()),
  grants: z.array(z.object({ project: z.string(), role: ProjectRole })),
  seat: z.enum(["developer", "viewer", "service"]),
  lastActive: z.string(),
  deprovisioned: z.boolean(),
  you: z.boolean(),
});
export type WorkspaceMember = z.infer<typeof WorkspaceMember>;

// ---------------------------------------------------------------------------
// Environments screen
// ---------------------------------------------------------------------------

export const EnvironmentConfig = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  kind: z.enum(["production", "staging", "ci", "custom"]),
  connectionId: z.string(),
  connectionName: z.string(),
  database: z.string(),
  schema: z.string(),
  size: z.enum(["XS", "S", "M", "L"]),
  threads: z.number().int(),
  role: z.string(),
  jobs: z.number().int(),
  /** Runs here write the project's models and lineage. Off for an upgrade probe's target. */
  contributesToLineage: z.boolean(),
});
export type EnvironmentConfig = z.infer<typeof EnvironmentConfig>;

export const EnvironmentsPage = z.object({
  environments: z.array(EnvironmentConfig),
  inUse: z.array(
    z.object({
      connectionId: z.string(),
      name: z.string(),
      type: ConnectionType,
      meta: z.string(),
      usedBy: z.string(),
      keyLine: z.string(),
      warning: z.boolean(),
      testing: z.boolean(),
      /** Outcome of the last `dbt debug` on this connection. */
      status: z.enum(["connected", "failed", "never"]),
      lastTest: z.string(),
    }),
  ),
  workspaceConnections: z.number().int(),
});
export type EnvironmentsPage = z.infer<typeof EnvironmentsPage>;

export const EnvironmentInput = z.object({
  name: z.string().min(1),
  kind: z.enum(["production", "staging", "ci", "custom"]),
  connectionId: z.string(),
  schema: z.string().min(1),
  size: z.enum(["XS", "S", "M", "L"]),
  threads: z.number().int(),
  /** Default true; false makes this a safe target for a job on another dbt line. */
  contributesToLineage: z.boolean().default(true),
});
export type EnvironmentInput = z.infer<typeof EnvironmentInput>;

export const EnvironmentsAction = z.object({
  action: z.enum(["test_all", "test", "delete", "set_production"]),
  id: z.string().optional(),
  connectionId: z.string().optional(),
});
export type EnvironmentsAction = z.infer<typeof EnvironmentsAction>;

// ---------------------------------------------------------------------------
// Repository screen
// ---------------------------------------------------------------------------

/** Pull requests and merges are job triggers, so the repository keeps only where to read from. */
export const RepositorySettings = z.object({
  branch: z.string(),
  subdirectory: z.string(),
});
export type RepositorySettings = z.infer<typeof RepositorySettings>;

export const RepositoryPage = z.object({
  fullName: z.string(),
  url: z.string(),
  lastSynced: z.string(),
  sha: z.string(),
  settings: RepositorySettings,
});
export type RepositoryPage = z.infer<typeof RepositoryPage>;

// ---------------------------------------------------------------------------
// Project settings screen
// ---------------------------------------------------------------------------

export const ProjectSettingsGeneral = z.object({
  name: z.string().min(1),
  slug: z.string(),
  description: z.string(),
  ownerTeamId: z.string(),
  dbtVersion: DbtLine,
  timezone: z.string(),
  logRetention: z.enum(["30d", "90d", "1y"]),
  artifacts: z.boolean(),
});
export type ProjectSettingsGeneral = z.infer<typeof ProjectSettingsGeneral>;

/**
 * Base payload: enough for the nav, header and the tabs that stay cheap (Notifications,
 * Danger zone). General/Members/Tokens load their own data per tab (`GET /settings/<tab>`) so
 * opening the General tab does not also pay for the workspace's member list.
 */
export const ProjectSettingsPage = z.object({
  general: ProjectSettingsGeneral,
  notifications: z.object({ failures: z.boolean(), digest: z.boolean(), mentions: z.boolean() }),
  schedulerPaused: z.boolean(),
  jobsCount: z.number().int(),
});
export type ProjectSettingsPage = z.infer<typeof ProjectSettingsPage>;

export const ProjectSettingsMember = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  initials: z.string(),
  role: z.enum(["admin", "developer", "viewer", "service"]),
  lastActive: z.string(),
  auth: z.string(),
  you: z.boolean(),
});
export type ProjectSettingsMember = z.infer<typeof ProjectSettingsMember>;

export const ProjectSettingsGeneralTab = z.object({
  general: ProjectSettingsGeneral,
  envVars: z.array(z.object({ key: z.string(), value: z.string(), secret: z.boolean() })),
});
export type ProjectSettingsGeneralTab = z.infer<typeof ProjectSettingsGeneralTab>;

export const ProjectSettingsMembersTab = z.object({
  members: z.array(ProjectSettingsMember),
  /** Workspace owners/admins who can act on this project without an explicit grant. */
  adminCount: z.number().int(),
  pending: z.array(z.object({ email: z.string(), role: z.string(), when: z.string() })),
});
export type ProjectSettingsMembersTab = z.infer<typeof ProjectSettingsMembersTab>;

export const ProjectSettingsTokensTab = z.object({
  tokens: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      prefix: z.string(),
      scope: z.string(),
      lastUsed: z.string(),
      expires: z.string(),
    }),
  ),
});
export type ProjectSettingsTokensTab = z.infer<typeof ProjectSettingsTokensTab>;

/**
 * Tool calls one project token may make in a minute, unless the workspace's overrides say otherwise
 * (`agentCallsPerMinute`). Well above an agent at work, well below one in a loop.
 */
export const AGENT_CALLS_PER_MINUTE = 120;

/**
 * Scopes a project API token can be created with, all read through the MCP server:
 * - `metrics:read`: the project's metrics, their definitions and health. Every project token has it.
 * - `models:read`: models, their columns and tests, and the lineage between them.
 * - `runs:read`: recent runs, what failed in them, and the tests failing now.
 * A token holds one or more, stored space-separated (`metrics:read models:read`).
 */
export const PROJECT_TOKEN_SCOPES = ["metrics:read", "models:read", "runs:read"] as const;
export type ProjectTokenScope = (typeof PROJECT_TOKEN_SCOPES)[number];
/** The scope every project token carries: the MCP server is a metrics server first. */
export const BASE_TOKEN_SCOPE: ProjectTokenScope = "metrics:read";
/** What each scope lets an agent read, as the console names it. */
export const TOKEN_SCOPE_LABELS: Record<ProjectTokenScope, string> = {
  "metrics:read": "Metrics",
  "models:read": "Models and lineage",
  "runs:read": "Runs and tests",
};
/** The scopes a stored `scope` holds; unknown words are dropped. */
export const tokenScopes = (stored: string): ProjectTokenScope[] =>
  PROJECT_TOKEN_SCOPES.filter((s) => stored.split(/\s+/).includes(s));
/**
 * The scopes a request asks for, space-separated, in canonical order with the base scope added,
 * or null when it names a scope that does not exist.
 */
export function parseTokenScopes(asked: string): ProjectTokenScope[] | null {
  const words = asked.split(/\s+/).filter(Boolean);
  if (words.some((w) => !(PROJECT_TOKEN_SCOPES as readonly string[]).includes(w))) return null;
  return PROJECT_TOKEN_SCOPES.filter((s) => s === BASE_TOKEN_SCOPE || words.includes(s));
}
/** Lifetimes a token can be created with, in days. */
export const TOKEN_EXPIRY_DAYS = [30, 90, 365] as const;
/** Where the MCP server answers, on the console's own origin. */
export const MCP_PATH = "/api/mcp";
/** Where an agent runs; it picks the instructions the console shows when connecting it. */
export const AGENT_CLIENTS = ["claude_code", "cursor", "other"] as const;
export const AgentClient = z.enum(AGENT_CLIENTS);
export type AgentClient = z.infer<typeof AgentClient>;

export const ProjectSettingsAction = z.object({
  action: z.enum([
    "save_general",
    "add_member",
    "set_role",
    "remove_member",
    "revoke_invite",
    "set_notification",
    "create_token",
    "revoke_token",
    "set_agent_rule",
    "pause",
    "resume",
    "delete",
  ]),
  general: ProjectSettingsGeneral.optional(),
  memberId: z.string().optional(),
  role: z.string().optional(),
  email: z.string().optional(),
  key: z.string().optional(),
  value: z.boolean().optional(),
  tokenId: z.string().optional(),
  tokenName: z.string().optional(),
  tokenScope: z.string().optional(),
  tokenExpiryDays: z.number().int().optional(),
  /** create_token from the Agents page: where the agent runs. */
  tokenClient: AgentClient.optional(),
  /** set_agent_rule: what agents get for each state that is not healthy. */
  agentRule: AgentRule.optional(),
});
export type ProjectSettingsAction = z.infer<typeof ProjectSettingsAction>;

// ---------------------------------------------------------------------------
// Workspace screens
// ---------------------------------------------------------------------------

export const AccessGrant = z.object({
  kind: z.enum(["group", "member"]),
  id: z.string(),
  name: z.string(),
  sub: z.string(),
  role: ProjectRole,
});
export type AccessGrant = z.infer<typeof AccessGrant>;

/** One row of the workspace Projects table. Grants and members live on `ProjectGovernance`. */
export const WorkspaceProject = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  health: ProjectHealth,
  lastRun: z.object({ when: z.string(), job: z.string() }).nullable(),
  openIssues: z.number().int(),
  freshness: z.object({ fresh: z.number().int(), total: z.number().int() }),
  ownerTeamId: z.string(),
  jobs: z.number().int(),
  models: z.number().int(),
  repo: z.string(),
  branch: z.string(),
  subdirectory: z.string(),
  version: z.string(),
  environments: z.array(z.object({ name: z.string(), connectionId: z.string() })),
  paused: z.boolean(),
  archived: z.boolean(),
  /** The built-in sample project (absent = not the sample). */
  sample: z.boolean().optional(),
});
export type WorkspaceProject = z.infer<typeof WorkspaceProject>;

export const WorkspaceProjectsPage = z.object({
  projects: z.array(WorkspaceProject),
  openIssues: z.number().int(),
});
export type WorkspaceProjectsPage = z.infer<typeof WorkspaceProjectsPage>;

/** Loaded by the governance drawer only (`GET /projects/:project/governance`). */
export const ProjectGovernance = z.object({
  slug: z.string(),
  name: z.string(),
  repo: z.string(),
  ownerTeamId: z.string(),
  paused: z.boolean(),
  archived: z.boolean(),
  grants: z.array(AccessGrant),
  inheritedAdmins: z.number().int(),
});
export type ProjectGovernance = z.infer<typeof ProjectGovernance>;

export const GovernanceInput = z.object({
  ownerTeamId: z.string(),
  paused: z.boolean(),
  archived: z.boolean(),
  grants: z.array(AccessGrant),
});
export type GovernanceInput = z.infer<typeof GovernanceInput>;

export const WorkspaceProjectsAction = z.object({
  action: z.enum(["pause", "resume", "delete"]),
  ids: z.array(z.string()).min(1),
});
export type WorkspaceProjectsAction = z.infer<typeof WorkspaceProjectsAction>;

/** Non-secret, per-warehouse settings. Shown back to users; stored in Postgres. */
export const ConnectionDetails = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("DuckDB"),
    /** MotherDuck database name (`md:<database>`). */
    database: z.string(),
  }),
  z.object({
    type: z.literal("Postgres"),
    host: z.string(),
    port: z.number().int().min(1).max(65535).default(5432),
    database: z.string(),
    user: z.string(),
    ssl: z.boolean().default(true),
  }),
  z.object({
    type: z.literal("Snowflake"),
    account: z.string(),
    user: z.string(),
    role: z.string().default(""),
    warehouse: z.string(),
    database: z.string(),
    authMethod: z.enum(["password", "keypair"]).default("password"),
  }),
  z.object({
    type: z.literal("BigQuery"),
    project: z.string(),
    dataset: z.string(),
    location: z.string().default("US"),
  }),
  z.object({
    type: z.literal("Databricks"),
    host: z.string(),
    httpPath: z.string(),
    catalog: z.string().default(""),
  }),
  z.object({
    type: z.literal("Redshift"),
    host: z.string(),
    port: z.number().int().min(1).max(65535).default(5439),
    database: z.string(),
    user: z.string(),
  }),
]);
export type ConnectionDetails = z.infer<typeof ConnectionDetails>;

/** Write-only credentials. Which keys apply depends on the type; blank keeps the stored value. */
export const ConnectionSecrets = z.object({
  motherduckToken: z.string().optional(),
  password: z.string().optional(),
  privateKey: z.string().optional(),
  privateKeyPassphrase: z.string().optional(),
  serviceAccountJson: z.string().optional(),
  token: z.string().optional(),
});
export type ConnectionSecrets = z.infer<typeof ConnectionSecrets>;

/** Which secret fields each type needs (UI form + API validation share this). */
export const connectionSecretFields: Record<ConnectionType, (keyof ConnectionSecrets)[]> = {
  DuckDB: ["motherduckToken"],
  Postgres: ["password"],
  Snowflake: ["password", "privateKey", "privateKeyPassphrase"],
  BigQuery: ["serviceAccountJson"],
  Databricks: ["token"],
  Redshift: ["password"],
};

export const ConnectionInput = z.object({
  name: z.string().min(1),
  details: ConnectionDetails,
  secrets: ConnectionSecrets.optional(),
  ownerTeam: z.string().default(""),
  /** Project slugs allowed to use this connection; null = every project. */
  allowedProjects: z.array(z.string()).nullable().default(null),
});
export type ConnectionInput = z.infer<typeof ConnectionInput>;

export const ConnectionUpdate = z.object({
  name: z.string().min(1).optional(),
  details: ConnectionDetails.optional(),
  secrets: ConnectionSecrets.optional(),
  ownerTeam: z.string().optional(),
  allowedProjects: z.array(z.string()).nullable().optional(),
});
export type ConnectionUpdate = z.infer<typeof ConnectionUpdate>;

export const ConnectionTest = z.object({
  id: z.string(),
  status: ConnectionTestStatus,
  message: z.string(),
  /** Relative label ("2 min ago"). */
  at: z.string(),
});
export type ConnectionTest = z.infer<typeof ConnectionTest>;

export const ConnectionDetail = ConnectionSummary.extend({
  details: ConnectionDetails,
  credentials: z.object({
    configured: z.boolean(),
    setAt: z.string().nullable(),
    setBy: z.string().nullable(),
  }),
  lastTest: ConnectionTest.nullable(),
  allowedProjects: z.array(z.string()).nullable(),
  environments: z.array(
    z.object({
      project: z.string(),
      projectSlug: z.string(),
      environment: z.string(),
      environmentSlug: z.string(),
    }),
  ),
});
export type ConnectionDetail = z.infer<typeof ConnectionDetail>;

/** Bulk test. `ids` is required and non-empty: the server never fans out over a whole workspace. */
export const ConnectionsAction = z.object({
  action: z.literal("test_all"),
  ids: z.array(z.string()).min(1),
});
export type ConnectionsAction = z.infer<typeof ConnectionsAction>;

export const WorkspaceGroup = z.object({
  id: z.string(),
  name: z.string(),
  oktaId: z.string(),
  synced: z.string(),
  people: z.number().int(),
  mappings: z.array(z.object({ project: z.string(), role: ProjectRole })),
});
export type WorkspaceGroup = z.infer<typeof WorkspaceGroup>;

export const ServiceAccount = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  owner: z.string(),
  tokens: z.number().int(),
  scopes: z.string(),
  lastUsed: z.string(),
  enabled: z.boolean(),
});
export type ServiceAccount = z.infer<typeof ServiceAccount>;

export const AccessRequest = z.object({
  id: z.string(),
  requester: z.string(),
  email: z.string(),
  team: z.string(),
  project: z.string(),
  role: ProjectRole,
  reason: z.string(),
  when: z.string(),
  external: z.boolean(),
});
export type AccessRequest = z.infer<typeof AccessRequest>;

export const RoleDefinition = z.object({
  id: z.string(),
  name: z.string(),
  custom: z.boolean(),
  scope: z.enum(["Workspace", "Project"]),
  permissions: z.array(z.string()),
  assigned: z.number().int(),
});
export type RoleDefinition = z.infer<typeof RoleDefinition>;

/**
 * Header and tab counts only. Each tab loads its own rows:
 * `/members-page/{people,groups,service-accounts,requests,roles}`.
 */
export const MembersOverview = z.object({
  counts: z.object({
    people: z.number().int(),
    groups: z.number().int(),
    serviceAccounts: z.number().int(),
    requests: z.number().int(),
    roles: z.number().int(),
  }),
  pendingInvites: z.number().int(),
  scimSync: z.string(),
});
export type MembersOverview = z.infer<typeof MembersOverview>;

/** One server-side page of the People tab. */
export const MembersPeoplePage = z.object({
  members: z.array(WorkspaceMember),
  total: z.number().int(),
});
export type MembersPeoplePage = z.infer<typeof MembersPeoplePage>;

export const MembersAction = z.object({
  action: z.enum([
    "set_role",
    "deactivate",
    "reactivate",
    "grant",
    "revoke_grant",
    "approve",
    "deny",
    "invite",
    "add_mapping",
    "remove_mapping",
    "toggle_sa",
    "sync",
  ]),
  ids: z.array(z.string()).optional(),
  role: z.string().optional(),
  project: z.string().optional(),
  requestId: z.string().optional(),
  emails: z.array(z.string()).optional(),
  groupId: z.string().optional(),
  saId: z.string().optional(),
});
export type MembersAction = z.infer<typeof MembersAction>;

export const WorkspaceChannel = Channel.extend({
  ownerTeam: z.string(),
  allowed: z.string(),
  rules: z.number().int(),
});
export type WorkspaceChannel = z.infer<typeof WorkspaceChannel>;

export const ChannelInput = z.object({
  kind: Channel.shape.kind,
  name: z.string().min(1),
  target: z.string(),
  /**
   * The one credential a channel kind needs, write-only: the Slack incoming-webhook URL, the
   * PagerDuty routing key, or a webhook's bearer token. It is stored in the secret store under
   * the channel's `secretArn` and never comes back in a response. Kinds that need no
   * credential (email, github, teams) ignore it.
   */
  secret: z.string().optional(),
});
export type ChannelInput = z.infer<typeof ChannelInput>;

export const ChannelsAction = z.object({
  action: z.enum(["remove"]),
  id: z.string().optional(),
});
export type ChannelsAction = z.infer<typeof ChannelsAction>;

/**
 * Only what the database can answer today. Seats live here and nowhere else: Members reads the
 * same numbers rather than keeping a second copy.
 */
export const BillingPage = z.object({
  plan: z.string(),
  seats: z.object({ used: z.number().int(), total: z.number().int() }),
  projects: z.number().int(),
  runs30d: z.number().int(),
  usage: z.lazy(() => WorkspacePlan),
});
export type BillingPage = z.infer<typeof BillingPage>;

/**
 * Trial limits, for workspaces on the `trial` plan (`NEW_WORKSPACE_PLAN=trial`). The sample project is
 * extra: it counts toward compute minutes but not toward projects, repositories or environments.
 */
export const TRIAL_LIMITS = {
  days: 30,
  projects: 3,
  repositories: 3,
  /** Environments of the workspace's own across the workspace; CI environments are not counted. */
  environments: 4,
  computeMinutes: 100,
} as const;

/**
 * Per-workspace support knobs, stored in `workspaces.overrides` and read by
 * `planOf` before `TRIAL_LIMITS`. Support sets these from the internal console or by SQL;
 * **the product never shows them to a workspace user** and no user-facing route reads or writes
 * them. Every key is optional: a key that is absent means "use the default".
 *
 * The limit names mirror `TRIAL_LIMITS` exactly, so a new limit is one name in both places.
 * `plan` is the support-facing spelling and is wider than `workspaces.plan` (`trial`/`team`):
 * `paid` and `internal` both mean "no platform limits", and `internal` marks a workspace of
 * ours so usage reporting can leave it out later.
 */
export const WorkspaceOverrides = z.object({
  /** Projects other than the sample. */
  projects: z.number().int().min(0).max(10_000).optional(),
  repositories: z.number().int().min(0).max(10_000).optional(),
  /** Environments across the whole workspace; CI environments are never counted. */
  environments: z.number().int().min(0).max(10_000).optional(),
  computeMinutes: z.number().int().min(0).max(10_000_000).optional(),
  /** Overrides `workspaces.trial_ends_at`; ISO 8601. */
  trialEndsAt: z.string().datetime({ offset: true }).optional(),
  plan: z.enum(["trial", "paid", "internal"]).optional(),
  /** Support stop-switch: every run path refuses with the same 402 the trial uses. */
  runsPaused: z.boolean().optional(),
  /** Calls each agent's token may make in a minute, on any plan; `AGENT_CALLS_PER_MINUTE` if unset. */
  agentCallsPerMinute: z.number().int().min(1).max(10_000).optional(),
  /** Free-form on/off switches; nothing reads one yet, so a flag is inert until code does. */
  flags: z.record(z.string(), z.boolean()).optional(),
  /** Why support set this, for whoever reads the row next. */
  note: z.string().max(2000).optional(),
});
export type WorkspaceOverrides = z.infer<typeof WorkspaceOverrides>;

/**
 * A merge patch of the overrides object: a key set to `null` is removed, an absent key is left
 * alone. Same shape as `WorkspaceOverrides` with every value additionally nullable.
 */
export const WorkspaceOverridesPatch = z.object({
  projects: WorkspaceOverrides.shape.projects.nullable(),
  repositories: WorkspaceOverrides.shape.repositories.nullable(),
  environments: WorkspaceOverrides.shape.environments.nullable(),
  computeMinutes: WorkspaceOverrides.shape.computeMinutes.nullable(),
  trialEndsAt: WorkspaceOverrides.shape.trialEndsAt.nullable(),
  plan: WorkspaceOverrides.shape.plan.nullable(),
  runsPaused: WorkspaceOverrides.shape.runsPaused.nullable(),
  agentCallsPerMinute: WorkspaceOverrides.shape.agentCallsPerMinute.nullable(),
  flags: WorkspaceOverrides.shape.flags.nullable(),
  note: WorkspaceOverrides.shape.note.nullable(),
});
export type WorkspaceOverridesPatch = z.infer<typeof WorkspaceOverridesPatch>;

const Allowance = z.object({ used: z.number().int(), limit: z.number().int().nullable() });

/** What the sidebar meter and Billing show: the plan, its clock and what has been used. */
export const WorkspacePlan = z.object({
  plan: z.enum(["trial", "team"]),
  trial: z
    .object({
      daysLeft: z.number().int(),
      endsOn: z.string(),
      expired: z.boolean(),
    })
    .nullable(),
  /** Minutes of runner compute: each finished run's duration rounded up to the minute. */
  computeMinutes: Allowance,
  /** Projects other than the sample. */
  projects: Allowance,
  repositories: Allowance,
  /** Environments across the workspace, CI ones and the sample's excluded. */
  environments: Allowance,
});
export type WorkspacePlan = z.infer<typeof WorkspacePlan>;

// ---------------------------------------------------------------------------
// Staff (operations console) read models
//
// These belong to `/api/staff/*`, which only a bearer STAFF_API_TOKEN opens and which no
// user session can reach. They are deliberately narrow: a slug, a name, counts and dates.
// Nothing here may ever carry a secret ARN, a connection detail, a warehouse identifier, a
// token or a token hash — see docs/SECURITY.md, "Staff surface".
// ---------------------------------------------------------------------------

/** One workspace as the support list shows it. */
export const StaffWorkspace = z.object({
  slug: z.string(),
  name: z.string(),
  /** The effective plan after overrides: `trial`, `paid` or `internal`. */
  plan: z.enum(["trial", "paid", "internal"]),
  /** Null on a plan with no trial clock. */
  trialDaysLeft: z.number().int().nullable(),
  /** Compute minutes billed since the first of the current month (UTC). */
  minutesThisMonth: z.number().int(),
  /** Projects other than the sample. */
  projects: z.number().int(),
  /** ISO timestamp of the newest run, or null. */
  lastRunAt: z.string().nullable(),
  /** The owner membership's email; the first one when there are several, null when there is none. */
  ownerEmail: z.string().nullable(),
  /** `none`, `live` or `suspended` — the GitHub App install state, never a token. */
  github: z.enum(["none", "live", "suspended"]),
  /** True when any override key is set, so the list shows which workspaces are hand-tuned. */
  hasOverrides: z.boolean(),
  /** True when support has paused runs. */
  runsPaused: z.boolean(),
});
export type StaffWorkspace = z.infer<typeof StaffWorkspace>;

export const StaffWorkspaceList = z.object({
  workspaces: z.array(StaffWorkspace),
  page: z.number().int(),
  pageSize: z.number().int(),
  total: z.number().int(),
});
export type StaffWorkspaceList = z.infer<typeof StaffWorkspaceList>;

/** The list row plus what support needs to decide: the raw overrides and the limits in force. */
export const StaffWorkspaceDetail = StaffWorkspace.extend({
  createdAt: z.string(),
  /** `workspaces.trial_ends_at` as stored, before any override. */
  trialEndsAt: z.string().nullable(),
  overrides: z.lazy(() => WorkspaceOverrides),
  /** What `planOf` answers right now, overrides applied. */
  effective: z.lazy(() => WorkspacePlan),
  members: z.number().int(),
});
export type StaffWorkspaceDetail = z.infer<typeof StaffWorkspaceDetail>;

/** Adds days to the trial's effective end; a negative number shortens it. */
export const StaffExtendTrial = z.object({ days: z.number().int().min(-3650).max(3650) });
export type StaffExtendTrial = z.infer<typeof StaffExtendTrial>;

/** Read model of the Get started page; every state is derived from rows, none is stored. */
/**
 * A GitHub App installation connected to a workspace (docs/GITHUB-APP.md). One per workspace;
 * what tokens are minted from. Never carries a token.
 */
export const GithubInstallation = z.object({
  installationId: z.number().int(),
  /** The org or user the App is installed on, e.g. "satya1395". */
  account: z.string(),
  accountType: z.enum(["Organization", "User"]),
  repositorySelection: z.enum(["all", "selected"]),
  repositoryCount: z.number().int(),
  suspended: z.boolean(),
  connected: z.string(),
});
export type GithubInstallation = z.infer<typeof GithubInstallation>;

/** One hit of the wizard's live repository search; nothing is stored until one is picked. */
export const GithubRepo = z.object({
  fullName: z.string(),
  defaultBranch: z.string(),
  private: z.boolean(),
  /** ISO timestamp of the last push, null if GitHub did not say. */
  pushedAt: z.string().nullable(),
});
export type GithubRepo = z.infer<typeof GithubRepo>;

export const GithubRepoPage = z.object({
  repos: z.array(GithubRepo),
  /** More matched than were returned; narrow the search. */
  truncated: z.boolean(),
});
export type GithubRepoPage = z.infer<typeof GithubRepoPage>;

/** What `dbt_project.yml` probing found for one repository, branch and subdirectory. */
export const DbtProbe = z.object({
  found: z.boolean(),
  /** Where it was found ("/" or "/dbt/"); the wizard adopts it as the project subdirectory. */
  subdirectory: z.string(),
  branch: z.string(),
  /** `name:` and `profile:` from the file when found, else "". */
  name: z.string(),
  profile: z.string(),
  /** One sentence for the wizard's confirmation box. */
  message: z.string(),
});
export type DbtProbe = z.infer<typeof DbtProbe>;

export const GetStarted = z.object({
  canAdmin: z.boolean(),
  github: z.object({
    /** The workspace has an installation that is not suspended. */
    installed: z.boolean(),
    account: z.string(),
    /** Repositories the installation covers (from GitHub, refreshed by webhooks). */
    repositories: z.number().int(),
    /** @deprecated nothing is probed until a repository is picked; always 0. Removed next release. */
    dbtRepositories: z.number().int().default(0),
    /**
     * Where "Install GitHub App" goes: the App's install page with a signed `state` naming this
     * workspace (10-minute expiry); null when this stage has no App configured.
     */
    installUrl: z.string().nullable(),
    /**
     * "Already installed it on GitHub? Attach that installation": GitHub's authorize page with
     * the signed state; the callback attaches the one unclaimed installation the user belongs
     * to. Null when the stage's App has no OAuth client.
     */
    attachUrl: z.string().nullable().default(null),
    /** "Manage repository access": our start route to GitHub's configure page (state in a cookie). */
    manageUrl: z.string().nullable().default(null),
    installation: GithubInstallation.nullable().default(null),
  }),
  warehouse: z.object({
    connections: z.number().int(),
    /** The most recent connection whose test passed. */
    passing: z.object({ name: z.string(), when: z.string() }).nullable(),
  }),
  /** First project other than the sample. */
  project: z.object({ slug: z.string(), name: z.string() }).nullable(),
  sample: z
    .object({
      slug: z.string(),
      run: z
        .object({
          number: z.number().int(),
          status: RunStatus,
          progressPct: z.number().int().nullable(),
          progressLabel: z.string().nullable(),
        })
        .nullable(),
    })
    .nullable(),
  defaultTeam: z.object({ id: z.string(), name: z.string() }).nullable(),
  done: z.number().int(),
});
export type GetStarted = z.infer<typeof GetStarted>;

/** Creating the sample runs it at once, so the caller must acknowledge the compute it uses. */
export const SampleProjectInput = z.object({ acknowledgeCompute: z.literal(true) });
export type SampleProjectInput = z.infer<typeof SampleProjectInput>;

export const SampleProjectCreated = z.object({ slug: z.string(), runNumber: z.number().int() });
export type SampleProjectCreated = z.infer<typeof SampleProjectCreated>;

export const AuditEvent = z.object({
  id: z.string(),
  when: z.string(),
  actor: z.string(),
  initials: z.string().nullable(),
  tag: z.enum([
    "RUN",
    "REPO",
    "JOB",
    "ACCESS",
    "ALERT",
    "CONNECTION",
    "CHANNEL",
    "SETTINGS",
    "TOKEN",
    "AGENT",
    "SUPPORT",
  ]),
  text: z.string(),
  project: z.string(),
  source: z.string(),
  ageDays: z.number(),
});
export type AuditEvent = z.infer<typeof AuditEvent>;

/** Query for the server-paged, server-filtered Audit log. */
export const AuditQuery = z.object({
  q: z.string().default(""),
  tag: z.enum(["all", ...AuditEvent.shape.tag.options]).default("all"),
  range: z.enum(["24h", "7d", "30d", "1y"]).default("30d"),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(200).default(50),
});
export type AuditQuery = z.infer<typeof AuditQuery>;

export const AuditPage = z.object({
  events: z.array(AuditEvent),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
  streams: z.array(
    z.object({ id: z.string(), name: z.string(), target: z.string(), enabled: z.boolean() }),
  ),
});
export type AuditPage = z.infer<typeof AuditPage>;

export const WorkspaceSettingsPage = z.object({
  general: z.object({
    name: z.string(),
    slug: z.string(),
    region: z.string(),
    dbtVersion: DbtLine,
  }),
  sso: z.object({
    provider: z.string(),
    domains: z.string(),
    requireSso: z.boolean(),
    scim: z.boolean(),
    jit: z.boolean(),
  }),
  security: z.object({
    session: z.string(),
    allowlist: z.string(),
  }),
  tokens: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      prefix: z.string(),
      scope: z.string(),
      lastUsed: z.string(),
    }),
  ),
  projectsCount: z.number().int(),
});
export type WorkspaceSettingsPage = z.infer<typeof WorkspaceSettingsPage>;

export const WorkspaceSettingsAction = z.object({
  action: z.enum([
    "save_general",
    "set_sso",
    "set_security",
    "create_token",
    "revoke_token",
    "toggle_stream",
  ]),
  general: WorkspaceSettingsPage.shape.general.optional(),
  key: z.string().optional(),
  value: z.union([z.boolean(), z.string()]).optional(),
  tokenId: z.string().optional(),
  tokenName: z.string().optional(),
  tokenScope: z.string().optional(),
  tokenExpiryDays: z.number().int().optional(),
});
export type WorkspaceSettingsAction = z.infer<typeof WorkspaceSettingsAction>;

export const NewProjectInput = z.object({
  name: z.string(),
  repo: z.string(),
  branch: z.string(),
  subdirectory: z.string(),
  /**
   * The GitHub installation that grants access to `repo`; the API verifies the repository is
   * reachable through it before creating the project. Null for a repository the runner has
   * locally (`RUNNER_LOCAL_REPOS`) or a seeded one.
   */
  installationId: z.number().int().nullable().default(null),
  ownerTeamId: z.string(),
  environments: z.array(
    z.object({
      name: z.string(),
      kind: z.enum(["production", "staging", "ci"]),
      connectionId: z.string(),
      schema: z.string(),
      threads: z.number().int(),
    }),
  ),
  job: z
    .object({
      name: z.string(),
      commands: z.array(z.string()),
      trigger: JobTrigger,
      cron: z.string().nullable(),
      channelIds: z.array(z.string()),
    })
    .nullable(),
  runNow: z.boolean(),
  docs: z.boolean(),
});
export type NewProjectInput = z.infer<typeof NewProjectInput>;

// ---------------------------------------------------------------------------
// Runner protocol (bearer RUNNER_TOKEN, /api/runner/*)
// ---------------------------------------------------------------------------

/**
 * Runner protocol versions the API serves. A runner states its version in `X-Runner-Protocol`;
 * an unsupported one is refused at claim (426), never mid-run. Remove a version only when no
 * running run carries it (`docs/RELEASES.md`).
 *   2 — per-run tokens after claim. 1 (shared token throughout) is gone.
 *   3 — `RunSpec.sample`: the runner supplies the sample's code and its temporary
 *       database path. Sample runs are only handed to runners on 3 or later.
 */
export const RUNNER_PROTOCOLS = [2, 3] as const;
export const RUNNER_PROTOCOL_CURRENT = 3;
/** First protocol that can execute the built-in sample project. */
export const RUNNER_PROTOCOL_SAMPLE = 3;

export const RunnerClaimRequest = z.object({
  runnerId: z.string().min(1),
  adapters: z.array(z.string()).default([]),
});
export type RunnerClaimRequest = z.infer<typeof RunnerClaimRequest>;

export const RunSpec = z.object({
  runId: z.string(),
  /** Bearer for every call about this run after claim; dies with the run. Never logged. */
  runToken: z.string(),
  number: z.number().int(),
  workspace: z.string(),
  project: z.string(),
  repo: z.object({
    fullName: z.string(),
    branch: z.string(),
    sha: z.string().nullable(),
    subdirectory: z.string(),
    /**
     * Installation token minted at claim for this one repository, read-only, one hour; used in
     * the clone URL, redacted from logs, never stored. Null for public/local repositories.
     */
    token: z.string().nullable().default(null),
  }),
  environment: z.object({
    slug: z.string(),
    schema: z.string(),
    threads: z.number().int(),
    connectionType: ConnectionType,
    /** Resolved dbt profile target; never persisted or logged. */
    profile: z.record(z.string(), z.unknown()),
  }),
  steps: z.array(
    z.object({ index: z.number().int(), name: z.string(), command: z.string().nullable() }),
  ),
  envVars: z.record(z.string(), z.string()),
  /**
   * Which `envVars` came from the secret store. The runner masks their values in every log line
   * it stores. Additive with a default, so older runners keep working (docs/RELEASES.md rule 1).
   */
  secretEnvKeys: z.array(z.string()).default([]),
  /**
   * The job's timeout in seconds: the runner stops dbt and fails the run when it is exceeded.
   * Additive with a default, so older runners keep working (docs/RELEASES.md rule 1).
   */
  timeoutSeconds: z.number().int().positive().nullable().default(null),
  generateDocs: z.boolean(),
  defer: z.boolean(),
  /** Run-token path that serves the production manifest for slim CI (`--defer --state`); null when none exists yet. */
  deferManifest: z.string().nullable().default(null),
  /**
   * The built-in sample (protocol 3): the runner copies the sample code it ships with instead of
   * cloning, and points the DuckDB profile at a file inside this run's workdir, which is deleted
   * when the run ends. The API never names a path on the runner.
   */
  sample: z.boolean().default(false),
  /**
   * Which dbt line the runner executes this run with (`/opt/dbt/<line>/bin/dbt` in the image).
   * Additive with a default, so a runner that predates lines keeps working (docs/RELEASES.md
   * rule 1); `version` is informational, for the run log's first line.
   */
  dbt: z
    .object({ line: DbtLine, version: z.string() })
    .default({ line: DBT_DEFAULT_LINE, version: DBT_LINES[DBT_DEFAULT_LINE].dbt }),
});
export type RunSpec = z.infer<typeof RunSpec>;

export const RunnerStepUpdate = z.object({
  state: StepState,
  sub: z.string().optional(),
  errors: z.number().int().optional(),
  warnings: z.number().int().optional(),
  seconds: z.number().optional(),
});
export type RunnerStepUpdate = z.infer<typeof RunnerStepUpdate>;

export const RunnerLogBatch = z.object({
  step: z.number().int(),
  lines: z.array(
    z.object({
      ts: z.string(),
      level: LogLevel,
      msg: z.string(),
      hl: z.boolean().optional(),
      routine: z.boolean().optional(),
    }),
  ),
});
export type RunnerLogBatch = z.infer<typeof RunnerLogBatch>;

export const RunnerResultsBatch = z.object({
  step: z.number().int(),
  nodes: z.array(
    z.object({
      uniqueId: z.string(),
      type: z.enum(["model", "test", "seed", "snapshot", "source", "operation"]),
      name: z.string(),
      status: z.string(),
      executionMs: z.number().int(),
      rows: z.number().int().nullable(),
      failures: z.number().int().nullable(),
      message: z.string(),
      /** Source nodes only: dbt's freshness age in minutes. Never reuse `rows` for this. */
      freshnessMinutes: z.number().int().nullable().optional(),
      /** Source nodes only: dbt's `max_loaded_at`, ISO. */
      maxLoadedAt: z.string().nullable().optional(),
      /** Source nodes only: the source's freshness rules from dbt, as "30m", "2h" or "1d". */
      warnAfter: z
        .string()
        .regex(/^\d+[mhd]$/)
        .nullable()
        .optional(),
      errorAfter: z
        .string()
        .regex(/^\d+[mhd]$/)
        .nullable()
        .optional(),
    }),
  ),
});
export type RunnerResultsBatch = z.infer<typeof RunnerResultsBatch>;

export const RunnerFinish = z.object({
  status: z.enum(["succeeded", "warning", "failed", "cancelled"]),
  summary: z.string(),
});
export type RunnerFinish = z.infer<typeof RunnerFinish>;

/** Handed to a runner instead of a run: prove a connection works with `dbt debug`. */
export const ConnectionTestSpec = z.object({
  kind: z.literal("connection_test"),
  testId: z.string(),
  /** Bearer for the finish call; only valid for this test. */
  runToken: z.string(),
  connectionType: ConnectionType,
  profile: z.record(z.string(), z.unknown()),
});
export type ConnectionTestSpec = z.infer<typeof ConnectionTestSpec>;
export const ConnectionTestFinish = z.object({ ok: z.boolean(), message: z.string() });

export const RunnerHeartbeat = z.object({ cancelRequested: z.boolean(), status: RunStatus });
export type RunnerHeartbeat = z.infer<typeof RunnerHeartbeat>;

// ---------------------------------------------------------------------------
// Upgrade report
// ---------------------------------------------------------------------------

/**
 * One night of an upgrade probe: the probe run on the next dbt line against the project's
 * nearest earlier production run on the current one. Computed on read from `runs`,
 * `run_results` and `run_logs`; nothing is stored, and Home never loads it.
 */
export const UpgradeNightVerdict = z.enum(["clean", "differs", "probe_failed", "no_baseline"]);
export type UpgradeNightVerdict = z.infer<typeof UpgradeNightVerdict>;

export const UpgradeRunRef = z.object({
  id: z.string(),
  number: z.number().int(),
  /** Exact dbt version the run built with, "" for a run recorded before versions were kept. */
  version: z.string(),
  status: RunStatus,
  durationMs: z.number().int().nullable(),
  /** ISO 8601. */
  startedAt: z.string(),
});
export type UpgradeRunRef = z.infer<typeof UpgradeRunRef>;

export const UpgradeNight = z.object({
  probe: UpgradeRunRef,
  baseline: UpgradeRunRef.nullable(),
  modelsFailedOnlyOnProbe: z.array(z.string()),
  modelsFailedOnlyOnBaseline: z.array(z.string()),
  /** Tests whose outcome differs, by name, with both outcomes. */
  testsChanged: z.array(z.object({ name: z.string(), baseline: z.string(), probe: z.string() })),
  /** Deprecation warnings the probe emitted and the baseline did not, deduplicated. */
  deprecations: z.array(z.object({ message: z.string(), count: z.number().int() })),
  verdict: UpgradeNightVerdict,
  /** One sentence a reviewer can read without the table. */
  summary: z.string(),
});
export type UpgradeNight = z.infer<typeof UpgradeNight>;

export const UpgradeProbe = z.object({
  jobId: z.string(),
  jobSlug: z.string(),
  jobName: z.string(),
  line: DbtLine,
  version: z.string(),
  environmentSlug: z.string(),
  environmentName: z.string(),
  /** Newest first. */
  nights: z.array(UpgradeNight),
  totals: z.object({
    nights: z.number().int(),
    clean: z.number().int(),
    differing: z.number().int(),
    failed: z.number().int(),
    noBaseline: z.number().int(),
  }),
  /** "28 of 30 nights clean · 2 nights: 1 test changed outcome" */
  rollup: z.string(),
});
export type UpgradeProbe = z.infer<typeof UpgradeProbe>;

export const UpgradeReport = z.object({
  project: z.object({
    slug: z.string(),
    name: z.string(),
    line: DbtLine,
    version: z.string(),
  }),
  /** Window the report covers, in days back from now. */
  days: z.number().int(),
  /** Jobs on this project that build with a line other than the project's pin. */
  probes: z.array(UpgradeProbe),
});
export type UpgradeReport = z.infer<typeof UpgradeReport>;

// ---------------------------------------------------------------------------
// Agents: the project's metrics:read tokens and the questions they asked the MCP server.
// ---------------------------------------------------------------------------

/** What an agent was told: a metric's health, the list (listed), no such metric, or an error. */
/**
 * What a tool call was told: a metric's health; `listed` for an answer about many things or about
 * models and runs (its `detail` says what); `no_metric` or `not_found` when what it named does not
 * exist; `error` when the call failed.
 */
export const AgentOutcome = z.enum([
  ...MetricHealthState.options,
  "listed",
  "no_metric",
  "not_found",
  "error",
]);
export type AgentOutcome = z.infer<typeof AgentOutcome>;

export const AgentQuestion = z.object({
  id: z.string(),
  /** ISO time it asked. */
  at: z.string(),
  /** The token, or null once it is revoked; the name is kept either way. */
  agentId: z.string().nullable(),
  agentName: z.string(),
  tool: z.string(),
  metric: z.string().nullable(),
  /** What a model or run tool asked about: a model's name, a search, a run number. */
  subject: z.string().nullable(),
  environment: z.string().nullable(),
  environmentSlug: z.string().nullable(),
  outcome: AgentOutcome,
  /** The answer carried at least one metric that is not healthy. */
  warned: z.boolean(),
  /** The metric it asked about was held back by the project's rule. */
  held: z.boolean(),
  detail: z.string().nullable(),
});
export type AgentQuestion = z.infer<typeof AgentQuestion>;

export const AgentSummary = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  client: AgentClient.nullable(),
  createdBy: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  lastQuestionAt: z.string().nullable(),
  /** In the last 7 days. */
  questions: z.number().int(),
  warned: z.number().int(),
  /** What its token lets it read. */
  scopes: z.array(z.enum(PROJECT_TOKEN_SCOPES)),
});
export type AgentSummary = z.infer<typeof AgentSummary>;

export const AgentsPage = z.object({
  agents: z.array(AgentSummary),
  /** The project's latest questions, newest first. */
  recent: z.array(AgentQuestion),
  /** What agents get for each state that is not healthy. */
  rule: AgentRule,
});
export type AgentsPage = z.infer<typeof AgentsPage>;

export const AgentDetail = z.object({
  agent: AgentSummary,
  /** Metrics it read in the last 7 days, most asked first, with their health now. */
  metrics: z.array(
    z.object({
      name: z.string(),
      asked: z.number().int(),
      environmentSlug: z.string(),
      /** Null when the metric or its environment is gone. */
      health: MetricHealthState.nullable(),
    }),
  ),
  /** Its latest questions, newest first. */
  questions: z.array(AgentQuestion),
});
export type AgentDetail = z.infer<typeof AgentDetail>;
