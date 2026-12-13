import type {
  ActiveRuns,
  LogEntry,
  LogLine,
  RunAction,
  RunArtifactsTab,
  RunDetail,
  RunListItem,
  RunModelRow,
  RunModelsTab,
  RunSourceRow,
  RunSourcesTab,
  RunStatusUpdate,
  RunStep,
  RunsPage,
  RunsQuery,
  RunTestRow,
  RunTestsTab,
  StepLogs,
} from "@starfield/contracts";

/**
 * Runs fixture + a small state machine for the #4812 re-run flow. This is the
 * shape the API returns; the mock only fakes time.
 */

const scheduler = { name: "Scheduler", initials: null };
const UT = { name: "Uma Torres", initials: "UT" };
const MR = { name: "M. Reyes", initials: "MR" };
const JK = { name: "J. Kim", initials: "JK" };

type Seed = [
  number,
  string,
  string,
  RunListItem["status"],
  string,
  string,
  string,
  RunListItem["kind"],
  string,
  RunListItem["triggeredBy"],
  boolean,
  string?,
];
const seeds: Seed[] = [
  [
    4813,
    "daily_build",
    "Manual · --select +orders",
    "running",
    "2m 05s",
    "2 min ago",
    "dbt run · 87/142 models",
    "manual",
    "a3f9c1e",
    UT,
    true,
  ],
  [
    4812,
    "daily_build",
    "Scheduled",
    "failed",
    "6m 41s",
    "18 min ago",
    "142 models · 2 tests failed",
    "scheduled",
    "a3f9c1e",
    scheduler,
    false,
  ],
  [
    4811,
    "hourly_freshness",
    "Scheduled",
    "warning",
    "0m 52s",
    "38 min ago",
    "12 sources · 1 stale",
    "scheduled",
    "a3f9c1e",
    scheduler,
    false,
  ],
  [
    4810,
    "ci · PR #312",
    "Pull request",
    "succeeded",
    "2m 13s",
    "1h ago",
    "9 modified models · 31 tests",
    "ci",
    "7b21d90",
    MR,
    false,
    "ci",
  ],
  [
    4809,
    "hourly_freshness",
    "Scheduled",
    "succeeded",
    "0m 48s",
    "1h ago",
    "12 sources fresh",
    "scheduled",
    "9e4c2ab",
    scheduler,
    false,
  ],
  [
    4808,
    "daily_build",
    "Manual · UT",
    "succeeded",
    "6m 02s",
    "Yesterday 14:22",
    "142 models · 322 tests",
    "manual",
    "9e4c2ab",
    UT,
    false,
  ],
  [
    4807,
    "daily_build",
    "Scheduled",
    "succeeded",
    "5m 58s",
    "Yesterday 06:00",
    "142 models · 322 tests",
    "scheduled",
    "9e4c2ab",
    scheduler,
    false,
  ],
  [
    4806,
    "ci · PR #311",
    "Pull request",
    "failed",
    "1m 40s",
    "Yesterday 11:05",
    "compile error in fct_revenue",
    "ci",
    "c17e33f",
    JK,
    false,
    "ci",
  ],
  [
    4805,
    "hourly_freshness",
    "Scheduled",
    "succeeded",
    "0m 51s",
    "Yesterday 05:00",
    "12 sources fresh",
    "scheduled",
    "9e4c2ab",
    scheduler,
    false,
  ],
  [
    4804,
    "weekly_full_refresh",
    "Scheduled",
    "succeeded",
    "21m 17s",
    "Sun 02:00",
    "142 models · full refresh",
    "scheduled",
    "5d0a8e1",
    scheduler,
    false,
  ],
  [
    4803,
    "daily_build",
    "Manual · JK",
    "cancelled",
    "0m 34s",
    "Sat 17:48",
    "cancelled during dbt run",
    "manual",
    "5d0a8e1",
    JK,
    false,
  ],
  [
    4802,
    "daily_build",
    "Scheduled",
    "succeeded",
    "6m 10s",
    "Sat 06:00",
    "142 models · 322 tests",
    "scheduled",
    "5d0a8e1",
    scheduler,
    false,
  ],
  [
    4801,
    "staging_build",
    "Scheduled",
    "succeeded",
    "5m 40s",
    "Yesterday 05:00",
    "staging marts",
    "scheduled",
    "9e4c2ab",
    scheduler,
    false,
    "staging",
  ],
  [
    4798,
    "daily_build",
    "Scheduled",
    "succeeded",
    "5m 49s",
    "Fri 06:00",
    "142 models · 322 tests",
    "scheduled",
    "5d0a8e1",
    scheduler,
    false,
  ],
  [
    4794,
    "daily_build",
    "Scheduled",
    "warning",
    "6m 05s",
    "Thu 06:00",
    "142 models · 1 warning",
    "scheduled",
    "5d0a8e1",
    scheduler,
    false,
  ],
  [
    4794 - 6,
    "staging_build",
    "Manual",
    "succeeded",
    "5m 02s",
    "Fri 05:00",
    "142 models",
    "manual",
    "5d0a8e1",
    MR,
    false,
    "staging",
  ],
  [
    4794 - 14,
    "staging_build",
    "Scheduled",
    "warning",
    "5m 40s",
    "Wed 05:00",
    "3 tests warned",
    "scheduled",
    "2ab77d0",
    scheduler,
    false,
    "staging",
  ],
];

