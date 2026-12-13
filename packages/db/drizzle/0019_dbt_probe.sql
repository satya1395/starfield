-- Upgrade probes: a job may build with a dbt line other than the project's pin, an
-- environment says whether its runs feed the project's lineage, and a run records the exact
-- version it built with. Backfill keeps today's behaviour: CI-kind environments never ingested.
ALTER TABLE "jobs" ADD COLUMN "dbt_version" text;
ALTER TABLE "environments" ADD COLUMN "contributes_to_lineage" boolean DEFAULT true NOT NULL;
UPDATE "environments" SET "contributes_to_lineage" = false WHERE "kind" = 'ci';
ALTER TABLE "runs" ADD COLUMN "dbt_version" text;
