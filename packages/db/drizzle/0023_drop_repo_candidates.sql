-- `repo_candidates` was the pre-GitHub-App picker table; the wizard has searched GitHub
-- live (GithubRepoPage, DbtProbe) since that build, and nothing else reads it. Deploy the API
-- that no longer reads it BEFORE applying this migration.
DROP TABLE IF EXISTS "repo_candidates";