/** Commit shas are a detail of the run, not of the list row; the detail view reads them here. */
const commits = new Map<string, string>();

export const runs: RunListItem[] = seeds.map(
  ([
    number,
    job,
    trigger,
    status,
    duration,
    when,
    result,
    kind,
    commit,
    triggeredBy,
    overridden,
    env,
  ]) => {
    commits.set(`run_${number}`, commit);
    return {
      id: `run_${number}`,
      number,
      job,
      trigger,
      status,
      result,
      duration,
      when,
      overridden,
      kind,
      failedStep: status === "failed" ? "dbt test" : null,
      commit: "a3f9c1e",
      triggeredBy,
      progress: status === "running" ? { pct: 61, label: result } : null,
      environmentSlug: env ?? "prod",
    };
  },
);

export const commitOf = (id: string) => commits.get(id) ?? "";

let nextNumber = 4814;

// The seeded running run (#4813) finishes ~25s after the mocks load so "Run now" frees up.
// Browser only: node consumers (the database seed) want static rows.
if ("document" in globalThis) {
  const seeded = runs.find((r) => r.id === "run_4813");
  if (seeded) {
    let pct = 61;
    const tick = setInterval(() => {
      pct = Math.min(100, pct + 8);
      seeded.progress = { pct, label: `dbt run · ${Math.round((pct / 100) * 142)}/142 models` };
      seeded.result = seeded.progress.label;
      if (pct >= 100) {
        clearInterval(tick);
        seeded.status = "succeeded";
        seeded.progress = null;
        seeded.result = "23 models · 61 tests";
        seeded.duration = "3m 18s";
      }
    }, 5_000);
  }
}

/** Adds a manual run at the top; flips to succeeded after a few seconds. */
export function startRun(env: string, job: string, commands?: string[]): RunListItem {
  const run: RunListItem = {
    id: `run_${nextNumber}`,
    number: nextNumber++,
    job,
    trigger: commands ? `Manual · ${commands.join(" && ")}` : "Manual · UT",
    status: "running",
    result: "dbt build · 0/142 models",
    duration: "0m 03s",
    when: "just now",
    overridden: Boolean(commands),
    kind: "manual",
    failedStep: null,
    commit: "a3f9c1e",
    triggeredBy: UT,
    progress: { pct: 2, label: "dbt build · 0/142 models" },
    environmentSlug: env,
  };
  runs.unshift(run);
  let pct = 2;
  const tick = setInterval(() => {
    pct = Math.min(100, pct + 17);
    run.progress = { pct, label: `dbt build · ${Math.round((pct / 100) * 142)}/142 models` };
    run.result = run.progress.label;
    if (pct >= 100) {
      clearInterval(tick);
      run.status = "succeeded";
      run.progress = null;
      run.result = "142 models · 322 tests";
      run.duration = "5m 47s";
    }
  }, 1000);
  return run;
}

/** Production scope also lists CI runs: they defer to production artifacts and gate merges to main. */
export const runsForEnv = (env: string) =>
  runs.filter((r) => r.environmentSlug === env || (env === "prod" && r.environmentSlug === "ci"));

export function listRuns(q: RunsQuery): RunsPage {
  const envRuns = runsForEnv(q.env);
  const needle = q.q.trim().toLowerCase();
  const filtered = envRuns.filter(
    (r) =>
      (q.status === "all" || r.status === q.status) &&
      (q.job === "all" || r.job === q.job) &&
      (q.trigger === "all" || r.kind === q.trigger) &&
      (!needle ||
        `#${r.number}`.includes(needle) ||
        r.job.toLowerCase().includes(needle) ||
        r.result.toLowerCase().includes(needle) ||
        r.trigger.toLowerCase().includes(needle)),
  );
  const start = (q.page - 1) * q.pageSize;
  const finished = filtered.filter((r) => r.status !== "running" && r.status !== "queued");
  const succeeded = finished.filter((r) => r.status === "succeeded").length;
  const days = new Map<string, { ok: number; warn: number; fail: number }>();
  for (const r of filtered) {
    const bucket = days.get(r.when) ?? { ok: 0, warn: 0, fail: 0 };
    if (r.status === "succeeded") bucket.ok += 1;
    else if (r.status === "warning") bucket.warn += 1;
    else if (r.status === "failed") bucket.fail += 1;
    days.set(r.when, bucket);
  }
  return {
    items: filtered.slice(start, start + q.pageSize),
    total: filtered.length,
    totalAll: envRuns.length,
    running: envRuns.filter((r) => r.status === "running").length,
    page: q.page,
    pageSize: q.pageSize,
    jobs: Array.from(new Set(envRuns.map((r) => r.job))),
    mainJob:
      q.env === "prod"
        ? { id: "job_daily", name: "daily_build" }
        : { id: "job_staging", name: "staging_build" },
    stats: {
      finished: finished.length,
      succeeded,
      failed: finished.filter((r) => r.status === "failed").length,
      warned: finished.filter((r) => r.status === "warning").length,
      successRate: finished.length ? Math.round((succeeded / finished.length) * 1000) / 10 : 100,
      count: filtered.length,
      perDayAvg: Math.round((filtered.length / 7) * 10) / 10,
      medianMs: 51_000,
      p95Ms: 400_000,
      runTimeMs: 4 * 3600_000 + 12 * 60_000,
    },
    perDay: Array.from(days.entries())
      .reverse()
      .map(([day, b]) => ({ day, ...b })),
  };
}

