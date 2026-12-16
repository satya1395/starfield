import { withAdvisoryLock } from "@starfield/db";
import { and, asc, eq, isNotNull, lt, notInArray, sql } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { getDb, getSystemDb, schema, withTenant } from "../db";
import { env } from "../env";
import { finalizeRun } from "../lib/finalizeRun";
import { launchRunners } from "../lib/launcher";
import { metric } from "../lib/metrics";
import { waitsForPullRequest } from "../lib/runQueue";
import { failUnstartableRun } from "../routes/runner";
import { createRun } from "../routes/runs";
import { cronOf, dueAt, nextRunLabel } from "./cron";

/**
 * In-process scheduler: enqueues cron-triggered runs and sweeps runs whose runner went silent.
 * Jobs with `scheduler_arn` set are owned by EventBridge (step 7) and skipped here.
 * Single-instance safe via an advisory lock; ticks never overlap.
 */
const LEASE_MS = 120_000;
const TICK_MS = 30_000;

/** The advisory-lock key that makes one API task at a time the scheduler. */
export const SCHEDULER_LOCK = "starfield.scheduler";

/** What one tick does once it holds the lock. Replaceable in tests. */
async function tickWork(now: Date) {
  await enqueueDueJobs(now);
  await sweepLostRuns(now);
  await launchForQueued(now);
  await emitQueueMetrics(now);
}

/**
 * Queue depth and the age of the oldest thing in it, from the queued rows. Pure so the alarm's
 * input can be tested: `OldestQueuedRunAgeSeconds` is what pages someone, and an empty
 * queue must report 0, not "no data" — a stalled queue and a silent API would look the same.
 */
export function queueDepth(
  rows: { createdAt: Date }[],
  now: Date,
): { count: number; oldestAgeSeconds: number } {
  let oldest = 0;
  for (const row of rows) {
    const age = Math.max(0, Math.round((now.getTime() - row.createdAt.getTime()) / 1000));
    if (age > oldest) oldest = age;
  }
  return { count: rows.length, oldestAgeSeconds: oldest };
}

/**
 * Two numbers per tick, from inside the advisory lock so exactly one API task emits them however
 * many are running. Counted across every workspace: the queue is one queue, and a tenant
 * identifier must never become a metric dimension (see lib/metrics.ts).
 */
async function emitQueueMetrics(now: Date) {
  const rows = await getSystemDb()
    .select({ createdAt: schema.runs.createdAt })
    .from(schema.runs)
    .where(eq(schema.runs.status, "queued"));
  const { count, oldestAgeSeconds } = queueDepth(rows, now);
  metric("QueuedRuns", count);
  metric("OldestQueuedRunAgeSeconds", oldestAgeSeconds, { unit: "Seconds" });
}

/**
 * One scheduler pass, guarded by a session advisory lock held on a single connection for the
 * whole pass (`withAdvisoryLock`): lock and unlock on two pooled connections used to leak the
 * lock and silently stop every later tick. Returns false when another task holds it.
 */
export async function tick(now = new Date(), work = tickWork): Promise<boolean> {
  return await withAdvisoryLock(getSystemDb(), SCHEDULER_LOCK, () => work(now));
}

async function enqueueDueJobs(now: Date) {
  // System pool: the scan covers every workspace; each job's own writes are fenced to its tenant.
  const rows = await getSystemDb()
    .select({ job: schema.jobs, project: schema.projects })
    .from(schema.jobs)
    .innerJoin(schema.projects, eq(schema.projects.id, schema.jobs.projectId))
    .where(and(eq(schema.jobs.enabled, true), notInArray(schema.jobs.trigger, ["pr", "merge"])));
  for (const { job, project } of rows) {
    // One job's failure is that job's fire, not the whole tick's: the rest of the scan, the lost-run
    // sweep and the queued relaunch used to be skipped whenever any job threw.
    try {
      await enqueueJob(job, project, now);
    } catch (e: unknown) {
      console.error(
        `[scheduler] ${project.slug}/${job.slug} fire failed:`,
        e instanceof Error ? e.message : e,
      );
    }
  }
}

