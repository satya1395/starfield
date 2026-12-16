-- Has this stage actually done any work lately?
--
-- An expired trial stops every run without a single signal: the scheduler keeps firing and
-- advancing jobs.next_run_at, run creation is refused with a 402, and background loops swallow
-- 402s by design, so nothing is logged and QueuedRuns stays at 0. The API answers 200
-- throughout, so the uptime check passes.
--
-- A service that is up and doing nothing is the failure this catches. It reads the scheduler's own
-- record of each job rather than the job's cron text, so any schedule croner accepts is judged by
-- when it really fires (`0 6 * * 0-6` and `0 6 * * *` alike):
--   - jobs.last_scheduled_at is when the scheduler last fired the job to start a run (a fire
--     skipped while the project was paused does not set it, so resuming raises no alarm). A job
--     fired in the last 26 hours must have a successful scheduled run in that window; a weekly
--     job that last fired days ago expects nothing yet.
--   - jobs.next_run_at more than an hour in the past means the scheduler is not firing at all.
-- Manual, CI and merge runs do not count: they would hide a scheduler that has stopped. Jobs in a
-- paused or archived project are left out (the scheduler advances them but starts no run), and so
-- are jobs owned by an EventBridge schedule of their own (`scheduler_arn`).
with watched as (
  select j.id, j.last_scheduled_at, j.next_run_at
  from jobs j
  join projects p on p.id = j.project_id
  where j.enabled
    and j.trigger in ('hourly', 'daily', 'weekly', 'cron')
    and j.scheduler_arn is null
    and not p.paused and not p.archived and not p.scheduler_paused
),
fired as (
  select id from watched where last_scheduled_at > now() - interval '26 hours'
)
select
  (select count(*) from fired)                                                           as fired_jobs_26h,
  (select count(*) from runs
     where created_at > now() - interval '26 hours'
       and kind = 'scheduled'
       and job_id in (select id from fired)
       and status in ('succeeded', 'warning'))                                           as good_runs_26h,
  (select count(*) from watched where next_run_at < now() - interval '1 hour')           as overdue_jobs,
  (select coalesce(to_char(max(created_at), 'YYYY-MM-DD HH24:MI'), 'never')
     from runs where kind = 'scheduled')                                                 as last_run_at,
  (select coalesce(string_agg(distinct w.slug, ', '), '-')
     from workspaces w
     where coalesce((w.overrides->>'trialEndsAt')::timestamptz, w.trial_ends_at) < now()
       and coalesce(w.overrides->>'plan', w.plan::text) = 'trial')                       as expired_trials;
