ALTER TABLE "connection_tests" ADD COLUMN "runner_token_hash" text;--> statement-breakpoint
ALTER TABLE "connection_tests" ADD COLUMN "runner_token_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "runner_token_hash" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "runner_token_expires_at" timestamp with time zone;