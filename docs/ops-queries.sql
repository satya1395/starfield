-- Read-only reporting queries for the ops_reader role. Every query reads the `ops.*` views from
-- migration 0026_ops_reader, which leave out credentials, tokens and warehouse data.
-- Run them from any SQL or BI tool connected as ops_reader; each block stands on its own.
-- Setting up the role and the rules for using it: docs/OPERATIONS.md, "Admin and reporting".

-- 1. Workspaces: plan, minutes this month, projects, last run ------------------------------------
SELECT w.slug,
       coalesce(w.overrides->>'plan', w.plan::text)                        AS plan,
       CASE WHEN coalesce(w.overrides->>'plan', w.plan::text) = 'trial' THEN
         greatest(0, ceil(extract(epoch FROM
           coalesce((w.overrides->>'trialEndsAt')::timestamptz, w.trial_ends_at,
                    w.created_at + interval '30 days') - now()) / 86400))
       END                                                                 AS trial_days_left,
       (SELECT coalesce(sum(u.minutes), 0) FROM ops.usage_records u
         WHERE u.workspace_id = w.id
           AND u.created_at >= date_trunc('month', now()))                 AS minutes_this_month,
       (SELECT count(*) FROM ops.projects p
         WHERE p.workspace_id = w.id AND NOT p.sample)                     AS projects,
       (SELECT max(r.created_at) FROM ops.runs r WHERE r.workspace_id = w.id) AS last_run_at,
       (SELECT us.email FROM ops.memberships m JOIN ops.users us ON us.id = m.user_id
         WHERE m.workspace_id = w.id AND m.role = 'owner' AND m.deprovisioned_at IS NULL
         ORDER BY m.created_at LIMIT 1)                                    AS owner_email,
       w.overrides IS NOT NULL                                             AS has_overrides,
       w.created_at
  FROM ops.workspaces w
 ORDER BY w.created_at DESC;

-- 2. Adoption: workspaces from the last 30 days and how far each got -----------------------------
SELECT w.slug, w.created_at,
       EXISTS (SELECT 1 FROM ops.github_installations g WHERE g.workspace_id = w.id) AS github_connected,
       (SELECT count(*) FROM ops.projects p WHERE p.workspace_id = w.id AND NOT p.sample) AS own_projects,
       (SELECT count(*) FROM ops.runs r WHERE r.workspace_id = w.id)                 AS runs,
       (SELECT count(*) FROM ops.runs r
         WHERE r.workspace_id = w.id AND r.status IN ('succeeded', 'warning'))       AS good_runs,
       (SELECT count(*) FROM ops.jobs j
         WHERE j.workspace_id = w.id AND j.enabled AND j.cron IS NOT NULL)           AS scheduled_jobs
  FROM ops.workspaces w
 WHERE w.created_at >= now() - interval '30 days'
 ORDER BY w.created_at DESC;

-- 3. Failed runs, last 7 days ---------------------------------------------------------------------
SELECT r.created_at, w.slug AS workspace, p.slug AS project, r.job_name, r.number, r.kind,
       r.dbt_version, round(r.duration_ms / 1000.0) AS seconds,
       (SELECT s.name FROM ops.run_steps s
         WHERE s.run_id = r.id AND s.state = 'fail' ORDER BY s.index LIMIT 1) AS failed_step
  FROM ops.runs r
  JOIN ops.workspaces w ON w.id = r.workspace_id
  JOIN ops.projects p   ON p.id = r.project_id
 WHERE r.status = 'failed' AND r.created_at >= now() - interval '7 days'
 ORDER BY r.created_at DESC
 LIMIT 100;

-- 4. Runs stuck queued or running (should be empty) ----------------------------------------------
SELECT r.created_at, w.slug AS workspace, r.job_name, r.number, r.status,
       r.launch_attempts, r.requeues, r.heartbeat_at
  FROM ops.runs r JOIN ops.workspaces w ON w.id = r.workspace_id
 WHERE (r.status = 'queued'  AND r.created_at   < now() - interval '10 minutes')
    OR (r.status = 'running' AND coalesce(r.heartbeat_at, r.started_at) < now() - interval '10 minutes')
 ORDER BY r.created_at;

-- 5. What operators changed through the admin API (its audit rows) -------------------------------
SELECT a.created_at, w.slug AS workspace, a.text
  FROM ops.audit_events a JOIN ops.workspaces w ON w.id = a.workspace_id
 WHERE a.source = 'staff'
 ORDER BY a.created_at DESC
 LIMIT 50;
