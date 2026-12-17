# Jobs, scheduling, quality and alerts

This map covers the project → environment → job model, how jobs turn into runs (the in-process scheduler and the other trigger entry points), the project-level quality state (tests, sources, issues, models), the upgrade report, and alert evaluation and delivery. Read it before changing a job field, a schedule rule, an alert rule or channel, or anything a run writes after it finishes. The run lifecycle itself is in [runs.md](runs.md); GitHub triggers in [github.md](github.md); tenant scoping in [auth-and-tenancy.md](auth-and-tenancy.md).

## At a glance

```mermaid
flowchart LR
  P[Project and dbt line] --> E[Environment]
  C[Connection with secret ref] --> E
  E --> J[Job with trigger]
  EB[EventBridge Scheduler 1 min] --> L[tick Lambda in VPC]
  L --> T[POST /api/internal/scheduler/tick]
  J --> T
  J --> M[Run now, PR, merge]
  T --> R[createRun queued]
  M --> R
  R --> RN[Runner claims and builds]
  RN --> Q[tests and sources rows]
  RN --> G[models from manifest]
  RN --> F[Runner finish]
  F --> A[evaluateAlerts]
  A --> I[issues upsert]
  A --> D[deliver to channels]
  D --> AD[alert_deliveries and notifications]
```

## The model