// --- Run detail state ------------------------------------------------------

interface DetailState {
  status: RunListItem["status"];
  stepStates: Record<number, RunStep["state"]>;
  progress: number;
  fixed: boolean;
  retries: number;
  extraLines: Record<number, LogLine[]>;
  timer: ReturnType<typeof setInterval> | null;
}

const states = new Map<string, DetailState>();

function stateFor(id: string): DetailState {
  let s = states.get(id);
  if (!s) {
    const run = runs.find((r) => r.id === id);
    const status = run?.status ?? "succeeded";
    const failed = status === "failed";
    const cancelled = status === "cancelled";
    s = {
      status,
      stepStates: {
        1: "pass",
        2: "pass",
        3: "pass",
        4: cancelled ? "cancel" : status === "running" ? "run" : "pass",
        5: failed ? "fail" : cancelled || status === "running" ? "pending" : "pass",
        6: failed || cancelled || status === "running" ? "skip" : "pass",
      },
      progress: 61,
      fixed: false,
      retries: 0,
      extraLines: {},
      timer: null,
    };
    states.set(id, s);
  }
  return s;
}

const stepDefs = [
  { index: 1, name: "Clone repository", command: null, seconds: 4, duration: "4s" },
  { index: 2, name: "dbt deps", command: "dbt deps", seconds: 12, duration: "12s" },
  { index: 3, name: "dbt seed", command: "dbt seed", seconds: 8, duration: "8s" },
  {
    index: 4,
    name: "dbt run",
    command: "dbt run --exclude tag:nightly",
    seconds: 302,
    duration: "5m 02s",
  },
  {
    index: 5,
    name: "dbt test",
    command: "dbt test --exclude tag:nightly",
    seconds: 75,
    duration: "1m 15s",
  },
  { index: 6, name: "dbt docs generate", command: "dbt docs generate", seconds: 9, duration: "9s" },
];

function buildSteps(s: DetailState): RunStep[] {
  const subs: Record<number, [string, string]> = {
    1: ["acme/analytics @ a3f9c1e", "acme/analytics @ a3f9c1e"],
    2: ["3 packages installed", "3 packages installed"],
    3: ["3 seeds loaded", "3 seeds loaded"],
    4: ["142 models · 0 errors", "142 models · 0 errors"],
    5: ["322 tests · 2 failed · 4 warn", "322 tests · all passed"],
    6: ["Skipped · previous step failed", "catalog.json written"],
  };
  return stepDefs.map((d) => {
    const state = s.stepStates[d.index] ?? "pending";
    const done = state === "pass" || state === "fail";
    const [before, after] = subs[d.index] ?? ["", ""];
    return {
      ...d,
      state,
      duration: done
        ? d.duration
        : state === "run" || state === "pending"
          ? null
          : state === "skip"
            ? null
            : "0m 34s",
      sub:
        state === "pending"
          ? "Queued"
          : state === "run"
            ? "Running…"
            : state === "cancel"
              ? "Cancelled"
              : state === "skip"
                ? "Skipped · previous step failed"
                : s.fixed
                  ? after
                  : before,
      progress: state === "run" ? s.progress : null,
      errors: d.index === 5 && state === "fail" ? 2 : 0,
      warnings: d.index === 5 && !s.fixed && done ? 4 : 0,
    };
  });
}

const models: RunModelRow[] = [
  ["stg_customers", "models/staging/shopify", "view", "1.1s", 1.1, null, false],
  ["stg_orders", "models/staging/shopify", "view", "1.0s", 1.0, null, false],
  ["stg_payments", "models/staging/stripe", "view", "0.9s", 0.9, null, true],
  ["dim_customers", "models/marts/core", "table", "14.2s", 14.2, "48,211", false],
  ["dim_dates", "models/marts/core", "table", "2.4s", 2.4, "7,305", false],
  ["orders", "models/marts/core", "table", "31.8s", 31.8, "812,406", true],
  ["fct_orders", "models/marts/core", "incremental", "1m 48s", 108.2, "48,211", true],
  ["fct_payments", "models/marts/finance", "incremental", "52.6s", 52.6, "71,930", false],
  ["customer_ltv", "models/marts/core", "table", "41.0s", 41.0, "48,211", false],
  ["orders_daily", "models/marts/core", "table", "9.7s", 9.7, "1,461", false],
  ["rpt_revenue", "models/marts/finance", "table", "27.3s", 27.3, "18,240", false],
  ["rpt_cohorts", "models/marts/growth", "table", "19.9s", 19.9, "3,120", false],
  ["mart_finance", "models/marts/finance", "table", "22.5s", 22.5, "9,004", false],
  ["int_sessions", "models/intermediate", "ephemeral", "—", 0, null, false],
].map(([name, path, materialized, duration, seconds, rows, changed]) => ({
  name: name as string,
  path: path as string,
  materialized: materialized as RunModelRow["materialized"],
  status: "success" as const,
  duration: duration as string,
  seconds: seconds as number,
  rows: rows as string | null,
  changed: changed as boolean,
}));

