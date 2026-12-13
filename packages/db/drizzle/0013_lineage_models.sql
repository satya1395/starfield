ALTER TABLE "models" ADD COLUMN "unique_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "schema" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "tags" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "owner" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "columns" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "upstream" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "raw_sql" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "compiled_sql" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "last_built_run_id" uuid;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "last_built_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "last_status" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "last_rows" integer;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "last_duration_ms" integer;--> statement-breakpoint
ALTER TABLE "models" ADD CONSTRAINT "models_last_built_run_id_runs_id_fk" FOREIGN KEY ("last_built_run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;