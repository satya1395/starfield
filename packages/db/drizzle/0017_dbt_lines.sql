-- dbt lines: a project pins one of the lines the runner image ships
-- (packages/contracts/dbt-versions.json); new projects and workspaces default to the newest.
-- Existing "1.9" and "1.10" pins are still offered and stay as they are; "1.8" is not shipped
-- and moves up to "1.9", the oldest offered line. Anything else (seed leftovers) takes the default.
ALTER TABLE "projects" ALTER COLUMN "dbt_version" SET DEFAULT '1.12';
ALTER TABLE "workspaces" ALTER COLUMN "default_dbt_version" SET DEFAULT '1.12';
UPDATE "projects" SET "dbt_version" = '1.9' WHERE "dbt_version" = '1.8';
UPDATE "workspaces" SET "default_dbt_version" = '1.9' WHERE "default_dbt_version" = '1.8';
UPDATE "projects" SET "dbt_version" = '1.12' WHERE "dbt_version" NOT IN ('1.9', '1.10', '1.11', '1.12');
UPDATE "workspaces" SET "default_dbt_version" = '1.12' WHERE "default_dbt_version" NOT IN ('1.9', '1.10', '1.11', '1.12');