const testSeeds: [string, string, "fail" | "warn" | "pass", string, string, number, string][] = [
  [
    "not_null_orders_customer_id",
    "orders",
    "fail",
    "FAIL 214",
    "1.92s",
    214,
    "models/marts/orders.yml",
  ],
  [
    "unique_stg_payments_payment_id",
    "stg_payments",
    "fail",
    "FAIL 3",
    "0.71s",
    3,
    "models/staging/stripe/stg_stripe.yml",
  ],
  [
    "relationships_orders_customer_id__customers",
    "orders",
    "warn",
    "WARN 9",
    "1.40s",
    9,
    "models/marts/orders.yml",
  ],
  [
    "accepted_values_payments_status",
    "stg_payments",
    "warn",
    "WARN 2",
    "0.66s",
    2,
    "models/staging/stripe/stg_stripe.yml",
  ],
  [
    "dbt_expectations_expect_row_count_orders_daily",
    "orders_daily",
    "warn",
    "WARN 1",
    "0.90s",
    1,
    "models/marts/orders_daily.yml",
  ],
  [
    "not_null_customers_email",
    "dim_customers",
    "warn",
    "WARN 4",
    "0.52s",
    4,
    "models/marts/dim_customers.yml",
  ],
  [
    "accepted_values_orders_status",
    "orders",
    "pass",
    "PASS",
    "0.84s",
    0,
    "models/marts/orders.yml",
  ],
  [
    "unique_dim_customers_customer_id",
    "dim_customers",
    "pass",
    "PASS",
    "0.61s",
    0,
    "models/marts/dim_customers.yml",
  ],
  [
    "not_null_fct_orders_amount",
    "fct_orders",
    "pass",
    "PASS",
    "1.05s",
    0,
    "models/marts/fct_orders.yml",
  ],
  [
    "unique_fct_payments_payment_id",
    "fct_payments",
    "pass",
    "PASS",
    "0.77s",
    0,
    "models/marts/finance/fct_payments.yml",
  ],
];

const sources: RunSourceRow[] = [
  ["stripe.payments", "Fivetran", "stale", "7h ago", "warn after 2h"],
  ["stripe.customers", "Fivetran", "fresh", "1h ago", "warn after 6h"],
  ["stripe.refunds", "Fivetran", "fresh", "1h ago", "warn after 6h"],
  ["shopify.orders", "Fivetran", "fresh", "12m ago", "warn after 1h"],
  ["shopify.products", "Fivetran", "fresh", "12m ago", "warn after 24h"],
  ["shopify.customers", "Fivetran", "fresh", "12m ago", "warn after 24h"],
  ["hubspot.contacts", "Airbyte", "fresh", "31m ago", "warn after 6h"],
  ["hubspot.deals", "Airbyte", "fresh", "31m ago", "warn after 6h"],
  ["ga4.events", "BigQuery transfer", "fresh", "2h ago", "warn after 12h"],
  ["zendesk.tickets", "Airbyte", "fresh", "44m ago", "warn after 6h"],
  ["postgres.users", "Debezium", "fresh", "3m ago", "warn after 1h"],
  ["postgres.subscriptions", "Debezium", "fresh", "3m ago", "warn after 1h"],
].map(([name, loader, state, lastLoaded, threshold]) => ({
  name: name as string,
  loader: loader as string,
  state: state as "fresh" | "stale",
  lastLoaded: lastLoaded as string,
  threshold: threshold as string,
}));

/**
 * Steps as the database stores them: the wire model no longer carries the command or the
 * per-step error/warning counts, but the seed writes those columns.
 */
export function seedSteps(id: string) {
  const s = stateFor(id);
  return buildSteps(s).map((st) => ({
    ...st,
    command: stepDefs.find((d) => d.index === st.index)?.command ?? null,
    errors: st.index === 5 && st.state === "fail" ? 2 : 0,
    warnings: st.index === 5 && !s.fixed && (st.state === "pass" || st.state === "fail") ? 4 : 0,
  }));
}

const testRows = (fixed: boolean): RunTestRow[] =>
  testSeeds.map(([name, model, kind, result, time, rows, file]) => ({
    name,
    model,
    kind: fixed ? ("pass" as const) : kind,
    result: fixed ? "PASS" : result,
    time,
    rows: fixed ? 0 : rows,
    file,
  }));