/** One job's turn in a tick: fire it if due. Exported for tests. */
export async function enqueueJob(
  job: typeof schema.jobs.$inferSelect,
  project: typeof schema.projects.$inferSelect,
  now: Date,
) {
  // Its own short transaction: the new time must stay saved even when `createRun` below refuses.
  const saveNext = (next: Partial<typeof schema.jobs.$inferInsert>) =>
    withTenant(job.workspaceId, () =>
      getDb().update(schema.jobs).set(next).where(eq(schema.jobs.id, job.id)),
    );
  {
    if (job.schedulerArn) return;
    const cron = cronOf(job.trigger, job.cron);
    if (!cron) return;
    const next =
      job.nextRunAt ?? dueAt(cron, job.lastScheduledAt ?? new Date(now.getTime() - 60_000));
    if (!next) return;
    const runnable = !project.paused && !project.archived && !project.schedulerPaused;
    if (next.getTime() <= now.getTime()) {
      const following = dueAt(cron, now) ?? next;
      // `lastScheduledAt` records a fire that tried to start a run. A fire skipped because the
      // project is paused leaves it alone, so the run heartbeat (scripts/ops/run-heartbeat.sql)
      // never expects a run from it; a fire refused for the trial (402 below) still counts.
      await saveNext({
        ...(runnable ? { lastScheduledAt: now } : {}),
        nextRunAt: following,
        nextRunLabel: nextRunLabel(following, now),
      });
      if (runnable)
        await withTenant(job.workspaceId, () =>
          createRun({
            workspaceId: job.workspaceId,
            project,
            job,
            environmentId: job.environmentId,
            commands: job.commands,
            overridden: false,
            user: null,
            trigger: "Scheduled",
            kind: "scheduled",
          }),
        ).catch((e: unknown) => {
          // A workspace out of trial minutes skips this fire; the other jobs still get theirs.
          if (e instanceof HTTPException && e.status === 402)
            console.info(`[scheduler] ${project.slug}/${job.slug} skipped: ${e.message}`);
          else throw e;
        });
    } else if (!job.nextRunAt || job.nextRunLabel === "") {
      await saveNext({ nextRunAt: next, nextRunLabel: nextRunLabel(next, now) });
    }
  }
}

/** Running runs without a heartbeat for LEASE_MS: fail them (dbt is not idempotent, so no auto-requeue). */
export async function sweepLostRuns(now: Date) {
  const lost = await getSystemDb()
    .select({ id: schema.runs.id, workspaceId: schema.runs.workspaceId })
    .from(schema.runs)
    .where(isLost(now));
  for (const run of lost) await withTenant(run.workspaceId, () => closeLostRun(run.id, now));
}

const isLost = (now: Date) =>
  and(
    eq(schema.runs.status, "running"),
    isNotNull(schema.runs.claimedAt),
    lt(schema.runs.heartbeatAt, new Date(now.getTime() - LEASE_MS)),
  );

/** Closes a run the scan found silent, unless its runner was heard from in the meantime. */
export async function closeLostRun(runId: string, now: Date) {
  const db = getDb();
  {
    // The scan is already old news: take the row's lock, which waits for anything the runner is
    // writing, and ask again. A heartbeat or a finish since the scan means the run is not lost.
    const [run] = await db
      .select()
      .from(schema.runs)
      .where(and(eq(schema.runs.id, runId), isLost(now)))
      .for("update");
    if (!run) return;
    const steps = await db.select().from(schema.runSteps).where(eq(schema.runSteps.runId, run.id));
    for (const s of steps) {
      if (s.state === "run")
        await db
          .update(schema.runSteps)
          .set({ state: "fail", sub: "Runner lost contact" })
          .where(eq(schema.runSteps.id, s.id));
      else if (s.state === "pending")
        await db
          .update(schema.runSteps)
          .set({ state: "skip", sub: "Skipped · runner lost" })
          .where(eq(schema.runSteps.id, s.id));
    }
    await db
      .update(schema.runs)
      .set({
        status: "failed",
        result: "Runner lost contact",
        finishedAt: now,
        durationMs: run.startedAt ? now.getTime() - run.startedAt.getTime() : null,
        progressPct: null,
        progressLabel: null,
        updatedAt: now,
        // A runner that comes back late may not write into a run already closed.
        runnerTokenHash: null,
        runnerTokenExpiresAt: null,
      })
      .where(eq(schema.runs.id, run.id));
    // The task ran until it went silent: that compute was used, the models it did build count,
    // and an alert about a lost run is exactly the alert someone is waiting for.
    await finalizeRun(run, {
      status: "failed",
      summary: "Runner lost contact",
      durationMs: run.startedAt ? now.getTime() - run.startedAt.getTime() : null,
    });
    console.warn(
      `[scheduler] run #${run.number} marked failed: no heartbeat since ${run.heartbeatAt?.toISOString()}`,
    );
  }
}

/** A launched task gets this long to claim its run before the sweep starts another one. */
const LAUNCH_GRACE_MS = 3 * 60_000;
/** Runner tasks the sweep starts for one run before it gives up and fails the run. */
const MAX_LAUNCH_ATTEMPTS = 3;

type LaunchState = { launchAttempts: number; lastLaunchedAt: Date | null };

/**
 * What the sweep does about a run that is still queued. A task already launched keeps
 * the run to itself for the grace window; past that the sweep tries again, up to the cap; past
 * the cap the run is failed, because no runner is ever going to claim it and every further task
 * is Fargate time bought for nothing.
 */
