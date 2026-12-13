-- Pull requests and merges: a job can fire when the production branch receives a
-- merge, a run of either kind is fetched at its exact commit, and a pull-request run records
-- the pull request it builds so the CI environment's schema is one per pull request
-- (`pr_{number}` = the pull request's number, no longer the run's).
ALTER TYPE "public"."run_kind" ADD VALUE 'merge';
ALTER TYPE "public"."job_trigger" ADD VALUE 'merge';
ALTER TABLE "runs" ADD COLUMN "pr_number" integer;