export function runDetail(id: string, environment: RunDetail["environment"]): RunDetail | null {
  const run = runs.find((r) => r.id === id);
  if (!run) return null;
  const s = stateFor(id);
  const steps = buildSteps(s);
  const runningStep = steps.find((st) => st.state === "run")?.index;
  const failedStep = steps.find((st) => st.state === "fail" || st.state === "cancel")?.index;
  const tests = testRows(s.fixed);
  const banner: RunDetail["banner"] =
    s.status === "running"
      ? {
          tone: "accent",
          title: `Re-run in progress · step ${runningStep ?? 1} of 6`,
          body: "Streaming logs below. Models already built are reused; only the failed step and everything after it are executed.",
        }
      : s.status === "failed"
        ? {
            tone: "err",
            title: `Failed at step ${failedStep ?? 5} of 6 · dbt test exited with code 1`,
            body: "Failure in test not_null_orders_customer_id (models/marts/orders.yml)",
          }
        : s.status === "cancelled"
          ? {
              tone: "neutral",
              title: `Cancelled by you at step ${failedStep ?? 4}`,
              body: "Nothing was rolled back. Models built before the cancel remain in the warehouse. Re-run from failure to finish.",
            }
          : s.fixed
            ? {
                tone: "ok",
                title: "Succeeded on retry",
                body: run.result,
              }
            : run.status === "warning"
              ? { tone: "warn", title: "Succeeded with warnings", body: run.result }
              : { tone: "ok", title: "Succeeded · all steps passed", body: run.result };
  return {
    run: { ...run, status: s.status },
    startedAt: "today 14:14:21",
    endedAt: s.status === "running" ? null : "14:21:02",
    wallDuration: s.status === "running" ? null : run.duration,
    environment,
    commit: { sha: commitOf(id), message: "fix: orders customer fk" },
    retries: s.retries,
    fixedOnRetry: s.fixed,
    banner,
    steps,
    config: {
      job: run.job,
      jobId:
        run.job === "daily_build"
          ? "job_daily"
          : run.job === "hourly_freshness"
            ? "job_hourly"
            : run.job === "staging_build"
              ? "job_staging"
              : "job_weekly",
      schedule: run.kind === "ci" ? "on pull_request → main" : "0 6 * * * · UTC",
      target: `${environment.slug} · 8 threads`,
      warehouse: `${environment.schema === "ANALYTICS" ? "ACME_PROD" : "ACME_DEV"} · XS`,
      dbt: "1.9.2 · snowflake",
      command: run.overridden
        ? run.trigger.replace("Manual · ", "dbt build ")
        : "dbt build --exclude tag:nightly",
    },
    counts: {
      models: models.length,
      tests: tests.length,
      testsFailed: tests.filter((t) => t.kind === "fail").length,
      sources: run.job === "daily_build" ? sources.length : 0,
      artifacts: 4,
    },
    slowest: models.length ? { name: "fct_orders", ms: 108_000 } : null,
    artifactNames: ["manifest.json", "run_results.json", "catalog.json", "sources.json"],
  };
}

export function runModels(id: string): RunModelsTab {
  if (!runs.some((r) => r.id === id)) return { rows: [], succeeded: 0, errors: 0, skipped: 0 };
  return {
    rows: models,
    succeeded: models.filter((m) => m.status === "success").length,
    errors: models.filter((m) => m.status === "error").length,
    skipped: models.filter((m) => m.status === "skipped").length,
  };
}

export function runTests(id: string): RunTestsTab {
  const rows = runs.some((r) => r.id === id) ? testRows(stateFor(id).fixed) : [];
  return {
    rows,
    counts: {
      failed: rows.filter((t) => t.kind === "fail").length,
      warned: rows.filter((t) => t.kind === "warn").length,
      passed: rows.filter((t) => t.kind === "pass").length,
      skipped: rows.filter((t) => t.kind === "skip").length,
    },
  };
}

export function runSources(id: string): RunSourcesTab {
  const run = runs.find((r) => r.id === id);
  return { rows: run?.job === "daily_build" ? sources : [] };
}

export function runArtifacts(id: string): RunArtifactsTab {
  const s = stateFor(id);
  return {
    rows: [
      {
        name: "manifest.json",
        description: "Project graph and node metadata",
        size: "4.2 MB",
        available: true,
      },
      {
        name: "run_results.json",
        description: "Per-node timing and status",
        size: "812 KB",
        available: true,
      },
      {
        name: "sources.json",
        description: "Source freshness results",
        size: "38 KB",
        available: true,
      },
      {
        name: "catalog.json",
        description: "Column-level catalog (docs)",
        size: s.fixed ? "2.9 MB" : null,
        available: s.fixed,
      },
      { name: "logs.txt", description: "Full run log, all steps", size: "1.1 MB", available: true },
    ],
  };
}

// --- Logs ------------------------------------------------------------------

const L = (n: number, t: string, level: LogLine["level"], msg: string, hl?: boolean): LogLine => ({
  n,
  t,
  level,
  msg,
  hl,
});

const passNames = [
  "not_null_customers_customer_id",
  "unique_customers_customer_id",
  "accepted_values_payments_method",
  "not_null_stg_orders_order_id",
  "unique_stg_orders_order_id",
  "relationships_payments_order_id__orders",
  "not_null_fct_orders_amount",
  "dbt_utils_expression_is_true_fct_orders",
  "not_null_dim_dates_date_day",
  "unique_dim_dates_date_day",
];

