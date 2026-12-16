import { sql } from "drizzle-orm";

/**
 * True for a queued run that has to wait for another run of the same pull request. Both build the
 * one schema named after the pull request, so side by side they would replace each other's tables.
 * They go in run-number order: numbers are handed out under a lock on the project, so no run can
 * appear ahead of one that was already claimed, and two claims at once never pick two of them.
 *
 * `runs` is the name or alias the surrounding query gives the runs table.
 */
export const waitsForPullRequest = (runs: "r" | "runs") => {
  const r = sql.raw(runs);
  return sql`exists (
    select 1 from runs ahead
    where ahead.project_id = ${r}.project_id
      and ahead.environment_id = ${r}.environment_id
      and ahead.pr_number = ${r}.pr_number
      and ahead.id <> ${r}.id
      and (ahead.status = 'running' or (ahead.status = 'queued' and ahead.number < ${r}.number)))`;
};
