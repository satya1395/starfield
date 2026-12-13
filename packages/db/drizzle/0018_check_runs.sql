-- Check runs on pull requests: the GitHub check opened for a CI run and the full head
-- SHA it was opened on. Null for every run that did not come from a pull request.
ALTER TABLE "runs" ADD COLUMN "check_run_id" bigint;
ALTER TABLE "runs" ADD COLUMN "check_head_sha" text;