function genPass(from: number, to: number, startN: number, t: string): LogLine[] {
  const out: LogLine[] = [];
  let n = startN;
  for (let i = from; i <= to; i++) {
    const name = `${passNames[i % passNames.length]}${i > 9 ? `_${i}` : ""}`;
    out.push(L(n++, t, "INFO", `${i} of 322 START test ${name} ... [RUN]`));
    out.push(
      L(n++, t, "INFO", `${i} of 322 PASS ${name} ... [PASS in 0.${3 + (i % 6)}${i % 10}s]`),
    );
  }
  return out;
}

const step5Failed: LogEntry[] = [
  L(1, "14:19:47", "INFO", "Running with dbt=1.9.2"),
  L(2, "14:19:48", "INFO", "Registered adapter: snowflake=1.9.0"),
  L(3, "14:19:49", "INFO", "Found 142 models, 322 data tests, 12 sources, 3 seeds, 618 macros"),
  L(4, "14:19:49", "INFO", "Concurrency: 8 threads (target='prod')"),
  L(
    5,
    "14:19:50",
    "INFO",
    "1 of 322 START test accepted_values_orders_status ................. [RUN]",
  ),
  L(
    6,
    "14:19:51",
    "INFO",
    "1 of 322 PASS accepted_values_orders_status ....................... [PASS in 0.84s]",
  ),
  { collapsed: 112, lines: genPass(2, 57, 7, "14:20:12") },
  L(
    119,
    "14:20:41",
    "INFO",
    "118 of 322 START test not_null_orders_customer_id ................ [RUN]",
  ),
  L(
    120,
    "14:20:43",
    "ERROR",
    "118 of 322 FAIL 214 not_null_orders_customer_id ................. [FAIL 214 in 1.92s]",
    true,
  ),
  L(
    121,
    "14:20:43",
    "INFO",
    "119 of 322 START test unique_stg_payments_payment_id ............. [RUN]",
  ),
  L(
    122,
    "14:20:44",
    "ERROR",
    "119 of 322 FAIL 3 unique_stg_payments_payment_id ................ [FAIL 3 in 0.71s]",
    true,
  ),
  L(
    123,
    "14:20:44",
    "INFO",
    "120 of 322 START test relationships_orders_customer_id__customers  [RUN]",
  ),
  L(
    124,
    "14:20:46",
    "WARN",
    "120 of 322 WARN 9 relationships_orders_customer_id__customers .... [WARN 9 in 1.40s]",
  ),
  L(
    125,
    "14:20:46",
    "INFO",
    "121 of 322 START test accepted_values_payments_status ............ [RUN]",
  ),
  L(
    126,
    "14:20:47",
    "WARN",
    "121 of 322 WARN 2 accepted_values_payments_status ................ [WARN 2 in 0.66s]",
  ),
  { collapsed: 198, lines: genPass(122, 180, 127, "14:20:52") },
  L(
    325,
    "14:21:00",
    "WARN",
    "319 of 322 WARN 1 dbt_expectations_expect_row_count_orders_daily . [WARN 1 in 0.90s]",
  ),
  L(
    326,
    "14:21:00",
    "WARN",
    "320 of 322 WARN 4 not_null_customers_email ....................... [WARN 4 in 0.52s]",
  ),
  L(
    327,
    "14:21:01",
    "INFO",
    "Finished running 322 data tests in 0 hours 1 minutes and 14.6 seconds (74.6s).",
  ),
  L(328, "14:21:01", "INFO", "Completed with 2 errors and 4 warnings:"),
  L(
    329,
    "14:21:01",
    "ERROR",
    "Failure in test not_null_orders_customer_id (models/marts/orders.yml)",
    true,
  ),
  L(330, "14:21:01", "ERROR", "  Got 214 results, configured to fail if != 0", true),
  L(
    331,
    "14:21:01",
    "ERROR",
    "  compiled code at target/compiled/acme_analytics/models/marts/orders.yml/not_null_orders_customer_id.sql",
  ),
  L(
    332,
    "14:21:01",
    "ERROR",
    "Failure in test unique_stg_payments_payment_id (models/staging/stripe/stg_stripe.yml)",
    true,
  ),
  L(333, "14:21:01", "ERROR", "  Got 3 results, configured to fail if != 0", true),
  L(334, "14:21:02", "INFO", "Done. PASS=316 WARN=4 ERROR=2 SKIP=0 TOTAL=322"),
  L(335, "14:21:02", "ERROR", 'Step "dbt test" exited with code 1'),
];

