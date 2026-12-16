-- Has this stage actually done any work lately?
--
-- An expired trial stops every run without a single signal: the scheduler keeps firing and
-- advancing jobs.next_run_at, run creation is refused with a 402, and background loops swallow
-- 402s by design, so nothing is logged and QueuedRuns stays at 0. The API answers 200
-- throughout, so the uptime check passes.
--
-- A service that is up and doing nothing is the failure this catches. It asks one question: did
-- a job that is due at least once a day get a successful scheduled run in the last 26 hours?
--
-- "At least once a day" follows the scheduler's own rules (cronOf in apps/api/src/scheduler/cron.ts):
-- hourly and daily jobs, with or without their own expression, and custom expressions whose
-- day-of-month, month and day-of-week fields are all `*`. Weekly jobs and other less frequent
-- schedules are not expected in a 26-hour window, so they neither alarm nor count. Manual, CI and
-- merge runs do not count either: they would hide a scheduler that has stopped.
with daily_jobs as (
  select id from jobs
  where enabled
    and (trigger in ('hourly', 'daily')
      or (trigger = 'cron' and cron ~ '^\S+\s+\S+\s+\*\s+\*\s+\*\s*$'))
)
select
  (select count(*) from daily_jobs)                                                      as scheduled_jobs,
  (select count(*) from runs
     where created_at > now() - interval '26 hours'
       and kind = 'scheduled'
       and job_id in (select id from daily_jobs)
       and status in ('succeeded', 'warning'))                                           as good_runs_26h,
  (select coalesce(to_char(max(created_at), 'YYYY-MM-DD HH24:MI'), 'never')
     from runs where kind = 'scheduled')                                                 as last_run_at,
  (select coalesce(string_agg(distinct w.slug, ', '), '-')
     from workspaces w
     where coalesce((w.overrides->>'trialEndsAt')::timestamptz, w.trial_ends_at) < now()
       and coalesce(w.overrides->>'plan', w.plan::text) = 'trial')                       as expired_trials;
