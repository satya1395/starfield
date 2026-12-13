-- Pull requests and merges are job triggers; the two repository switches never did
-- anything after that and are gone from the screen. Deploy the API that stops reading them
-- BEFORE applying this migration.
ALTER TABLE "repositories" DROP COLUMN "pr_ci";
ALTER TABLE "repositories" DROP COLUMN "auto_deploy";
