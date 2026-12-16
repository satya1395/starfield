-- Has this stage actually done any work lately?
--
-- An expired trial stops every run without a single signal: the scheduler keeps firing and
-- advancing jobs.next_run_at, run creation is refused with a 402, and background loops swallow
-- 402s by design, so nothing is logged and QueuedRuns stays at 0. The API answers 200
-- throughout, so the uptime check passes.
--
-- A service that is up and doing nothing is the failure this catches. It asks one question: did a
-- scheduled run finish in the window, on a stage that has an enabled cron job to run?
select
  (select count(*) from jobs where enabled and cron is not null)                         as scheduled_jobs,
  (select count(*) from runs
     where created_at > now() - interval '26 hours'
       and status in ('succeeded', 'warning'))                                           as good_runs_26h,
  (select coalesce(to_char(max(created_at), 'YYYY-MM-DD HH24:MI'), 'never')
     from runs)                                                                          as last_run_at,
  (select coalesce(string_agg(distinct w.slug, ', '), '-')
     from workspaces w
     where coalesce((w.overrides->>'trialEndsAt')::timestamptz, w.trial_ends_at) < now()
       and coalesce(w.overrides->>'plan', w.plan::text) = 'trial')                       as expired_trials;