export function launchDecision(run: LaunchState, now: Date): "wait" | "launch" | "give-up" {
  if (run.lastLaunchedAt && now.getTime() - run.lastLaunchedAt.getTime() < LAUNCH_GRACE_MS)
    return "wait";
  return run.launchAttempts >= MAX_LAUNCH_ATTEMPTS ? "give-up" : "launch";
}

/**
 * The best guess at why nothing claimed the run — the adapter and dbt line a runner would have
 * had to offer. Not proof, but it is what an operator needs to look at first.
 */
async function unclaimableReason(run: typeof schema.runs.$inferSelect): Promise<string> {
  const [row] = await getDb()
    .select({ adapter: schema.connections.type, dbtVersion: schema.projects.dbtVersion })
    .from(schema.runs)
    .innerJoin(schema.environments, eq(schema.environments.id, schema.runs.environmentId))
    .innerJoin(schema.connections, eq(schema.connections.id, schema.environments.connectionId))
    .innerJoin(schema.projects, eq(schema.projects.id, schema.runs.projectId))
    .where(eq(schema.runs.id, run.id))
    .limit(1);
  if (!row) return "no runner offered what this run needs";
  return `no runner offered adapter ${row.adapter} on dbt ${row.dbtVersion}`;
}

/** Fails a run nothing will claim, unless a runner claimed it (or someone cancelled it) since. */
export async function giveUpOnQueuedRun(run: typeof schema.runs.$inferSelect) {
  // Locked to the end of this transaction: a claim skips locked rows, so it cannot start now.
  const [queued] = await getDb()
    .select({ id: schema.runs.id })
    .from(schema.runs)
    .where(and(eq(schema.runs.id, run.id), eq(schema.runs.status, "queued")))
    .for("update");
  if (!queued) return;
  const reason = await unclaimableReason(run);
  const result = `No runner could start this run after ${MAX_LAUNCH_ATTEMPTS} attempts: ${reason}`;
  console.warn(`[scheduler] run ${run.id} (#${run.number}) given up: ${result}`);
  await failUnstartableRun(run.id, `no runner claimed it after ${MAX_LAUNCH_ATTEMPTS} launches`, {
    result,
  });
}

/**
 * Runs still queued after a minute get another launch attempt (covers a failed RunTask), but a
 * bounded number of them: see `launchDecision`. Poll mode (a long-lived runner) launches nothing
 * and is left alone here.
 */
export async function launchForQueued(
  now: Date,
  launch = launchRunners,
  mode: string = env.RUNNER_LAUNCH,
) {
  if (mode !== "ecs") return;
  const stale = await getSystemDb()
    .select()
    .from(schema.runs)
    .where(
      and(
        eq(schema.runs.status, "queued"),
        lt(schema.runs.createdAt, new Date(now.getTime() - 60_000)),
        // No runner may claim it yet, so a launch would be wasted and giving up would be wrong.
        sql`not ${waitsForPullRequest("runs")}`,
      ),
    )
    .orderBy(asc(schema.runs.createdAt));
  const wanted: (typeof schema.runs.$inferSelect)[] = [];
  for (const run of stale) {
    const decision = launchDecision(run, now);
    if (decision === "wait") continue;
    if (decision === "give-up") {
      await withTenant(run.workspaceId, () => giveUpOnQueuedRun(run));
      continue;
    }
    wanted.push(run);
  }
  if (!wanted.length) return;
  // The launcher starts interchangeable tasks, so when it starts fewer than asked, the runs that
  // are counted are the oldest ones — the same order a runner claims in.
  const started = await launch("queued-sweep", wanted.length);
  for (const run of wanted.slice(0, started)) {
    const attempt = run.launchAttempts + 1;
    await withTenant(run.workspaceId, () =>
      getDb()
        .update(schema.runs)
        .set({ launchAttempts: attempt, lastLaunchedAt: now, updatedAt: now })
        .where(eq(schema.runs.id, run.id)),
    );
    console.warn(
      `[scheduler] run ${run.id} (#${run.number}) still queued: runner task launch ${attempt}/${MAX_LAUNCH_ATTEMPTS}`,
    );
  }
}

export function startScheduler() {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    tick()
      .catch((e: unknown) => console.error("[scheduler]", e))
      .finally(() => {
        busy = false;
      });
  }, TICK_MS);
  timer.unref();
  console.log(
    `[scheduler] on · tick ${TICK_MS / 1000}s · lease ${LEASE_MS / 1000}s (SCHEDULER=false to disable)`,
  );
  void tick().catch((e: unknown) => console.error("[scheduler]", e));
  return () => clearInterval(timer);
}
