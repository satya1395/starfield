-- Per-workspace support knobs. Expand only: one nullable column, no default, nothing
-- backfilled. Null means "every default in TRIAL_LIMITS applies", which is what every existing
-- row means today, so this is safe to apply before the API that reads it is deployed.
--
-- Shape: `WorkspaceOverrides` in @starfield/contracts, validated there and never in the database.
-- Written only by support (`/api/staff/*` or SQL); no user-facing route reads or writes it.
-- Grants come from the ALTER DEFAULT PRIVILEGES in 0009_rls_expand.sql — a new column on an
-- existing table needs none — and the `tenant` policy on `workspaces` is unchanged.
ALTER TABLE "workspaces" ADD COLUMN "overrides" jsonb;
