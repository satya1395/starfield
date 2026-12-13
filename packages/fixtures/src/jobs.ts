import {
  type Channel,
  DBT_DEFAULT_LINE,
  type DbtLine,
  dbtVersionOf,
  type JobDetail,
  type JobInput,
  type JobSummary,
  type JobsPage,
  type RunStatus,
} from "@starfield/contracts";
import { runs, startRun } from "./runs";

// --- Channels (workspace-level) --------------------------------------------

const seededChannels: Channel[] = [
  { id: "ch_slack_data", name: "#data-alerts", kind: "slack", target: "Slack · Acme workspace" },
  {
    id: "ch_slack_finance",
    name: "#finance-data",
    kind: "slack",
    target: "Slack · Acme workspace",
  },
  {
    id: "ch_pd",
    name: "Data platform on-call",
    kind: "pagerduty",
    target: "PagerDuty · P1 service",
  },
  { id: "ch_email", name: "data-eng@acme.com", kind: "email", target: "Email · Google Group" },
  { id: "ch_gh", name: "GitHub PR checks", kind: "github", target: "GitHub App · acme org" },
];
const teams = [
  "marketing",
  "product",
  "growth",
  "risk",
  "ops",
  "people",
  "supply",
  "cs",
  "sales",
  "platform",
  "science",
  "emea",
  "apac",
];
export const channels: Channel[] = [...seededChannels];
teams.forEach((t, i) => {
  channels.push({
    id: `ch_slack_${t}`,
    name: `#${t}-data-alerts`,
    kind: "slack",
    target: "Slack · Acme workspace",
  });
  if (i % 3 === 0)
    channels.push({
      id: `ch_email_${t}`,
      name: `${t}-analytics@acme.com`,
      kind: "email",
      target: "Email · Google Group",
    });
  if (i % 6 === 0)
    channels.push({
      id: `ch_pd_${t}`,
      name: `${t[0]?.toUpperCase()}${t.slice(1)} on-call`,
      kind: "pagerduty",
      target: "PagerDuty · P2 service",
    });
});
channels.splice(24);

// --- Jobs -------------------------------------------------------------------

type SeedRun = {
  id: string;
  number: number;
  status: RunStatus;
  result: string;
  duration: string;
  when: string;
  overridden: boolean;
};

type JobState = Omit<
  JobDetail,
  | "lastRun"
  | "running"
  | "scheduleLabel"
  | "next"
  | "environmentName"
  | "connectionName"
  | "connectionType"
  | "schema"
  | "notifyLabel"
  | "kind"
  | "dbtVersion"
  | "resolvedDbtVersion"
  | "stats"
  | "history"
> & {
  next: string;
  recent: SeedRun[];
  /** A line override, as an upgrade probe carries; the seeds follow the project. */
  dbtVersion?: DbtLine | null;
};

const recent = (rows: [number, RunStatus, string, string, boolean?][]): SeedRun[] =>
  rows.map(([number, status, duration, when, overridden]) => ({
    id: `run_${number}`,
    number,
    status,
    result: status === "failed" ? "1 step failed" : "completed",
    duration,
    when,
    overridden: overridden ?? false,
  }));

