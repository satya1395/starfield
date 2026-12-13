import { TRIAL_LIMITS, WorkspaceOverrides, type WorkspacePlan } from "@starfield/contracts";
import { eq, sql } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { getDb, schema } from "../db";
import { dayLabel } from "./time";

type WorkspaceRow = typeof schema.workspaces.$inferSelect;

const DAY_MS = 86_400_000;

/** Secret reference of the sample's connection: nothing to resolve, the runner picks the file. */
export const SAMPLE_SECRET = "sample://duckdb";
export const SAMPLE_PROJECT_SLUG = "sample-analytics";
export const SAMPLE_CONNECTION_SLUG = "sample-database";

/** A plan limit was reached. 402, with a message that names the limit and what to do. */
export const planLimit = (message: string) => new HTTPException(402, { message });

/**
 * Support's per-workspace knobs, parsed from `workspaces.overrides`. Everything below
 * reads this **before** `TRIAL_LIMITS`, so raising one workspace's limit is a row, not a deploy.
 * A row that does not parse (hand-edited SQL, a key from a newer API) is treated as no
 * overrides at all: a malformed knob must never be the thing that opens a limit.
 */
export function overridesOf(ws: WorkspaceRow): WorkspaceOverrides {
  const parsed = WorkspaceOverrides.safeParse(ws.overrides ?? {});
  return parsed.success ? parsed.data : {};
}

/**
 * The plan actually in force. `workspaces.plan` says `trial` or `team`; support may override it
 * with `trial`, `paid` or `internal`, and only `trial` is limited — `paid` and `internal` both
 * mean "no platform limits", exactly like `team`.
 */
export function planKindOf(ws: WorkspaceRow): "trial" | "paid" | "internal" {
  return overridesOf(ws).plan ?? (ws.plan === "trial" ? "trial" : "paid");
}

/** Whether the plan's allowances apply at all. */
const limited = (ws: WorkspaceRow) => planKindOf(ws) === "trial";

/** The allowances in force: the override if there is one, otherwise the `TRIAL_LIMITS` default. */
export function limitsOf(ws: WorkspaceRow) {
  const o = overridesOf(ws);
  return {
    projects: o.projects ?? TRIAL_LIMITS.projects,
    repositories: o.repositories ?? TRIAL_LIMITS.repositories,
    environments: o.environments ?? TRIAL_LIMITS.environments,
    computeMinutes: o.computeMinutes ?? TRIAL_LIMITS.computeMinutes,
  };
}

/**
 * When the trial ends: support's `trialEndsAt` override first, then the column. A trial row
 * written before `trial_ends_at` existed ends 30 days after the workspace was made.
 */
export function trialEnd(ws: WorkspaceRow) {
  const override = overridesOf(ws).trialEndsAt;
  if (override) {
    const d = new Date(override);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return ws.trialEndsAt ?? new Date(ws.createdAt.getTime() + TRIAL_LIMITS.days * DAY_MS);
}

/** Support's stop-switch, refused with the same 402 shape a spent trial uses. */
export const RUNS_PAUSED =
  "Runs are paused by starfield support. Get in touch with support to have them started again.";

/**
 * The plan and what the workspace has used against it, in one query. Compute minutes count from
 * `usage_records` (never from `runs`, which a deleted project takes with it) over the trial, or
 * over the last 30 days on a paid plan.
 */
export async function planOf(ws: WorkspaceRow, now = new Date()): Promise<WorkspacePlan> {
  const trial = limited(ws);
  const limits = limitsOf(ws);
  const ends = trialEnd(ws);
  const since = trial
    ? new Date(ends.getTime() - TRIAL_LIMITS.days * DAY_MS)
    : new Date(now.getTime() - 30 * DAY_MS);
  const { rows } = await getDb().execute<{
    minutes: number;
    projects: number;
    repositories: number;
    environments: number;
  }>(sql`
    select (select coalesce(sum(minutes), 0) from usage_records
             where workspace_id = ${ws.id} and created_at >= ${since})::int as minutes,
           (select count(*) from projects
             where workspace_id = ${ws.id} and not sample)::int as projects,
           (select count(distinct repo_full_name) from projects
             where workspace_id = ${ws.id} and not sample)::int as repositories,
           (select count(*) from environments e join projects p on p.id = e.project_id
             where p.workspace_id = ${ws.id} and not p.sample and e.kind <> 'ci')::int as environments`);
  const n = rows[0] ?? { minutes: 0, projects: 0, repositories: 0, environments: 0 };
  return {
    plan: trial ? "trial" : "team",
    trial: trial
      ? {
          daysLeft: Math.max(0, Math.ceil((ends.getTime() - now.getTime()) / DAY_MS)),
          endsOn: dayLabel(ends),
          expired: ends.getTime() <= now.getTime(),
        }
      : null,
    computeMinutes: { used: n.minutes, limit: trial ? limits.computeMinutes : null },
    projects: { used: n.projects, limit: trial ? limits.projects : null },
    repositories: { used: n.repositories, limit: trial ? limits.repositories : null },
    environments: { used: n.environments, limit: trial ? limits.environments : null },
  };
}

/** Billing has no plan picker yet, so the messages point at what the trial includes. */
const CHOOSE_PLAN = "Billing shows what the trial includes.";

/**
 * Refuses a new run when support has paused runs, the trial is over, or its compute minutes are
 * spent. The pause is checked first and on every plan: it is how support stops a workspace that
 * is costing us money or breaking something, and a paid plan must not slip past it.
 */
export async function assertCanRun(workspaceId: string) {
  const [ws] = await getDb()
    .select()
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, workspaceId))
    .limit(1);
  if (!ws) return;
  if (overridesOf(ws).runsPaused) throw planLimit(RUNS_PAUSED);
  if (!limited(ws)) return;
  const plan = await planOf(ws);
  if (plan.trial?.expired)
    throw planLimit(`Your trial has ended, so runs are paused. ${CHOOSE_PLAN}`);
  const { used, limit } = plan.computeMinutes;
  if (limit !== null && used >= limit)
    throw planLimit(
      `Your trial's ${limit} compute minutes are used up, so runs are paused. ${CHOOSE_PLAN}`,
    );
}

