-- Front door: workspace creation settings and self-service invitations.
-- `token` is added nullable, backfilled for rows that already exist, then made NOT NULL and
-- unique; new tokens are generated in code (crypto.randomBytes), never by a database default.
ALTER TABLE "workspaces" ADD COLUMN "timezone" text DEFAULT 'UTC' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "join_policy" text DEFAULT 'invite' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "join_domain" text;--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "token" text;--> statement-breakpoint
UPDATE "invites" SET "token" = gen_random_uuid()::text WHERE "token" IS NULL;--> statement-breakpoint
ALTER TABLE "invites" ALTER COLUMN "token" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_token_unique" UNIQUE("token");--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "invited_by" uuid;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "expires_at" timestamp with time zone DEFAULT now() + interval '7 days' NOT NULL;--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "grants" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX "invites_email_idx" ON "invites" USING btree ("email");