export const jobs: JobState[] = [
  {
    id: "job_daily",
    name: "daily_build",
    description: "Full build of marts with tests",
    environmentSlug: "prod",
    trigger: "daily",
    cron: "0 6 * * *",
    enabled: true,
    next: "Tomorrow 06:00",
    commands: ["dbt build --exclude tag:nightly"],
    threads: 8,
    timeout: "45 min",
    target: "prod",
    notifyChannelIds: ["ch_slack_data"],
    generateDocs: true,
    defer: false,
    recent: recent([
      [4812, "failed", "6m 41s", "18 min ago"],
      [4808, "succeeded", "6m 02s", "Yesterday 14:22"],
      [4807, "succeeded", "5m 58s", "Yesterday 06:00"],
      [4802, "succeeded", "6m 10s", "Sat 06:00"],
      [4798, "succeeded", "5m 49s", "Fri 06:00"],
    ]),
  },
  {
    id: "job_hourly",
    name: "hourly_freshness",
    description: "Source freshness checks",
    environmentSlug: "prod",
    trigger: "hourly",
    cron: "0 * * * *",
    enabled: true,
    next: "in 22 min",
    commands: ["dbt source freshness"],
    threads: 4,
    timeout: "10 min",
    target: "prod",
    notifyChannelIds: ["ch_email"],
    generateDocs: false,
    defer: false,
    recent: recent([
      [4811, "warning", "0m 52s", "38 min ago"],
      [4809, "succeeded", "0m 48s", "1h ago"],
      [4805, "succeeded", "0m 51s", "Yesterday 05:00"],
      [4801, "succeeded", "0m 49s", "Yesterday 04:00"],
      [4799, "succeeded", "0m 47s", "Yesterday 03:00"],
    ]),
  },
  {
    id: "job_weekly",
    name: "weekly_full_refresh",
    description: "Rebuild incremental models from scratch",
    environmentSlug: "prod",
    trigger: "weekly",
    cron: "0 2 * * 0",
    enabled: true,
    next: "Sun 02:00",
    commands: [
      "dbt run --full-refresh --select config.materialized:incremental",
      "dbt test --select config.materialized:incremental",
    ],
    threads: 8,
    timeout: "90 min",
    target: "prod",
    notifyChannelIds: ["ch_slack_data"],
    generateDocs: false,
    defer: false,
    recent: recent([
      [4804, "succeeded", "21m 17s", "Sun 02:00"],
      [4771, "succeeded", "20m 02s", "Aug 24"],
      [4740, "succeeded", "19m 48s", "Aug 17"],
      [4712, "succeeded", "21m 30s", "Aug 10"],
      [4683, "succeeded", "20m 11s", "Aug 3"],
    ]),
  },
  {
    id: "job_ci",
    name: "ci · pull requests",
    description: "Slim CI on PRs to main, deferred to prod",
    environmentSlug: "ci",
    trigger: "pr",
    cron: null,
    enabled: true,
    next: "On next PR",
    commands: ["dbt build --select state:modified+ --defer --state prod-artifacts"],
    threads: 4,
    timeout: "20 min",
    target: "ci · schema pr_{number}",
    notifyChannelIds: ["ch_gh"],
    generateDocs: false,
    defer: true,
    recent: recent([
      [4810, "succeeded", "2m 13s", "1h ago"],
      [4806, "failed", "1m 40s", "Yesterday 11:05"],
      [4803, "succeeded", "2m 51s", "Yesterday 09:14"],
      [4796, "succeeded", "2m 07s", "Fri 16:40"],
      [4792, "succeeded", "2m 22s", "Fri 11:02"],
    ]),
  },
  {
    id: "job_staging",
    name: "staging_build",
    description: "Build marts against staging before release",
    environmentSlug: "staging",
    trigger: "daily",
    cron: "0 5 * * *",
    enabled: true,
    next: "Tomorrow 05:00",
    commands: ["dbt build"],
    threads: 4,
    timeout: "45 min",
    target: "staging",
    notifyChannelIds: [],
    generateDocs: false,
    defer: false,
    recent: recent([
      [4801, "succeeded", "5m 40s", "Yesterday 05:00"],
      [4794, "succeeded", "5m 31s", "Fri 05:00"],
      [4788, "succeeded", "5m 44s", "Thu 05:00"],
      [4780, "warning", "5m 50s", "Wed 05:00"],
      [4772, "succeeded", "5m 29s", "Tue 05:00"],
    ]),
  },
  {
    id: "job_snapshots",
    name: "nightly_snapshots",
    description: "SCD2 snapshots of dimension sources",
    environmentSlug: "prod",
    trigger: "cron",
    cron: "30 1 * * *",
    enabled: false,
    next: "Paused",
    commands: ["dbt snapshot"],
    threads: 4,
    timeout: "20 min",
    target: "prod",
    notifyChannelIds: [],
    generateDocs: false,
    defer: false,
    recent: recent([
      [4690, "succeeded", "3m 05s", "6 days ago"],
      [4664, "succeeded", "3m 12s", "7 days ago"],
      [4638, "succeeded", "2m 58s", "8 days ago"],
      [4611, "succeeded", "3m 20s", "9 days ago"],
      [4585, "succeeded", "3m 01s", "10 days ago"],
    ]),
  },
  {
    id: "job_upgrade_probe",
    name: "upgrade_probe",
    description: "Nightly build on the next dbt line, compared against production",
    environmentSlug: "upgrade",
    trigger: "cron",
    cron: "0 2 * * *",
    enabled: true,
    next: "Tomorrow 02:00",
    commands: ["dbt build"],
    threads: 8,
    timeout: "45 min",
    target: "upgrade",
    notifyChannelIds: [],
    generateDocs: false,
    defer: false,
    dbtVersion: "1.12",
    recent: recent([
      [4918, "succeeded", "36s", "Today 02:00"],
      [4909, "succeeded", "39s", "Yesterday 02:00"],
      [4896, "succeeded", "37s", "2 days ago 02:00"],
    ]),
  },
];

