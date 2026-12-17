ALTER TABLE "agent_questions" ADD COLUMN "sql" text;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "alias" text DEFAULT '' NOT NULL;