**Project** ([`projects`](../../packages/db/src/schema.ts#L194))

- `dbtVersion` holds a dbt *line*, not a version; `asDbtLine`/`dbtVersionOf` from `@starfield/contracts` convert it (rules in [RELEASES.md](../RELEASES.md) rule 4).
- Three flags stop scheduled runs: `paused`, `archived` (set in `workspaceAdmin.ts`) and `schedulerPaused` (the `pause`/`resume` action in [`POST …/settings/actions`](../../apps/api/src/routes/projectSettings.ts#L605)).
- `timezone` is stored and shown, but the scheduler ignores it: every cron is UTC ([`dueAt`](../../apps/api/src/scheduler/cron.ts#L29)).

**Environment** ([`environments`](../../packages/db/src/schema.ts#L252))

- `kind` is `production | staging | ci | custom`; `set_production` in [`POST …/environments/actions`](../../apps/api/src/routes/projectSettings.ts#L350) moves the production kind to another environment.
- `schema` and `threads` go into the run's dbt profile.
- `contributesToLineage` decides whether a run's manifest is ingested; production must keep it on ([`assertLineageFlag`](../../apps/api/src/routes/projectSettings.ts#L69)).
- `database` and `role` are *copied* from the connection when the environment is saved, so later connection edits do not flow into them.
- Deleting a non-production environment hard-deletes its runs and jobs and writes an audit event.

**Job** ([`jobs`](../../packages/db/src/schema.ts#L300))

- `trigger` is `hourly | daily | weekly | cron | pr | merge` ([`jobTrigger`](../../packages/db/src/schema.ts#L49)); `cron` is null for `pr`/`merge` and ignored for `hourly` ([`cronOf`](../../apps/api/src/scheduler/cron.ts#L4)).
- The scheduler reads `enabled`, `nextRunAt`, `lastScheduledAt` and `schedulerArn` (non-null means "owned by EventBridge", which is not built; such jobs are skipped). `nextRunLabel` is a stored display string.
- `dbtVersion` is the upgrade-probe override (null = follow the project).
- `commands`, `generateDocs` and `defer` reach the run.
- `threads` and `timeout` reach the run: the job's threads replace the environment's, and the runner stops a run that passes its timeout. `notifyChannelIds` is stored and displayed only: alert delivery never reads it, only alert rules deliver.
- Run now may pick another environment than the job's own; the same checks as saving the job there apply (a pull-request job stays in CI, a probe on another dbt line never builds where lineage is recorded), and an unknown environment is a 404.
- The 30-day statistics count every run in the 30 days; the sparkline shows the last 30 runs.

**Connection** ([`connections`](../../packages/db/src/schema.ts#L162)), workspace-level

- The row holds typed non-secret `details` plus list columns from [`summaryColumns`](../../apps/api/src/lib/connections.ts#L33); `secretArn` is a reference (`SECRETS_PREFIX/<workspace-id>/connection-<uuid>`), never the value; [`replaceSecret`](../../apps/api/src/lib/secrets.ts) writes each credential change to a new reference and deletes the old one after commit.
- Created and edited in [`POST /api/workspaces/:workspace/connections`](../../apps/api/src/routes/workspaceAdmin.ts#L561) and [`PUT …/connections/:id`](../../apps/api/src/routes/workspaceAdmin.ts#L613). Both filter secrets with [`pickSecrets`](../../apps/api/src/lib/connections.ts#L63), which strips paste artefacts via [`unquote`](../../apps/api/src/lib/connections.ts#L89), and write them with [`storeSecret`](../../apps/api/src/lib/secrets.ts#L56).
- [`resolveSecret`](../../apps/api/src/lib/secrets.ts#L30): outside `NODE_ENV=production` secrets live in a JSON file (`RUNNER_SECRETS_FILE`, relative to the repo root); in production, in Secrets Manager with a five-minute per-process cache. `storeSecret` clears only the local cache, so another API task can serve the old value for up to five minutes.
- `sample://duckdb` and `local://duckdb` resolve to no secret. [`profileFor`](../../apps/api/src/lib/secrets.ts#L141) special-cases both and otherwise merges the secret into the details via [`profileFromDetails`](../../apps/api/src/lib/connections.ts#L107).

**Mappers** ([`routes/mappers.ts`](../../apps/api/src/routes/mappers.ts)) turn rows into contract shapes. [`toJobSummary`](../../apps/api/src/routes/mappers.ts#L121) resolves the effective dbt version (`override ?? projectLine`) and the "next" text; [`toConnectionSummary`](../../apps/api/src/routes/mappers.ts#L206) derives health from `lastTestStatus`.

### Job triggers (entry points only)

Every path ends in [`createRun`](../../apps/api/src/routes/runs.ts#L43), which enforces the trial with `assertCanRun` (402) and launches a runner after commit (see [runs.md](runs.md)).

| Trigger | Entry point |
| --- | --- |
| Schedule | [`enqueueDueJobs`](../../apps/api/src/scheduler/index.ts#L73) |
| Manual, job drawer | `run` in [`POST …/jobs/:jobId/actions`](../../apps/api/src/routes/jobs.ts#L451); `overridden` when commands differ |
| Manual, Home/Runs "Run now" | [`POST …/projects/:project/runs`](../../apps/api/src/routes/jobs.ts#L511) (defined in `jobs.ts`, not `runs.ts`) |
| One-off command from Tests, Sources, Model | [`queueCommand`](../../apps/api/src/routes/quality.ts#L176): picks the first job whose commands contain the match string, else the oldest job |
| Pull request, merge | [`buildPullRequest`](../../apps/api/src/webhooks/github.ts#L367), [`buildMerge`](../../apps/api/src/webhooks/github.ts#L321); details in [github.md](github.md) |
| Sample project | [`createRun` call in firstRun](../../apps/api/src/routes/firstRun.ts#L273) |

### dbt line per project and per job

1. **Pin.** The project line changes only through `save_general` in [`POST …/settings/actions`](../../apps/api/src/routes/projectSettings.ts#L625), with no check against existing job overrides.
2. **Override.** Job create/update call [`probeLineOf`](../../apps/api/src/routes/jobs.ts#L249): an override equal to the pin is stored as null; otherwise it is refused on an environment that contributes to lineage and on `pr` jobs. [`assertTriggerEnvironment`](../../apps/api/src/routes/jobs.ts#L275) separately keeps `pr` jobs in CI and everything else out of it.
3. **Resolution.** At claim, [`buildSpec`](../../apps/api/src/routes/runner.ts#L415) builds with `job.dbtVersion ?? project.dbtVersion` and records the exact version on `runs.dbt_version`.

## Flows

### Scheduler tick

1. **Start.** Two ways in, and exactly one of them runs per deployment.
   - **The stages: EventBridge Scheduler.** A schedule `starfield-<stage>-scheduler-tick` (`rate(1 minute)`, flexible time window off, no retries) invokes a small Lambda in the VPC app subnets, which POSTs [`/api/internal/scheduler/tick`](../../apps/api/src/routes/internal.ts#L29) over the Cloud Map name the runner already uses, with the generated `starfield/<stage>/scheduler-token` as a bearer token. The route verifies the token in constant time, calls `tick()` and answers `{ ran }` — `ran: false` means another API task held the lock, which is normal with two tasks. Nothing else is behind `/api/internal/*`: CloudFront does not forward it, and the ALB only answers requests carrying `x-origin-verify`. Where the schedule and the Lambda are defined: [infra-and-deploy.md](infra-and-deploy.md).
   - **A laptop: the in-process timer.** [`server.ts`](../../apps/api/src/server.ts#L22) calls [`startScheduler`](../../apps/api/src/scheduler/index.ts#L322) when [`schedulerInProcess`](../../apps/api/src/env.ts#L147) is true: `SCHEDULER=true` (the default) **and** `SCHEDULER_IN_PROCESS`, which defaults to on only for `STAGE=local` and which the api stack sets to `"false"` on every AWS stage. It ticks once at boot, then every 30 s (`TICK_MS`); a `busy` flag stops interval ticks overlapping each other (the boot tick is not covered by it). Tests set `SCHEDULER=false`.
   - **The cadence changed with the clock.** One minute is the finest rate EventBridge Scheduler offers, so a stage now ticks every 60 s, not 30 s: `LEASE_MS` (120 s) still spans two ticks, the 3-minute launch grace is untouched, and a cron job can fire up to 60 s after its minute. Setting `SCHEDULER_IN_PROCESS=true` on a stage is the rollback, and it must be paired with disabling the schedule or the stage ticks from both clocks.
2. **Lock.** [`tick`](../../apps/api/src/scheduler/index.ts#L69) takes `pg_try_advisory_lock(hashtext('starfield.scheduler'))` through [`withAdvisoryLock`](../../packages/db/src/index.ts#L57), which checks out **one** connection and holds it for the whole tick, then unlocks on that same connection (and destroys it if the unlock fails). It returns false when another API task holds the lock. Then, in order: enqueue, sweep lost runs, relaunch queued runs. The work is injectable (`tick(now, work)`), which is how [`lock.test.ts`](../../apps/api/src/scheduler/lock.test.ts) makes a tick fail mid-way.
3. **Scan.** [`enqueueDueJobs`](../../apps/api/src/scheduler/index.ts#L73) reads every enabled non-`pr`/`merge` job with its project on the system pool (all workspaces). Due time is `nextRunAt`, or if that is null the next fire after `lastScheduledAt` (or one minute ago).
4. **Advance, then create.** For a due job it first writes `nextRunAt = dueAt(cron, now)` and a new label, plus `lastScheduledAt = now` when the project can run, autocommitted. Only then, and only if the project is not paused, archived or scheduler-paused, it calls `createRun` inside `withTenant` with `kind: "scheduled"`. Advancing first is what prevents a second queue on the next tick. The cost: a paused project's fires are skipped, not deferred (and leave `lastScheduledAt` alone, which the run heartbeat relies on), and after downtime only one run is queued however many fires were missed.
5. **Failures.** Each job is fired inside its own `try` ([`enqueueJob`](../../apps/api/src/scheduler/index.ts#L96)): a 402 from `createRun` (trial spent) is logged as info and that fire skipped, any other error is logged as an error and the scan moves on to the next job, so the sweep and the relaunch still happen. Either way that job's fire is lost, because `nextRunAt` was already advanced.
6. **Labels.** A job that is not due gets its `nextRunAt`/label written only when either is missing. The label ("in 22 min") is never refreshed between fires, so it goes stale; `nextRunAt` is the truth.
7. **Lost runs.** [`sweepLostRuns`](../../apps/api/src/scheduler/index.ts#L150) finds `running` runs with `claimedAt` set and `heartbeatAt` older than `LEASE_MS` (120 s). [`closeLostRun`](../../apps/api/src/scheduler/index.ts#L166) fails running steps, skips pending ones, fails the run with "Runner lost contact", clears the run token, and calls `finalizeRun` (usage, alerts, GitHub check). It takes the run's row lock and asks again first, so a heartbeat or a finish that landed after the scan wins. It never requeues (dbt is not idempotent).
8. **Queued runs.** [`launchForQueued`](../../apps/api/src/scheduler/index.ts#L276) runs only when `RUNNER_LAUNCH=ecs`. For runs queued over 60 s, [`launchDecision`](../../apps/api/src/scheduler/index.ts#L231) says wait (3-minute grace since the last launch), launch, or give up after 3 attempts. Giving up ([`giveUpOnQueuedRun`](../../apps/api/src/scheduler/index.ts#L255), under the row lock and only while the run is still queued) calls `failUnstartableRun` with [`unclaimableReason`](../../apps/api/src/scheduler/index.ts#L241), which names the project's line even for a probe job. Launch attempts are recorded only for the oldest runs the launcher actually started. Operator view: [OPERATIONS.md](../OPERATIONS.md) "Runner".

### Quality, models and the upgrade report

Tests, sources, issues and models are **project-level**, with no per-environment copy. The read routes answer only for production ([`isProductionEnv`](../../apps/api/src/routes/quality.ts#L57)); other environments get an empty `scoped: false` payload.

1. **Tests and sources are written by the runner.** [`POST /api/runner/runs/:id/results`](../../apps/api/src/routes/runner.ts#L656) inserts `run_results`, then, only for an environment that contributes to lineage, upserts `tests` (status, failing rows, 14-char history) and `sources` (lag, last loaded, 24-char history, thresholds). dbt's `runtime error` for a source it could not read is stored as `error`. When the manifest arrives, [`describeTests`](../../apps/api/src/routes/runner.ts#L362) sets each test's model, file and `compiled_sql` from it.
2. **Issues are written by alert evaluation**, for every finished run that reaches it, whether or not rules exist (see Alerts, step 3).
3. **Models are written from the manifest.** The artifact upload calls [`ingestGraphArtifact`](../../apps/api/src/routes/runner.ts#L274), gated by [`runEnvironment`](../../apps/api/src/routes/runner.ts#L234). A contributing environment upserts into `models` via [`ingestManifest`](../../apps/api/src/lib/manifest.ts#L294); only production deletes nodes the manifest no longer has. At finish, [`recordLastBuilds`](../../apps/api/src/lib/finalizeRun.ts#L14) (called from `finalizeRun`) copies per-node outcomes onto the rows. A contributing staging environment therefore also shapes lineage. Full ingestion path: [runs.md](runs.md).
4. **Read-time vs stored.** Stored: test status/history, source `lagMinutes`, issue rows, model rows, `jobs.nextRunAt`. Computed on read: freshness state ([`freshnessOf`](../../apps/api/src/lib/freshness.ts#L22), shared with Home and the badges: `error` when the latest check failed, else `lagMinutes` vs `warnAfter`/`errorAfter`; lag does not age between freshness runs; `warnAfter`/`errorAfter` are each source's own rules from dbt's `sources.json`, saved on every result, so Home and dbt agree), flaky flag, issue `trend` from `occurrences` ([`trendOf`](../../apps/api/src/routes/quality.ts#L233); the stored `issues.trend` column is not read by the list), job sparkline and 30-day stats ([`jobHistory`](../../apps/api/src/routes/jobs.ts#L157), median not mean), weekly scheduled time ([`firesPerWeek`](../../apps/api/src/routes/jobs.ts#L195)), Home tiles ([`homeTiles`](../../apps/api/src/routes/projectSettings.ts#L106)) and badges.
5. **Test and source actions.** [`POST …/tests/actions`](../../apps/api/src/routes/quality.ts#L284) mutes (`tests.muted`) or queues `dbt test`. Suggested tests are only shown: coverage changes when a run's manifest has the test. [`POST …/sources/actions`](../../apps/api/src/routes/quality.ts#L444) snoozes for 24 h, edits thresholds or queues `dbt source freshness`. One-off commands go through [`queueCommand`](../../apps/api/src/routes/quality.ts#L176): an unknown `env` is an error, and [`jobForCommand`](../../apps/api/src/routes/quality.ts#L145) never picks a probe job for an environment that contributes to lineage. A test's SQL is `tests.compiled_sql`; its failing rows are not stored (dbt reports only how many), so [`…/tests/:test/rows`](../../apps/api/src/routes/quality.ts#L324) returns none and says why in `unavailable`. Issue actions ([`POST …/issues/actions`](../../apps/api/src/routes/quality.ts#L566)) set open, resolved or muted for 7 days.
6. **Lineage.** [`GET …/lineage`](../../apps/api/src/routes/models.ts#L147) returns every `models` row. Node colour is the worse of the build status and the test status: build status comes from the scoped environment's newest finished run ([`lastBuildRun`](../../apps/api/src/routes/models.ts#L62), by run number, any job), falling back to the model's last recorded build when that was in the same environment; test status is production-only ([`testsByModel`](../../apps/api/src/routes/models.ts#L90)). Edges come from `upstream` unique ids resolved on read.
7. **Model detail.** [`GET …/models/:model`](../../apps/api/src/routes/models.ts#L219) and its tabs read `run_results` joined to runs in the scoped environment, one row per run (the last step's result when a run executed the node twice). [`POST …/models/:model/run`](../../apps/api/src/routes/models.ts#L551) strips a selector to node names and graph operators, drops tokens starting with `-`, and goes through `queueCommand`.
8. **Upgrade report.** [`GET …/upgrade-report`](../../apps/api/src/routes/upgradeReport.ts#L154) is computed on read in five queries, with nothing stored. A probe is any job with `dbt_version` set. Each probe run in the window (1–90 days, at most 60 per job) is compared with the newest finished run that started before it in a production, contributing environment, of any job. It diffs failing models and test outcomes by unique id, using each node's last result in the run, plus deprecation log lines new to the probe after [`normalizeMessage`](../../apps/api/src/routes/upgradeReport.ts#L40). The verdict order is `probe_failed`, `no_baseline`, `differs`, `clean`. Rules: [RELEASES.md](../RELEASES.md) rule 4.

### Alerts

1. **Trigger.** [`scheduleAlertEvaluation`](../../apps/api/src/alerts/evaluate.ts#L73) is called from runner finish ([`POST /api/runner/runs/:id/finish`](../../apps/api/src/routes/runner.ts#L783)) and from [`failUnstartableRun`](../../apps/api/src/routes/runner.ts#L377). Nothing else calls it: not the lost-run sweep, the UI cancel path or the dev simulator. It defers with `afterCommit` + `setImmediate`, so the runner's request is answered first, and tracks the promise for [`drainAlertEvaluations`](../../apps/api/src/alerts/evaluate.ts#L93).
2. **Scope.** [`evaluateAlerts`](../../apps/api/src/alerts/evaluate.ts#L111) reads the run on the system pool, ignores queued/running runs, and runs [`evaluateFinishedRun`](../../apps/api/src/alerts/evaluate.ts#L129) inside `withTenant`. A foreign-key violation (the tenant was deleted mid-flight) is swallowed.
3. **Issues and events.** Only runs in an environment that `contributesToLineage` are evaluated; a CI or preview build opens, resolves and alerts on nothing (its pull request's check reports it). [`collectEvents`](../../apps/api/src/alerts/evaluate.ts#L370) runs before the "no rules" early return. Keys are `test:<name>`, `source:<name>` and `run:<job name>`. A failing test or stale source upserts its issue (under a row lock, so two runs reporting the same failure at once both count); a passing one resolves it, and a skipped one changes nothing. A failed run upserts `run:<job>` (kind Compilation if a node errored, else Warehouse); a succeeded or warning run resolves it. Reopening a resolved issue marks it regressed. A muted issue stays muted until `mutedUntil`: its occurrences are still counted, but no rule sends for it, whatever the rule's throttle. Snoozed sources still update their issue but emit no events. Events: `test_failed`, `source_stale`, `run_failed`, `issue_new`, `issue_regressed`, and `run_duration` for every non-cancelled run.
   - **Metric health.** Only when an enabled rule listens for `metric_health`, [`metricEvents`](../../apps/api/src/alerts/evaluate.ts#L305) asks [`metricHealthAcross`](../../apps/api/src/lib/metricState.ts#L217) for every metric's health in the run's environment just before the run and just after it, the same replay the Metrics page uses, but over finished runs only: a run still going could otherwise hide the change this one makes, and it is evaluated on its own when it finishes. A metric the run left unhealthy is an event if the run reported a result for a node it reads or a test on one; a run that touched none of its chain says nothing about it. Test warning is a warning; Failed test, Old data and Broken are errors. The event is `fresh` only when the run made the metric worse, so "once per issue" sends on the change. It opens no issue (health is never stored), so it cannot be muted; its subject is the metric name, its delivery key `metric:<env>:<name>`, and its link opens the metric's panel. A metric whose models left the graph reads no nodes and never fires.
4. **Match.** [`ruleMatches`](../../apps/api/src/alerts/evaluate.ts#L278) checks event, severity (`any` matches all), `jobs` (slug or name) and [`selectorMatches`](../../apps/api/src/alerts/evaluate.ts#L44), a case-insensitive glob anchored only at the start. `run_duration` also needs `durationMs > threshold` (unparseable thresholds mean 10 min).
5. **Throttle.** `once per 6h` / `once per day` compare against `rule.lastFiredAt`. `once per issue` fires only fresh (new or regressed) events; `run_duration` events are always fresh. At most one message per rule per run: the first event's title plus "(+N more)".
6. **Deliver.** Channels of a rule are attempted in parallel. Each outcome, success or failure, becomes an `alert_deliveries` row, plus one `notifications` row per recipient per channel ([`recipientsFor`](../../apps/api/src/alerts/evaluate.ts#L343): direct user grants plus workspace owners/admins; group grants are not included). `lastFiredAt` is updated even when every delivery failed; `runs.notified` is set if any outcome was recorded.
7. **Channels.** [`deliver`](../../apps/api/src/alerts/deliver.ts#L43) never throws, gives each delivery one 10 s deadline from name lookup to the end of the response (8 s of socket silence fails it sooner), and reads credentials from `channels.secretArn`. [`POST …/channels/:id/test`](../../apps/api/src/routes/quality.ts#L737) sends through the same function.
   - Slack: `webhookUrl` from the secret.
   - PagerDuty: `routingKey`, Events v2, `dedup_key` = `project:rule:issueKey`.
   - Webhook: `url` from the secret, else `channel.target`, with an optional `Bearer` token. No HMAC signature.
   - Email: sent to `channel.name` via SES when `EMAIL_FROM` is set; otherwise logged and counted as ok.
   - `github` and `teams`: return "not wired yet".
8. **Channel credentials.** [`POST /api/workspaces/:workspace/channels`](../../apps/api/src/routes/workspaceAdmin.ts#L1229) assigns `secretArn = <SECRETS_PREFIX>/<workspace-id>/channel-<uuid>` — the naming scheme connections use — and writes the one credential the kind needs there with [`replaceSecret`](../../apps/api/src/lib/secrets.ts): `webhookUrl` for Slack, `routingKey` for PagerDuty, `token` for a webhook ([`channelSecrets`](../../apps/api/src/lib/channels.ts#L44), which `unquote`s a pasted value). It arrives as `ChannelInput.secret`, is never echoed in a response, and `deliver` reads it back through [`resolveSecret`](../../apps/api/src/lib/secrets.ts#L30). Kinds that need no credential still get a reference, with nothing stored under it. Covered by [`routes/channels.test.ts`](../../apps/api/src/routes/channels.test.ts).

### Connection tests

[`queueConnectionTest`](../../apps/api/src/lib/connectionTests.ts#L16) inserts a queued `connection_tests` row, sets the connection to `testing` and launches a runner after commit. At claim, runners take tests before runs ([`claimConnectionTest`](../../apps/api/src/routes/runner.ts#L155), `dbt debug` against schema `starfield_test`). A profile that cannot be built fails the test on the spot. [`closeConnectionTest`](../../apps/api/src/routes/runner.ts#L561) writes the result back to both rows.

### Metrics and the dev simulator

- [`metric`](../../apps/api/src/lib/metrics.ts#L69) prints one CloudWatch EMF line (namespace `starfield`, dimension `Stage`). The three [`MetricName`](../../apps/api/src/lib/metrics.ts#L10)s drive deploy alarms; renaming one needs `infra/cdk/lib/api-stack.ts` in the same commit ([infra-and-deploy.md](infra-and-deploy.md)). The scheduler's give-up path counts as `RunCouldNotStart`, so a burst of unclaimable runs can trip a rollback.
- [`startRunSimulator`](../../apps/api/src/dev/simulator.ts#L172) runs only when `!isProd && RUN_SIMULATOR=true` ([`server.ts`](../../apps/api/src/server.ts#L21)). Every 450 ms its [`tick`](../../apps/api/src/dev/simulator.ts#L88) advances queued/running runs through canned logs and marks them succeeded. It uses the system pool, writes no `run_results`, sets no `claimedAt` (so the sweep ignores it) and triggers no alerts. Do not run it alongside a real runner.

## Invariants and gotchas

- **Tenant scope.** The scheduler's scans across workspaces use `getSystemDb()`; each job's `nextRunAt` is saved in its own tenant transaction before `createRun` opens another, so a refused run never undoes it. It wraps `createRun`, `closeLostRun` and `giveUpOnQueuedRun` in `withTenant`; keep new per-workspace writes inside such a scope ([auth-and-tenancy.md](auth-and-tenancy.md)).
- **Advisory lock on a pool.** `pg_try_advisory_lock` is session-scoped, so the lock lives on a connection, not on the pool. Take it only through [`withAdvisoryLock`](../../packages/db/src/index.ts#L57): lock and unlock issued as two `db.execute` calls used to land on different connections, leaving the lock held on the first one and every later tick doing nothing.
- **Probe guardrails.** `probeLineOf` runs on job create and update. "Run now" repeats it for another environment, `queueCommand` leaves probe jobs out, and `createRun` refuses any probe run in a contributing environment (a re-run of a job that became a probe, for example). Changing the project pin to equal a job override leaves that job listed as a probe.
- **Environment filter.** `?env=prod` on the Jobs and Home routes also includes the CI environment's jobs and runs.
- **No role guard on jobs.** No route in `jobs.ts` uses `requireProjectRole`, so any project member, viewer included, can create, edit, delete and run jobs. Quality and model mutations require developer.
- **Unique slugs.** Job slugs come from the name (`job_<name>`) and are unique per project; a duplicate name fails the insert. The job PUT never changes a slug.
- **Issue keys use the job name.** Renaming a job starts a new `run:` issue.
- **Channel secrets.** Created channels carry a reference from the start, but there is no edit route: replacing a credential means a new version on the secret itself (or a new channel), and `resolveSecret` caches for five minutes per API task. Removing a channel leaves its secret behind. A channel with an empty `secret_arn` cannot deliver; re-create it.
- **Stuck connection tests.** Nothing sweeps `connection_tests`. If no runner claims a test, the connection stays `testing` indefinitely.
- **Unused project action.** The project `delete` settings action is a no-op.

## Where to change things

- **Add an alert channel kind**: `channelKind` enum in [`schema.ts`](../../packages/db/src/schema.ts#L57) + migration → contracts channel types → a `case` in [`deliver`](../../apps/api/src/alerts/deliver.ts#L43) → its secret key and label in [`lib/channels.ts`](../../apps/api/src/lib/channels.ts#L11) → web Channels screen ([web-app.md](web-app.md)) → the table in [OPERATIONS.md](../OPERATIONS.md).
- **Add an alert event**: emit it in [`collectEvents`](../../apps/api/src/alerts/evaluate.ts#L370) (decide `issueKey` and `fresh`) → extra matching in [`ruleMatches`](../../apps/api/src/alerts/evaluate.ts#L278) if it needs a threshold → the rule event enum in `@starfield/contracts` (`AlertRuleInput`).
- **Add a job trigger or schedule shape**: `jobTrigger` enum + migration → [`cronOf`](../../apps/api/src/scheduler/cron.ts#L4) → `GITHUB_NEXT`/validation in [`jobs.ts`](../../apps/api/src/routes/jobs.ts#L265) → `toJobSummary.kind`/`next` in [`mappers.ts`](../../apps/api/src/routes/mappers.ts#L121) → `scheduleLabel` in `@starfield/fixtures` → [`cron.test.ts`](../../apps/api/src/scheduler/cron.test.ts).
- **Send a job field to the runner** (as `threads` and `timeout` are): [`buildSpec`](../../apps/api/src/routes/runner.ts#L415) → `RunSpec` in contracts → the Python runner ([runs.md](runs.md)).
- **Make quality state per environment**: add the scope column to `tests`/`sources`/`issues` → writes in [`POST …/results`](../../apps/api/src/routes/runner.ts#L656) and [`collectEvents`](../../apps/api/src/alerts/evaluate.ts#L370) → replace [`isProductionEnv`](../../apps/api/src/routes/quality.ts#L57) gating in `quality.ts`, `models.ts` and the Home route.
- **Change what counts as a baseline in the upgrade report**: query 3 and `baselineFor` in [`upgradeReport.ts`](../../apps/api/src/routes/upgradeReport.ts#L220) → [`upgradeReport.test.ts`](../../apps/api/src/routes/upgradeReport.test.ts).
- **Change lost-run or relaunch timing**: `LEASE_MS`/`TICK_MS` and `LAUNCH_GRACE_MS`/`MAX_LAUNCH_ATTEMPTS` in [`scheduler/index.ts`](../../apps/api/src/scheduler/index.ts#L17) → [`launch.test.ts`](../../apps/api/src/scheduler/launch.test.ts) → the numbers quoted in OPERATIONS.md "Runner". On a stage the real cadence is the schedule's `rate(1 minute)` in `infra/cdk/lib/api-stack.ts`, not `TICK_MS`; change both or the two disagree.

## Tests

Run with `pnpm --filter @starfield/api test` (vitest, one file at a time). Database tests need `TEST_DATABASE_URL`; without it they skip. [`test-setup.ts`](../../apps/api/src/test-setup.ts#L70) forces `SCHEDULER=false` and `RUNNER_LAUNCH=poll`, and drains alert evaluations after each test.

- [`scheduler/cron.test.ts`](../../apps/api/src/scheduler/cron.test.ts): trigger → cron mapping, UTC next fire, labels.
- [`scheduler/launch.test.ts`](../../apps/api/src/scheduler/launch.test.ts): `launchDecision` and `launchForQueued` in ECS mode with a fake launcher.
- [`routes/internal.test.ts`](../../apps/api/src/routes/internal.test.ts): the tick route — 401 without the shared token (and no work done), `{ ran: true }` with it, `{ ran: false }` while another session holds the advisory lock. The tick is replaced with one that takes the real lock and does no scheduler work ([`setTickForTests`](../../apps/api/src/routes/internal.ts#L24)).
- [`scheduler/lock.test.ts`](../../apps/api/src/scheduler/lock.test.ts): the tick lock — a tick that throws with the pool's connections busy still leaves the lock free, and a lock another session holds keeps the tick out.
- [`routes/channels.test.ts`](../../apps/api/src/routes/channels.test.ts): channel create stores its credential under `secret_arn` and never returns it; a Slack channel made that way delivers to the stored webhook URL (`fetch` stubbed).
- [`routes/dbtProbe.test.ts`](../../apps/api/src/routes/dbtProbe.test.ts): override guardrails, the lineage flag, the line used at claim, non-contributing ingestion, trigger/environment rules.
- [`routes/upgradeReport.test.ts`](../../apps/api/src/routes/upgradeReport.test.ts): nights, verdicts, deprecations, no-baseline.
- [`routes/models.test.ts`](../../apps/api/src/routes/models.test.ts): lineage and model detail from an ingested graph.
- [`routes/metrics.test.ts`](../../apps/api/src/routes/metrics.test.ts) "metric health alerts": a rule sends when a run leaves metrics Old data, "once per issue" stays quiet when the next run repeats it while "immediately" repeats, a run that reads none of the metrics' models sends nothing, a webhook gets the metric link and key in its usual payload, and a run still going does not hide a change.
- [`alerts/deliver.test.ts`](../../apps/api/src/alerts/deliver.test.ts): Slack and PagerDuty link to the message's URL with its own wording ("Open metric"), "Open run" by default, and PagerDuty's `dedup_key`.
- [`lib/connections.test.ts`](../../apps/api/src/lib/connections.test.ts), [`lib/metrics.test.ts`](../../apps/api/src/lib/metrics.test.ts): secret cleaning, profile building, EMF format.
- [`routes/runLifecycle.test.ts`](../../apps/api/src/routes/runLifecycle.test.ts): sweep races, the Tests, Sources and Models screens after real results, and which job a one-off command uses.
- Not covered by any test: `enqueueDueJobs`, `evaluate.ts` (issues, matching, throttling), the rest of `deliver.ts` (PagerDuty, webhook, email), most quality actions, job CRUD routes, connection tests.