const envNames: Record<string, string> = {
  prod: "Production",
  staging: "Staging",
  ci: "CI (ephemeral schema)",
  upgrade: "Upgrade",
};

export function scheduleLabel(trigger: JobSummary["trigger"], cron: string | null): string {
  switch (trigger) {
    case "hourly":
      return "Every hour";
    case "daily":
      return cron === "0 5 * * *" ? "Daily at 05:00" : "Daily at 06:00";
    case "weekly":
      return "Sundays at 02:00";
    case "pr":
      return "On pull request to main";
    case "merge":
      return "On merge to main";
    default:
      return cron === "30 1 * * *" ? "Daily at 01:30" : "Custom schedule";
  }
}

function notifyLabel(ids: string[]): string {
  if (ids.length === 0) return "None";
  const names = ids.map((id) => channels.find((c) => c.id === id)?.name ?? id);
  if (ids.length === 1 && ids[0] === "ch_email") return "Email digest daily";
  if (ids.length === 1 && ids[0] === "ch_gh") return "GitHub check on the PR";
  return `${names.join(", ")} on failure`;
}

function toSummary(j: JobState): JobDetail {
  const live = runs.filter((r) => r.job === j.name);
  const running = live.some((r) => r.status === "running");
  const last = live.find((r) => r.status !== "running") ?? null;
  const lastRun = last
    ? {
        id: last.id,
        number: last.number,
        status: last.status,
        result: last.result,
        when: last.when,
        duration: last.duration ?? "—",
        overridden: last.overridden,
      }
    : (j.recent[0] ?? null);
  // A 30-cell sparkline seeded from the recent list: the seeds carry five runs, the rest pass.
  const tail = j.recent.map((r) =>
    r.status === "failed" ? "f" : r.status === "warning" ? "w" : "g",
  );
  const history = j.recent.length
    ? `${"g".repeat(30 - tail.length)}${[...tail].reverse().join("")}`
    : "";
  const failed = j.recent.filter((r) => r.status === "failed").length;
  const runs30d = j.recent.length ? j.recent.length * 6 : 0;
  return {
    ...j,
    history,
    stats: {
      runs30d,
      failed30d: failed,
      successRate30d: runs30d ? Math.round(((runs30d - failed) / runs30d) * 1000) / 10 : null,
      avgDuration: j.recent[1]?.duration ?? j.recent[0]?.duration ?? null,
    },
    recent: j.recent.slice(0, 5),
    kind: j.trigger === "pr" ? "ci" : j.trigger === "merge" ? "merge" : "schedule",
    environmentName: envNames[j.environmentSlug] ?? j.environmentSlug,
    connectionName: j.environmentSlug === "prod" ? "snowflake-prod" : "snowflake-dev",
    connectionType: "Snowflake",
    schema:
      j.environmentSlug === "ci"
        ? "PR_{number}"
        : j.environmentSlug === "prod"
          ? "ANALYTICS"
          : "ANALYTICS_STAGING",
    scheduleLabel: scheduleLabel(j.trigger, j.cron),
    next: !j.enabled ? "Paused" : running ? "Running now" : j.next,
    lastRun,
    dbtVersion: j.dbtVersion ?? null,
    resolvedDbtVersion: dbtVersionOf(j.dbtVersion ?? DBT_DEFAULT_LINE),
    running,
    notifyLabel: notifyLabel(j.notifyChannelIds),
  };
}

