-- A queued run no runner could claim used to get a new Fargate task every 30 s, forever.
-- The sweep now counts its launches, waits out a grace window between them, and fails the run
-- after the cap. Additive: runs already queued start at zero attempts and are launched once more.
ALTER TABLE "runs" ADD COLUMN "launch_attempts" integer DEFAULT 0 NOT NULL;
ALTER TABLE "runs" ADD COLUMN "last_launched_at" timestamp with time zone;
