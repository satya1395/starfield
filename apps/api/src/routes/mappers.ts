import {
  asDbtLine,
  type ConnectionSummary,
  type DbtLine,
  dbtVersionOf,
  type EnvironmentSummary,
  type JobDetail,
  type JobRecentRun,
  type JobStats,
  type JobSummary,
  type ProjectHealth,
  type ProjectSummary,
  type RunListItem,
  type WorkspaceMember,
} from "@starfield/contracts";
import { scheduleLabel } from "@starfield/fixtures";
import type { schema } from "../db";
import { initialsOf } from "../lib/context";
import { ago, duration } from "../lib/time";
import { nextRunLabel } from "../scheduler/cron";

type Run = typeof schema.runs.$inferSelect;
type Job = typeof schema.jobs.$inferSelect;
type Project = typeof schema.projects.$inferSelect;
type Env = typeof schema.environments.$inferSelect;
type Conn = typeof schema.connections.$inferSelect;
/** Job rows only need the connection's name and type; the rest is never sent to a screen. */
type ConnMark = Pick<Conn, "name" | "type">;

export const publicRunId = (n: number) => `run_${n}`;
export const runNumberFromId = (id: string) => Number(id.replace(/^run_/, ""));

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const longDate = (d: Date) => `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;

export function healthOf(p: Project, last: Run | null): ProjectHealth {
  if (p.archived) return "archived";
  if (p.paused) return "paused";
  if (!last) return "healthy";
  if (last.status === "running" || last.status === "queued") return "running";
  if (last.status === "failed") return "failing";
  if (last.status === "warning") return "warning";
  return "healthy";
}

export function toProjectSummary(p: Project, last: Run | null, openIssues: number): ProjectSummary {
  return {
    id: p.slug,
    slug: p.slug,
    name: p.name,
    health: healthOf(p, last),
    lastRun: last
      ? { status: last.status, when: ago(last.startedAt ?? last.createdAt), job: last.jobName }
      : null,
    openIssues,
    ownerTeam: p.ownerTeam,
    sample: p.sample,
  };
}

export function toEnvironmentSummary(
  e: Env,
  conn: Conn | undefined,
  lastRunAt: Date | null,
): EnvironmentSummary {
  return {
    id: e.slug,
    slug: e.slug,
    name: e.name,
    kind: e.kind,
    connection: conn?.name ?? "",
    schema: e.schema,
    lastRunAt: lastRunAt ? ago(lastRunAt) : null,
    threads: e.threads,
  };
}

export function toRunListItem(
  r: Run,
  environmentSlug: string | undefined,
  actorName: string | null,
  failedStep: string | null = null,
): RunListItem {
  const running = r.status === "running" || r.status === "queued";
  return {
    id: publicRunId(r.number),
    number: r.number,
    job: r.jobName,
    trigger: r.trigger,
    status: r.status,
    result: r.result,
    duration: running
      ? duration(r.startedAt ? Date.now() - r.startedAt.getTime() : 0)
      : duration(r.durationMs),
    when: ago(r.startedAt ?? r.createdAt),
    overridden: r.overridden,
    kind: r.kind,
    failedStep,
    commit: r.gitSha ? r.gitSha.slice(0, 7) : null,
    triggeredBy: {
      name: r.triggeredByLabel,
      initials: actorName
        ? initialsOf(actorName)
        : r.triggeredByLabel === "Scheduler"
          ? null
          : initialsOf(r.triggeredByLabel),
    },
    progress:
      running && r.progressPct !== null
        ? { pct: r.progressPct, label: r.progressLabel ?? r.result }
        : null,
    environmentSlug: environmentSlug ?? "prod",
  };
}

/** Last finished run of a job, from a `DISTINCT ON (job_id)` select. */
export type JobLastRun = Pick<
  Run,
  "number" | "status" | "result" | "durationMs" | "startedAt" | "createdAt" | "overridden"
>;

export function toJobSummary(
  j: Job,
  env: Env | undefined,
  conn: ConnMark | undefined,
  last: JobLastRun | null,
  running: boolean,
  /** The project's pin, which a job without an override follows. */
  projectLine: DbtLine,
  history = "",
): JobSummary {
  const override = j.dbtVersion ? asDbtLine(j.dbtVersion) : null;
  return {
    history,
    id: j.slug,
    name: j.name,
    description: j.description || "No description",
    environmentName: env?.kind === "ci" ? "CI · per pull request" : (env?.name ?? "Production"),
    connectionType: conn?.type ?? "Postgres",
    kind: j.trigger === "pr" ? "ci" : j.trigger === "merge" ? "merge" : "schedule",
    trigger: j.trigger,
    cron: j.cron,
    scheduleLabel: scheduleLabel(j.trigger, j.cron),
    enabled: j.enabled,
    next: !j.enabled
      ? "Paused"
      : running
        ? "Running now"
        : j.trigger === "pr"
          ? "On next PR"
          : j.trigger === "merge"
            ? "On next merge"
            : j.nextRunAt
              ? nextRunLabel(j.nextRunAt)
              : j.nextRunLabel,
    lastRun: last
      ? {
          id: publicRunId(last.number),
          number: last.number,
          status: last.status,
          result: last.result,
          when: ago(last.startedAt ?? last.createdAt),
          duration: duration(last.durationMs) ?? "—",
          overridden: last.overridden,
        }
      : null,
    running,
    dbtVersion: override,
    resolvedDbtVersion: dbtVersionOf(override ?? projectLine),
  };
}

export function toJobDetail(
  j: Job,
  env: Env | undefined,
  conn: ConnMark | undefined,
  last: JobLastRun | null,
  running: boolean,
  channelNames: Map<string, string>,
  projectLine: DbtLine,
  extra: { history: string; stats: JobStats; recent: JobRecentRun[] } = {
    history: "",
    stats: { runs30d: 0, failed30d: 0, successRate30d: null, avgDuration: null },
    recent: [],
  },
): JobDetail {
  const names = j.notifyChannelIds.map((id) => channelNames.get(id) ?? id);
  return {
    ...toJobSummary(j, env, conn, last, running, projectLine, extra.history),
    stats: extra.stats,
    recent: extra.recent,
    environmentSlug: env?.slug ?? "prod",
    connectionName: conn?.name ?? "",
    schema: env?.schema ?? "",
    commands: j.commands,
    threads: j.threads,
    timeout: j.timeout,
    target: env?.kind === "ci" ? "ci · schema pr_{number}" : (env?.slug ?? "prod"),
    notifyChannelIds: j.notifyChannelIds,
    notifyLabel: names.length === 0 ? "None" : `${names.join(", ")} on failure`,
    generateDocs: j.generateDocs,
    defer: j.defer,
  };
}

export function toConnectionSummary(
  c: Conn,
  usedBy: string,
  lastTest: ConnectionSummary["lastTest"] = null,
): ConnectionSummary {
  const days = c.keyExpiresAt
    ? Math.ceil((c.keyExpiresAt.getTime() - Date.now()) / 86_400_000)
    : null;
  return {
    lastTest,
    id: c.slug,
    name: c.name,
    type: c.type,
    account: c.account,
    role: c.role,
    auth: c.authMethod as ConnectionSummary["auth"],
    keyExpiry: c.keyExpiresAt
      ? `${longDate(c.keyExpiresAt)}${days !== null && days <= 30 ? ` · in ${days} days` : ""}`
      : null,
    keyWarning: days !== null && days <= 30,
    usedBy,
    ownerTeam: c.ownerTeam,
    health:
      c.lastTestStatus === "testing"
        ? "testing"
        : c.lastTestStatus === "fail"
          ? "degraded"
          : c.lastTestStatus === "ok" || c.secretArn === "local://duckdb"
            ? "connected"
            : "untested",
  };
}

export function toWorkspaceMember(
  m: typeof schema.memberships.$inferSelect,
  u: typeof schema.users.$inferSelect,
  grants: WorkspaceMember["grants"],
  you: boolean,
): WorkspaceMember {
  const seat: WorkspaceMember["seat"] =
    m.role === "service"
      ? "service"
      : m.role === "owner" || m.role === "admin" || grants.some((g) => g.role !== "viewer")
        ? "developer"
        : "viewer";
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    initials: initialsOf(u.name),
    role: m.role,
    identity: m.identity,
    mfa: m.mfa,
    groups: m.groups,
    grants,
    seat,
    lastActive: m.lastActiveAt ? ago(m.lastActiveAt) : "never",
    deprovisioned: m.deprovisionedAt !== null,
    you,
  };
}
