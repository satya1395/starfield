ALTER TABLE "api_tokens" ADD COLUMN "window_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "window_calls" integer DEFAULT 0 NOT NULL;