const baseLogs: Record<number, LogEntry[]> = {
  1: [
    L(1, "14:14:21", "INFO", "Cloning github.com/acme/analytics (branch main)"),
    L(2, "14:14:24", "INFO", "Checked out a3f9c1e — fix: orders customer fk"),
    L(3, "14:14:25", "INFO", "Step finished in 4s"),
  ],
  2: [
    L(1, "14:14:25", "INFO", "Running with dbt=1.9.2"),
    L(2, "14:14:27", "INFO", "Installing dbt-labs/dbt_utils 1.3.0"),
    L(3, "14:14:31", "INFO", "Installing calogica/dbt_expectations 0.10.4"),
    L(4, "14:14:35", "INFO", "Installing dbt-labs/codegen 0.12.1"),
    L(5, "14:14:37", "INFO", "Step finished in 12s"),
  ],
  3: [
    L(1, "14:14:37", "INFO", "Running with dbt=1.9.2"),
    L(
      2,
      "14:14:39",
      "INFO",
      "1 of 3 OK loaded seed file analytics.country_codes ........ [INSERT 249 in 1.8s]",
    ),
    L(
      3,
      "14:14:41",
      "INFO",
      "2 of 3 OK loaded seed file analytics.fx_rates ............. [INSERT 1,204 in 1.6s]",
    ),
    L(
      4,
      "14:14:43",
      "INFO",
      "3 of 3 OK loaded seed file analytics.plan_tiers ........... [INSERT 6 in 1.3s]",
    ),
    L(5, "14:14:45", "INFO", "Done. PASS=3 WARN=0 ERROR=0 SKIP=0 TOTAL=3"),
  ],
  4: [
    L(1, "14:14:45", "INFO", "Running with dbt=1.9.2"),
    L(2, "14:14:46", "INFO", "Found 142 models, 322 data tests, 12 sources, 3 seeds, 618 macros"),
    L(3, "14:14:46", "INFO", "Concurrency: 8 threads (target='prod')"),
    L(
      4,
      "14:14:47",
      "INFO",
      "1 of 142 OK created sql view model staging.stg_customers .... [SUCCESS 1 in 1.12s]",
    ),
    {
      collapsed: 268,
      lines: Array.from({ length: 268 }, (_, i) =>
        L(
          5 + i,
          "14:16:03",
          "INFO",
          `${2 + Math.floor(i / 2)} of 142 ${i % 2 ? "OK created" : "START"} sql table model marts.model_${2 + Math.floor(i / 2)} ${i % 2 ? "[SUCCESS 1 in 2.1s]" : "[RUN]"}`,
        ),
      ),
    },
    L(
      273,
      "14:19:41",
      "INFO",
      "138 of 142 OK created sql incremental model marts.fct_orders  [INSERT 0 1 48,211 in 108.2s]",
    ),
    L(
      274,
      "14:19:47",
      "INFO",
      "Finished running 142 models in 0 hours 5 minutes and 1.7 seconds (301.7s).",
    ),
    L(275, "14:19:47", "INFO", "Done. PASS=142 WARN=0 ERROR=0 SKIP=0 TOTAL=142"),
  ],
  5: step5Failed,
  6: [L(1, "—", "INFO", "Step skipped: a previous step failed.")],
};

export function stepLogs(id: string, step: number, since = 0): StepLogs {
  const s = stateFor(id);
  const state = s.stepStates[step];
  let entries: LogEntry[];
  if (
    state === "run" ||
    (s.fixed && (step === 5 || step === 6)) ||
    (s.extraLines[step]?.length ?? 0) > 0
  ) {
    entries = s.extraLines[step] ?? [];
  } else if (state === "pending") {
    entries = [];
  } else {
    entries = baseLogs[step] ?? [];
  }
  const after = since
    ? entries.filter((e) => ("collapsed" in e ? (e.lines[0]?.n ?? 0) : e.n) > since)
    : entries;
  const lastEntry = after[after.length - 1];
  const lastLine = lastEntry
    ? "collapsed" in lastEntry
      ? (lastEntry.lines[lastEntry.lines.length - 1]?.n ?? since)
      : lastEntry.n
    : since;
  return {
    runId: id,
    step,
    from: since,
    nextSince: lastLine,
    entries: after,
    streaming: state === "run",
  };
}

const rerunScript: Record<number, string[]> = {
  5: [
    "Running with dbt=1.9.2",
    "Found 142 models, 322 data tests, 12 sources, 3 seeds, 618 macros",
    "Concurrency: 8 threads (target='prod')",
    "1 of 322 START test accepted_values_orders_status ................. [RUN]",
    "1 of 322 PASS accepted_values_orders_status ....................... [PASS in 0.81s]",
    "118 of 322 START test not_null_orders_customer_id ................ [RUN]",
    "118 of 322 PASS not_null_orders_customer_id ...................... [PASS in 1.77s]",
    "119 of 322 START test unique_stg_payments_payment_id ............. [RUN]",
    "119 of 322 PASS unique_stg_payments_payment_id ................... [PASS in 0.69s]",
    "Finished running 322 data tests in 0 hours 1 minutes and 3.1 seconds (63.1s).",
    "Done. PASS=322 WARN=0 ERROR=0 SKIP=0 TOTAL=322",
  ],
  6: ["Running with dbt=1.9.2", "Building catalog", "Catalog written to target/catalog.json"],
  4: [
    "Running with dbt=1.9.2",
    "Found 142 models, 322 data tests, 12 sources, 3 seeds, 618 macros",
    "1 of 142 OK created sql view model staging.stg_customers .... [SUCCESS 1 in 1.02s]",
    "138 of 142 OK created sql incremental model marts.fct_orders  [INSERT 0 1 1,204 in 22.4s]",
    "Done. PASS=142 WARN=0 ERROR=0 SKIP=0 TOTAL=142",
  ],
};