/** Refuses a project the plan has no room for: count, repositories and environments. */
export async function assertCanCreateProject(
  ws: WorkspaceRow,
  input: { repo: string; environments: number },
) {
  if (!limited(ws)) return;
  const plan = await planOf(ws);
  if (plan.trial?.expired)
    throw planLimit(`Your trial has ended, so no new projects can be created. ${CHOOSE_PLAN}`);
  if (plan.projects.limit !== null && plan.projects.used >= plan.projects.limit)
    throw planLimit(
      `Your trial includes ${plan.projects.limit} projects, and they are all in use. The sample project does not count. ${CHOOSE_PLAN}`,
    );
  const [known] = await getDb()
    .select({ id: schema.projects.id })
    .from(schema.projects)
    .where(
      sql`${schema.projects.workspaceId} = ${ws.id} and ${schema.projects.repoFullName} = ${input.repo} and not ${schema.projects.sample}`,
    )
    .limit(1);
  if (
    !known &&
    plan.repositories.limit !== null &&
    plan.repositories.used >= plan.repositories.limit
  )
    throw planLimit(`Your trial includes ${plan.repositories.limit} repositories. ${CHOOSE_PLAN}`);
  if (
    plan.environments.limit !== null &&
    plan.environments.used + input.environments > plan.environments.limit
  )
    throw planLimit(
      `Your trial includes ${plan.environments.limit} environments across the workspace, and ${plan.environments.used} are in use (CI environments come with their projects and do not count). Turn some off, or ${CHOOSE_PLAN.toLowerCase()}`,
    );
}

/**
 * Refuses an environment beyond the plan's allowance, which is per workspace, not per project:
 * a trial may spread its environments over its projects however it likes. A CI environment
 * comes with a GitHub project and is not one of the workspace's own, so it is neither
 * counted nor refused.
 */
export async function assertCanAddEnvironment(
  ws: WorkspaceRow,
  _projectId: string,
  kind: string = "custom",
) {
  if (!limited(ws) || kind === "ci") return;
  const plan = await planOf(ws);
  const { used, limit } = plan.environments;
  if (limit !== null && used >= limit)
    throw planLimit(
      `Your trial includes ${limit} environments across the workspace, and all ${limit} are in use (CI environments come with their projects and do not count). ${CHOOSE_PLAN}`,
    );
}

/**
 * Bills a finished run: its duration rounded up to whole minutes, at least one. Written once per
 * run (unique on run_id), whichever path closes it: the runner's finish or the lost-run sweep.
 */
export async function recordRunUsage(
  run: { id: string; workspaceId: string; projectId: string },
  durationMs: number | null,
) {
  if (durationMs === null) return;
  const db = getDb();
  const [project] = await db
    .select({ slug: schema.projects.slug })
    .from(schema.projects)
    .where(eq(schema.projects.id, run.projectId))
    .limit(1);
  await db
    .insert(schema.usageRecords)
    .values({
      workspaceId: run.workspaceId,
      runId: run.id,
      projectSlug: project?.slug ?? "",
      minutes: Math.max(1, Math.ceil(durationMs / 60_000)),
    })
    .onConflictDoNothing({ target: schema.usageRecords.runId });
}
