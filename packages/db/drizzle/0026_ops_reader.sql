-- The operations console's read-only database role. Expand only: it creates a
-- schema, views and a role, and changes nothing the application reads or writes.
--
-- Shape, and why it is this shape:
--
--  * `ops_reader` is created NOLOGIN NOBYPASSRLS, the same pattern as `starfield_app` in
--    0009_rls_expand.sql. An operator gives it a password out of band, per stage:
--        ALTER ROLE ops_reader LOGIN PASSWORD '…';
--    so no credential is ever in this repository. docs/OPERATIONS.md, "Operations console".
--  * It gets **no** privileges in `public`. Tables there are readable only by their owner and by
--    `starfield_app` (0009's grants and ALTER DEFAULT PRIVILEGES, both of which name that role and
--    not this one), so a table or column added later is not exposed to the console by default.
--    That is the point of the indirection: the allow-list is the set of views below.
--  * Each view is `security_barrier` so a qual the caller supplies cannot be pushed below the
--    view's own projection and leak a column the view does not select.
--  * Row-level security: the views are owned by the migration's role — the database owner, which
--    also owns the tables — and a view reads its tables as its owner, so the `tenant` policies
--    (0009/0010) do not apply and the console sees every tenant, which is what a support console
--    is for. `ops_reader` itself is NOBYPASSRLS and has no direct table access, so it can never
--    reach a row except through one of these views. If RLS is ever FORCED on the owner
--    (docs/SECURITY.md, "Rollout"), these views return nothing until they are given an explicit
--    policy — they fail closed, not open.
--
-- Never exposed, deliberately: `connections` (secret_arn and details), `channels.secret_arn`,
-- `sessions`, `invites.token`, `api_tokens`, `service_accounts`, `runs.runner_token_hash`,
-- `runs.stored_failures` (it can hold sample rows from a workspace's warehouse), and every
-- environment field that names warehouse objects (`database`, `schema`, `role`).
CREATE SCHEMA IF NOT EXISTS ops;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ops_reader') THEN
    CREATE ROLE ops_reader NOLOGIN NOBYPASSRLS;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA ops TO ops_reader;--> statement-breakpoint

CREATE OR REPLACE VIEW ops.workspaces WITH (security_barrier) AS
  SELECT id, slug, name, region, default_dbt_version, timezone, join_policy, join_domain,
         plan, trial_ends_at, overrides, created_at, updated_at
    FROM public.workspaces;--> statement-breakpoint

CREATE OR REPLACE VIEW ops.memberships WITH (security_barrier) AS
  SELECT id, workspace_id, user_id, role, identity, mfa, groups, last_active_at,
         deprovisioned_at, created_at, updated_at
    FROM public.memberships;--> statement-breakpoint

-- Users are global (no RLS, no workspace_id): only the three fields support needs to answer
-- "who is this account?", never `workos_user_id`.
CREATE OR REPLACE VIEW ops.users WITH (security_barrier) AS
  SELECT id, email, name, created_at FROM public.users;--> statement-breakpoint

CREATE OR REPLACE VIEW ops.projects WITH (security_barrier) AS
  SELECT id, workspace_id, slug, name, description, repo_full_name, repo_branch,
         repo_subdirectory, owner_team, dbt_version, timezone, models_count, paused, archived,
         scheduler_paused, sample, installation_id, github_disconnected_at, last_synced_at,
         created_at, updated_at
    FROM public.projects;--> statement-breakpoint

-- No `connection_id` target details: `database`, `schema` and `role` name objects inside the
-- workspace's warehouse and the console has no business with them.
CREATE OR REPLACE VIEW ops.environments WITH (security_barrier) AS
  SELECT id, workspace_id, project_id, slug, name, kind, connection_id, size, threads,
         contributes_to_lineage, created_at, updated_at
    FROM public.environments;--> statement-breakpoint

CREATE OR REPLACE VIEW ops.jobs WITH (security_barrier) AS
  SELECT id, workspace_id, project_id, environment_id, slug, name, description, commands,
         trigger, cron, enabled, threads, timeout, generate_docs, defer, next_run_at,
         last_scheduled_at, dbt_version, created_at, updated_at
    FROM public.jobs;--> statement-breakpoint

-- No `runner_token_hash` / `runner_token_expires_at` (credentials) and no `stored_failures`
-- (rows sampled from the workspace's warehouse).
CREATE OR REPLACE VIEW ops.runs WITH (security_barrier) AS
  SELECT id, workspace_id, project_id, number, job_id, job_name, environment_id, status, kind,
         trigger, triggered_by_user_id, triggered_by_label, commands, overridden, git_sha,
         pr_number, result, duration_ms, retries, fixed_on_retry, started_at, finished_at,
         claimed_at, heartbeat_at, runner_id, runner_protocol, cancel_requested, requeues,
         launch_attempts, last_launched_at, dbt_version, rerun_of_run_id, created_at, updated_at
    FROM public.runs;--> statement-breakpoint

CREATE OR REPLACE VIEW ops.run_steps WITH (security_barrier) AS
  SELECT id, workspace_id, run_id, index, name, command, state, seconds, sub, progress,
         errors, warnings
    FROM public.run_steps;--> statement-breakpoint

CREATE OR REPLACE VIEW ops.usage_records WITH (security_barrier) AS
  SELECT id, workspace_id, run_id, project_slug, minutes, created_at
    FROM public.usage_records;--> statement-breakpoint

-- The installation row holds no token: tokens are minted per call from the App's private key.
CREATE OR REPLACE VIEW ops.github_installations WITH (security_barrier) AS
  SELECT installation_id, workspace_id, account_login, account_type, repository_selection,
         repository_count, suspended_at, connected_by, created_at, updated_at
    FROM public.github_installations;--> statement-breakpoint

CREATE OR REPLACE VIEW ops.audit_events WITH (security_barrier) AS
  SELECT id, workspace_id, actor_user_id, actor_label, tag, text, project_slug, source, created_at
    FROM public.audit_events;--> statement-breakpoint

GRANT SELECT ON ALL TABLES IN SCHEMA ops TO ops_reader;--> statement-breakpoint
-- A view added to `ops` by a later migration is readable without another GRANT; a table added to
-- `public` still is not.
ALTER DEFAULT PRIVILEGES IN SCHEMA ops GRANT SELECT ON TABLES TO ops_reader;--> statement-breakpoint
-- Belt and braces: the console role never writes and never reads the migration ledger.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ops_reader;--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM ops_reader;
