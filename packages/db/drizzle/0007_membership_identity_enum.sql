CREATE TYPE "public"."identity_kind" AS ENUM('okta', 'sso', 'local', 'token');--> statement-breakpoint
UPDATE "memberships" SET "identity" = lower("identity");--> statement-breakpoint
UPDATE "memberships" SET "identity" = 'local' WHERE "identity" NOT IN ('okta', 'sso', 'local', 'token');--> statement-breakpoint
ALTER TABLE "memberships" ALTER COLUMN "identity" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "memberships" ALTER COLUMN "identity" SET DATA TYPE "public"."identity_kind" USING "identity"::"public"."identity_kind";--> statement-breakpoint
ALTER TABLE "memberships" ALTER COLUMN "identity" SET DEFAULT 'okta'::"public"."identity_kind";
