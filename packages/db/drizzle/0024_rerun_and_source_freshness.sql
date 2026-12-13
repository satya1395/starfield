-- Expand only; safe to apply before the API that reads these columns is deployed.
--
-- 1. A re-run is now a new queued run rather than a restart of the old row, so the two rows need
--    a link. Null for every run that is not a re-run, and for a re-run whose original was deleted.
ALTER TABLE "runs" ADD COLUMN IF NOT EXISTS "rerun_of_run_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_rerun_of_run_id_runs_id_fk" FOREIGN KEY ("rerun_of_run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- 2. Source freshness per run. The runner has always sent `freshnessMinutes` and `maxLoadedAt`
--    for source nodes; only the project-level `sources` table kept them, so the Run detail
--    Sources tab had nothing per run to show. `rows` stays what its name says.
ALTER TABLE "run_results" ADD COLUMN IF NOT EXISTS "freshness_minutes" integer;--> statement-breakpoint
ALTER TABLE "run_results" ADD COLUMN IF NOT EXISTS "max_loaded_at" timestamp with time zone;