export function listJobs(env: string): JobsPage {
  const scoped = jobs
    .filter((j) => j.environmentSlug === env || (env === "prod" && j.environmentSlug === "ci"))
    .map(toSummary);
  const runs30d = scoped.reduce((n, j) => n + j.stats.runs30d, 0);
  const failed30d = scoped.reduce((n, j) => n + j.stats.failed30d, 0);
  return {
    jobs: scoped,
    schedulerPaused: false,
    stats: {
      nextRun: scoped.some((j) => j.name === "hourly_freshness")
        ? { job: "hourly_freshness", at: "in 22 min" }
        : null,
      runs30d,
      failed30d,
      successRate30d: runs30d ? Math.round(((runs30d - failed30d) / runs30d) * 1000) / 10 : null,
      scheduledPerWeek: env === "prod" ? "4h 12m" : null,
    },
  };
}

export const getJob = (id: string) => {
  const j = jobs.find((x) => x.id === id);
  return j ? toSummary(j) : null;
};

let seq = 1;
export function createJob(input: JobInput): JobDetail {
  const j: JobState = {
    id: `job_${input.name.replace(/[^a-z0-9]+/gi, "_")}_${seq++}`,
    name: input.name,
    description: input.description || "No description",
    environmentSlug: input.environmentSlug,
    trigger: input.trigger,
    cron: input.trigger === "pr" || input.trigger === "merge" ? null : input.cron,
    dbtVersion: input.dbtVersion ?? null,
    enabled: true,
    next:
      input.trigger === "pr"
        ? "On next PR"
        : input.trigger === "merge"
          ? "On next merge"
          : "Tomorrow 06:00",
    commands: input.commands,
    threads: input.threads,
    timeout: input.timeout,
    target: input.environmentSlug === "ci" ? "ci · schema pr_{number}" : input.environmentSlug,
    notifyChannelIds: input.notifyChannelIds,
    generateDocs: input.generateDocs,
    defer: input.defer,
    recent: [],
  };
  jobs.unshift(j);
  return toSummary(j);
}

export function updateJob(id: string, input: JobInput): JobDetail | null {
  const j = jobs.find((x) => x.id === id);
  if (!j) return null;
  Object.assign(j, {
    name: input.name,
    description: input.description || "No description",
    environmentSlug: input.environmentSlug,
    trigger: input.trigger,
    cron: input.trigger === "pr" || input.trigger === "merge" ? null : input.cron,
    dbtVersion: input.dbtVersion ?? null,
    commands: input.commands,
    threads: input.threads,
    timeout: input.timeout,
    notifyChannelIds: input.notifyChannelIds,
    generateDocs: input.generateDocs,
    defer: input.defer,
  });
  return toSummary(j);
}

export function jobAction(
  id: string,
  action: "pause" | "resume" | "run" | "delete",
  commands?: string[],
  saveCommands?: boolean,
) {
  const j = jobs.find((x) => x.id === id);
  if (!j) return null;
  if (action === "pause") j.enabled = false;
  if (action === "resume") j.enabled = true;
  if (action === "delete") jobs.splice(jobs.indexOf(j), 1);
  if (action === "run") {
    if (saveCommands && commands) j.commands = commands;
    const differs = commands && commands.join("\n") !== j.commands.join("\n");
    const run = startRun(
      j.environmentSlug === "ci" ? "prod" : j.environmentSlug,
      j.name,
      differs ? commands : undefined,
    );
    return { ok: true, run };
  }
  return { ok: true, run: null };
}