function clock() {
  return new Date().toTimeString().slice(0, 8);
}

/** Streams the re-run: one line every 400ms per step, then marks pass and moves on. */
function startRerun(id: string, fromStep: number) {
  const s = stateFor(id);
  if (s.timer) clearInterval(s.timer);
  s.status = "running";
  s.retries += 1;
  s.fixed = false;
  const run = runs.find((r) => r.id === id);
  if (run) {
    run.trigger = "Manual retry · UT";
    run.triggeredBy = UT;
  }
  for (let i = fromStep; i <= 6; i++) {
    s.stepStates[i] = i === fromStep ? "run" : "pending";
    s.extraLines[i] = [];
  }
  for (let i = 1; i < fromStep; i++) if (s.stepStates[i] !== "pass") s.stepStates[i] = "pass";
  let step = fromStep;
  let cursor = 0;
  s.progress = 0;
  s.timer = setInterval(() => {
    const script = rerunScript[step] ?? ["Running with dbt=1.9.2", "Step finished"];
    const lines = s.extraLines[step] ?? [];
    s.extraLines[step] = lines;
    if (cursor < script.length) {
      lines.push(L(lines.length + 1, clock(), "INFO", script[cursor] ?? ""));
      cursor += 1;
      s.progress = Math.round((cursor / script.length) * 100);
      return;
    }
    s.stepStates[step] = "pass";
    step += 1;
    cursor = 0;
    s.progress = 0;
    if (step > 6) {
      if (s.timer) clearInterval(s.timer);
      s.timer = null;
      s.status = "succeeded";
      s.fixed = true;
      return;
    }
    s.stepStates[step] = "run";
  }, 400);
}

/** The demo world re-runs in place, so a re-run's "new run" is this same fixture run. */
export function runAction(
  id: string,
  action: RunAction["action"],
): { ok: true; runId: string | null } {
  const s = stateFor(id);
  const run = runs.find((r) => r.id === id);
  switch (action) {
    case "rerun_all":
      startRerun(id, 1);
      break;
    case "rerun_from_failure": {
      const from =
        [1, 2, 3, 4, 5, 6].find(
          (i) => s.stepStates[i] === "fail" || s.stepStates[i] === "cancel",
        ) ?? 1;
      startRerun(id, from);
      break;
    }
    case "rerun_failed_tests":
      startRerun(id, 5);
      break;
    case "cancel": {
      if (s.timer) clearInterval(s.timer);
      s.timer = null;
      s.status = "cancelled";
      for (let i = 1; i <= 6; i++) {
        if (s.stepStates[i] === "run") s.stepStates[i] = "cancel";
        else if (s.stepStates[i] === "pending") s.stepStates[i] = "skip";
      }
      if (run && run.status === "running") {
        run.status = "cancelled";
        run.progress = null;
        run.result = "cancelled during dbt run";
      }
      break;
    }
  }
  if (run) {
    run.status = s.status;
    if (s.status === "succeeded" && s.fixed) run.result = "142 models · 322 tests";
  }
  return { ok: true, runId: action === "cancel" ? null : id };
}

/** The runs still in flight in an environment — the only thing the screens poll. */
export function activeRuns(env: string): ActiveRuns {
  const jobIds: Record<string, string> = {
    daily_build: "job_daily",
    hourly_freshness: "job_hourly",
    weekly_full_refresh: "job_weekly",
    staging_build: "job_staging",
  };
  const rows = runsForEnv(env).filter((r) => r.status === "running" || r.status === "queued");
  return {
    running: rows.length,
    runs: rows.map((r) => ({
      id: r.id,
      number: r.number,
      status: r.status,
      jobId: jobIds[r.job] ?? r.job,
      progress: r.progress,
    })),
  };
}

/** Status of one run: what the detail page polls while the run moves. */
export function runStatus(id: string): RunStatusUpdate | null {
  const run = runs.find((r) => r.id === id);
  if (!run) return null;
  const s = stateFor(id);
  return {
    status: s.status,
    progress: run.progress,
    steps: buildSteps(s).map((st) => ({
      index: st.index,
      state: st.state,
      progress: st.progress,
      sub: st.sub,
    })),
  };
}

/** Keep the list row in sync with the detail state machine. */
export function syncRunRow(id: string) {
  const s = states.get(id);
  const run = runs.find((r) => r.id === id);
  if (!s || !run) return;
  run.status = s.status;
  if (s.status === "running") {
    const step = [1, 2, 3, 4, 5, 6].find((i) => s.stepStates[i] === "run") ?? 1;
    run.progress = { pct: s.progress, label: `step ${step} of 6` };
    run.result = `step ${step} of 6`;
  } else {
    run.progress = null;
    if (s.fixed) run.result = "142 models · 322 tests";
  }
}
