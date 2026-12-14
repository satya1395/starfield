import { and, eq, inArray, sql } from "drizzle-orm";
import { scheduleAlertEvaluation } from "../alerts/evaluate";
import { getDb, schema } from "../db";
import { completeCheck } from "../lib/checkRuns";
import { dbtLineOf, metric } from "../lib/metrics";
import { recordRunUsage } from "../lib/plan";

type RunRow = typeof schema.runs.$inferSelect;

/**
 * Copies this run's per-node outcomes onto the model rows, so a screen that is not scoped to a
 * run still knows when each node was last built and how it went. CI runs are skipped: a pull
 * request's build is not the project's last build.
 */
async function recordLastBuilds(run: RunRow) {
  const db = getDb();
  const [environment] = await db
    .select({ contributesToLineage: schema.environments.contributesToLineage })
    .from(schema.environments)
    .where(eq(schema.environments.id, run.environmentId))
    .limit(1);
  if (!environment?.contributesToLineage) return;
  await db.execute(sql`
    update models m
       set last_built_run_id = ${run.id},
           last_built_at = now(),
           last_status = r.status,
           last_rows = r.rows,
           last_duration_ms = r.execution_ms,
           updated_at = now()
      from (
        -- A node can run twice in one run (dbt seed, then dbt build): its last step decides.
        select distinct on (unique_id, name) *
          from run_results
         where run_id = ${run.id}
           and type in ('model', 'seed', 'snapshot')
         order by unique_id, name, step desc, created_at desc
      ) r
     where true
       and m.project_id = ${run.projectId}
       and (m.unique_id = r.unique_id or (m.unique_id = '' and m.name = r.name))`);
}

/** True when the run recorded at least one node the last-build columns could come from. */
async function hasBuildResults(runId: string) {
  const [row] = await getDb()
    .select({ id: schema.runResults.id })
    .from(schema.runResults)
    .where(
      and(
        eq(schema.runResults.runId, runId),
        inArray(schema.runResults.type, ["model", "seed", "snapshot"]),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * The one thing that happens after a run reaches a terminal status, whichever path put it there:
 * the runner's `finish`, a spec that would not build (`failUnstartableRun`), the
 * lost-run sweep, or a cancel of a claimed or unclaimed run. Before this existed each path did a
 * different subset, so a lost run was never alerted on and a cancelled unclaimed run left its
 * GitHub check hanging forever.
 *
 * Call it inside the run's tenant transaction, after the `runs` row has been written, with the
 * run row as it was read (only `checkRunId`, `id`, `workspaceId` and `projectId` are used).
 *
 * `durationMs` is what gets billed: pass `null` for a run that never started, so a run nobody
 * could launch is not charged a minute of compute it never used. Usage is unique on `run_id`,
 * so a second call bills nothing extra.
 */
export async function finalizeRun(
  run: RunRow,
  opts: {
    status: string;
    summary: string;
    durationMs: number | null;
    /** The run never started: the check run says "action required", not "failed". */
    couldNotStart?: boolean;
  },
): Promise<void> {
  await completeCheck(run, opts.status, opts.summary, {
    couldNotStart: opts.couldNotStart ?? false,
  });
  if (await hasBuildResults(run.id)) await recordLastBuilds(run);
  await recordRunUsage(run, opts.durationMs);
  emitRunMetrics(run, opts.status, opts.durationMs);
  // After commit and after the response: deliveries talk to Slack, PagerDuty and webhooks.
  scheduleAlertEvaluation(run.id);
}

/**
 * What a finished run adds to CloudWatch: its duration split by dbt line and by outcome
 * — the image-split watch metric — and, for a scheduled run that succeeded, the heartbeat the
 * "nothing has run in 12 hours" alarm counts. A run that never started has no duration to report.
 */
function emitRunMetrics(run: RunRow, status: string, durationMs: number | null): void {
  // Runs finish as "succeeded"; the metric's outcome dimension has always been "success".
  const outcome = status === "succeeded" ? "success" : status;
  if (durationMs !== null)
    metric("RunDurationSeconds", Math.max(0, Math.round(durationMs / 1000)), {
      unit: "Seconds",
      dimensions: { DbtLine: dbtLineOf(run.dbtVersion), Outcome: outcome },
    });
  if (run.kind === "scheduled" && status === "succeeded") metric("ScheduledRunSucceeded");
}
