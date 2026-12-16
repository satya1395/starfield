import { eq } from "drizzle-orm";
import { getDb, schema } from "../db";
import { env } from "../env";
import { type CheckConclusion, createCheckRun, updateCheckRun } from "./github";

/**
 * Check runs (docs/GITHUB-APP.md §5 and §5b): the one thing starfield writes to
 * GitHub. A CI run opened by the pull_request webhook, or a merge run opened by the push
 * webhook, gets a check `starfield / <project>` on its head commit; the claim moves it to
 * in_progress; finish, could-not-start and a runner losing contact all complete it (as
 * `failure`, not `action_required`, unless the run never started). Every call here runs inside
 * the run's tenant scope, never throws, and logs instead: a check that could not be posted must
 * not fail the run that earned it.
 */

type Run = typeof schema.runs.$inferSelect;

const conclusionOf: Record<string, CheckConclusion> = {
  succeeded: "success",
  warning: "neutral",
  failed: "failure",
  cancelled: "cancelled",
};

async function context(run: Run) {
  const db = getDb();
  const [project] = await db
    .select()
    .from(schema.projects)
    .where(eq(schema.projects.id, run.projectId))
    .limit(1);
  const [workspace] = await db
    .select({ slug: schema.workspaces.slug })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, run.workspaceId))
    .limit(1);
  if (!project?.installationId || !workspace) return null;
  return {
    project,
    installationId: project.installationId,
    name: `starfield / ${project.slug}`,
    detailsUrl: `${env.WEB_ORIGIN}/w/${workspace.slug}/p/${project.slug}/runs/${run.number}`,
  };
}

function note(run: Run, what: string, e: unknown) {
  console.error(
    `[checks] run ${run.number}: ${what} failed: ${e instanceof Error ? e.message : String(e)}`,
  );
}

/**
 * The run's check. A run can be claimed, and even finished, while its check is being opened, so a
 * run read before that has no id yet and the row is asked again.
 */
async function checkIdOf(run: Run): Promise<number | null> {
  if (run.checkRunId || (run.kind !== "ci" && run.kind !== "merge")) return run.checkRunId;
  const [row] = await getDb()
    .select({ id: schema.runs.checkRunId })
    .from(schema.runs)
    .where(eq(schema.runs.id, run.id))
    .limit(1);
  return row?.id ?? null;
}

/**
 * Opens the check for a queued pull-request or merge run and remembers its id on the run. Call it
 * after the run is committed: GitHub cannot take a check back. When the run has moved on
 * meanwhile, the check catches up here.
 */
export async function openCheck(run: Run, headSha: string): Promise<void> {
  try {
    const ctx = await context(run);
    if (!ctx) return;
    const id = await createCheckRun(ctx.installationId, ctx.project.repoFullName, {
      name: ctx.name,
      head_sha: headSha,
      status: "queued",
      details_url: ctx.detailsUrl,
      external_id: run.id,
      output: { title: "Queued", summary: `Run #${run.number} is waiting for a runner.` },
    });
    // The update holds the row to the end of this transaction, so the run cannot finish between
    // the status read here and the check that shows it.
    const [current] = await getDb()
      .update(schema.runs)
      .set({ checkRunId: id, checkHeadSha: headSha })
      .where(eq(schema.runs.id, run.id))
      .returning();
    if (!current || current.status === "queued") return;
    if (current.status === "running") await startCheck(current);
    else
      await completeCheck(current, current.status, current.result, {
        couldNotStart: current.status === "failed" && current.startedAt === null,
      });
  } catch (e) {
    note(run, "open", e);
  }
}

/** The runner claimed the run: the check shows as in progress. */
export async function startCheck(run: Run): Promise<void> {
  const checkRunId = await checkIdOf(run);
  if (!checkRunId) return;
  const ctx = await context(run);
  if (!ctx) return;
  try {
    await updateCheckRun(ctx.installationId, ctx.project.repoFullName, checkRunId, {
      status: "in_progress",
      started_at: new Date().toISOString(),
      output: { title: "Running", summary: `Run #${run.number} is building.` },
    });
  } catch (e) {
    note(run, "start", e);
  }
}

/**
 * The run ended. `status` is the run's final status; `summary` its result line. A run that never
 * started (no runner, bad token) is `action_required` with the reason, not a plain failure.
 */
export async function completeCheck(
  run: Run,
  status: string,
  summary: string,
  opts: { couldNotStart?: boolean } = {},
): Promise<void> {
  const checkRunId = await checkIdOf(run);
  if (!checkRunId) return;
  const ctx = await context(run);
  if (!ctx) return;
  const conclusion: CheckConclusion = opts.couldNotStart
    ? "action_required"
    : (conclusionOf[status] ?? "failure");
  const title = opts.couldNotStart
    ? "Could not start"
    : status === "succeeded"
      ? "Passed"
      : status === "warning"
        ? "Passed with warnings"
        : status === "cancelled"
          ? "Cancelled"
          : "Failed";
  try {
    await updateCheckRun(ctx.installationId, ctx.project.repoFullName, checkRunId, {
      status: "completed",
      conclusion,
      completed_at: new Date().toISOString(),
      output: {
        title,
        summary: `${summary || title}\n\n[Open run #${run.number}](${ctx.detailsUrl})`,
      },
    });
  } catch (e) {
    note(run, "complete", e);
  }
}
