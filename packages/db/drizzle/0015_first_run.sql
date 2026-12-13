CREATE TABLE "usage_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"run_id" uuid,
	"project_slug" text DEFAULT '' NOT NULL,
	"minutes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "sample" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "plan" text DEFAULT 'trial' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "trial_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "usage_records" ADD CONSTRAINT "usage_records_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_records" ADD CONSTRAINT "usage_records_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "usage_records_workspace_created_idx" ON "usage_records" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "usage_records_run_idx" ON "usage_records" USING btree ("run_id");--> statement-breakpoint
ALTER TABLE "usage_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant ON "usage_records" USING (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
-- Workspaces that already run projects are not put on a trial; empty ones start a 30-day trial now.
UPDATE "workspaces" SET "plan" = 'team' WHERE EXISTS (SELECT 1 FROM "projects" p WHERE p."workspace_id" = "workspaces"."id");--> statement-breakpoint
UPDATE "workspaces" SET "trial_ends_at" = now() + interval '30 days' WHERE "plan" = 'trial';--> statement-breakpoint
-- Every workspace has a default team to own its first project.
INSERT INTO "teams" ("workspace_id", "slug", "name", "meta")
  SELECT w."id", 'data-team', 'Data team', 'Created with the workspace' FROM "workspaces" w
  WHERE NOT EXISTS (SELECT 1 FROM "teams" t WHERE t."workspace_id" = w."id");
