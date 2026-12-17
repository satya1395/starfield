# Runs: from trigger to result

How a run goes from a trigger to a finished row with logs, results and artifacts: queueing, runner launch, claim, the
runner protocol, dbt execution, finishing, the lost-run sweep and billing. Read it before changing `apps/runner`,
`apps/api/src/routes/runner.ts`, `createRun`, or what the Runs and Run detail pages read. Why it is built this way:
[ARCHITECTURE.md](../ARCHITECTURE.md); runner auth: [SECURITY.md](../SECURITY.md#runner-authentication).

## At a glance

```mermaid
sequenceDiagram
    participant T as Trigger
    participant C as createRun
    participant L as launcher
    participant M as runner __main__
    participant R as routes/runner.ts
    participant X as executor
    participant S as scheduler tick
    T->>C: Run now, cron, PR, merge, sample
    C->>C: insert queued run and run_steps
    C-->>L: afterCommit launchRunners
    L->>M: ECS RunTask, one-shot task
    M->>R: POST claim with shared token
    R-->>M: RunSpec with per-run token
    M->>X: execute spec
    loop each step
        X->>R: PATCH step, POST logs
        X->>R: POST results, POST artifacts
    end
    X-->>R: heartbeat every 5 s, cancel flag back
    X->>R: POST finish, token revoked
    R->>R: finalizeRun: check, last builds, usage, alerts
    S->>R: fail lost runs, relaunch or give up on queued
```

A re-run does not restart any of this: it goes back to the top as a *new* queued run (step 16).

## Step by step

1. **Trigger.** Every path that starts work calls [`createRun`](../../apps/api/src/routes/runs.ts#L44): Run now
   ([`POST runs`](../../apps/api/src/routes/jobs.ts#L511)), a job's run action
   ([`POST jobs actions`](../../apps/api/src/routes/jobs.ts#L451)),
   [`enqueueDueJobs`](../../apps/api/src/scheduler/index.ts#L73),
   [`buildPullRequest`](../../apps/api/src/webhooks/github.ts#L367) and
   [`buildMerge`](../../apps/api/src/webhooks/github.ts#L321),
   [`queueCommand`](../../apps/api/src/routes/quality.ts#L176) (quality screens), and
   [`POST sample-project`](../../apps/api/src/routes/firstRun.ts#L147). Internals:
   [jobs-scheduling-alerts.md](jobs-scheduling-alerts.md), [github.md](github.md).
2. **Queue.** [`assertCanRun`](../../apps/api/src/lib/plan.ts#L121) refuses with 402 for an expired or spent trial
   (scheduler and webhooks catch it and skip). The run gets `max(number)+1` per project (first is 4801) and
   `status=queued`. The step plan is: `Clone repository` or `Copy sample project` with `command=null`, `dbt deps`,
   `dbt seed`, one step per command, and `dbt docs generate` when `job.generateDocs`. The runner treats `command=null`
   as "prepare the workspace".
3. **Launch.** [`launchRunners`](../../apps/api/src/lib/launcher.ts#L10) is registered with
   [`afterCommit`](../../apps/api/src/db.ts#L79) so no task can look for an uncommitted run. `RUNNER_LAUNCH=poll`
   (default) does nothing; `pnpm dev:runner` polls. `ecs` starts `min(wanted, RUNNER_MAX_CONCURRENT - running)` Fargate
   tasks. Tasks are not bound to a run: each claims the oldest match. Errors are logged, never thrown.
4. **Claim.** The container's [`main`](../../apps/runner/starfield_runner/__main__.py#L15) runs `--once`, advertising
   [`adapters`](../../apps/runner/starfield_runner/dbt_lines.py#L30) (union over installed lines) to
   [`POST claim`](../../apps/api/src/routes/runner.ts#L484) with the shared token
   ([`requireRunner`](../../apps/api/src/routes/runner.ts#L57)).
   [`runnerProtocol`](../../apps/api/src/routes/runner.ts#L72) answers 426 for an unsupported `X-Runner-Protocol`.
   Queued connection tests go first ([`claimConnectionTest`](../../apps/api/src/routes/runner.ts#L155)). Then one
   `UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED)` moves the oldest queued run whose lowercased connection type
   is advertised to `running` and sets `claimed_at`, `heartbeat_at`, `runner_id`, `runner_protocol`. Sample runs need
   protocol ≥ [`RUNNER_PROTOCOL_SAMPLE`](../../packages/contracts/src/index.ts#L2744). A run waits while another
   run of the same pull request is ahead of it ([`waitsForPullRequest`](../../apps/api/src/lib/runQueue.ts#L11)), since
   both build one schema; the relaunch sweep skips it too. Claim uses the system pool,
   outside any tenant scope.
5. **Build the spec.** [`buildSpec`](../../apps/api/src/routes/runner.ts#L425) loads the run's rows, refuses a project
   removed from its GitHub installation, mints a clone token ([`cloneToken`](../../apps/api/src/lib/github.ts#L223)),
   resolves the profile ([`profileFor`](../../apps/api/src/lib/secrets.ts#L141)) and the dbt line
   (`job.dbtVersion ?? project.dbtVersion`, [`asDbtLine`](../../packages/contracts/src/index.ts#L44)). Only then does it
   write `started_at`, `runner_token_hash`, `runner_token_expires_at` (24 h) and `dbt_version`, call
   [`startCheck`](../../apps/api/src/lib/checkRuns.ts#L102) and return
   [`RunSpec`](../../packages/contracts/src/index.ts#L2752). On any throw,
   [`failUnstartableRun`](../../apps/api/src/routes/runner.ts#L387) fails the run (`Could not start: …`, metric
   `RunCouldNotStart`) and the loop tries the next queued run, at most 5 per request, then 204.
6. **Switch to the run token.** [`ApiClient.for_work`](../../apps/runner/starfield_runner/api.py#L30) sends
   `spec.runToken`. [`requireRunToken`](../../apps/api/src/routes/runner.ts#L102) guards `/api/runner/runs/:id/*`: it
   reads the run on the system pool, checks hash and expiry, and runs the handler inside
   [`withTenant`](../../apps/api/src/db.ts#L49) (one RLS-fenced transaction). The client retries 5xx and network errors
   on [`RETRY_DELAYS`](../../apps/runner/starfield_runner/api.py#L16); 4xx raises at once.
7. **Execute steps.** [`execute`](../../apps/runner/starfield_runner/executor.py#L409) starts
   [`_heartbeat_loop`](../../apps/runner/starfield_runner/executor.py#L162) (5 s) and PATCHes each step to `run`
   ([`steps/:index`](../../apps/api/src/routes/runner.ts#L575) also recomputes `runs.progress_*`/`result` and bumps
   `heartbeat_at`). After a failed step, later steps are reported `skip` without running.
8. **Prepare the workspace.** [`prepare_workspace`](../../apps/runner/starfield_runner/executor.py#L188) recreates
   `RUNNER_WORKDIR/run-<number>`, then copies the baked sample, copies a `RUNNER_LOCAL_REPOS` checkout, or runs
   `git clone --depth 1` with the spec's installation token (else `GITHUB_TOKEN`); `ci`/`merge` runs then check out
   `repo.sha`. Git output goes through [`redact_secrets`](../../apps/runner/starfield_runner/executor.py#L87); a failure
   becomes one ERROR line from [`git_failure_reason`](../../apps/runner/starfield_runner/executor.py#L64) raised as
   [`StepError`](../../apps/runner/starfield_runner/executor.py#L32).
   [`_write_profile`](../../apps/runner/starfield_runner/executor.py#L260) writes `profiles.yml` under the profile name
   in `dbt_project.yml`; [`_fetch_defer_state`](../../apps/runner/starfield_runner/executor.py#L220) downloads the
   production manifest from [`defer-manifest`](../../apps/api/src/routes/runner.ts#L549) for deferred jobs.
9. **Run dbt.** [`run_dbt`](../../apps/runner/starfield_runner/executor.py#L334) rejects commands not starting with
   `dbt`, uses [`dbt_binary`](../../apps/runner/starfield_runner/dbt_lines.py#L45) (`/opt/dbt/<line>/bin/dbt`, then
   `/opt/dbt/default`, then PATH) and appends `--log-format json --target <env slug>`, plus `--threads` for
   node-executing subcommands. [`_without_state_flags`](../../apps/runner/starfield_runner/executor.py#L232) strips
   `--state`/`--defer` selectors when no production manifest exists. The image builds one venv per line of
   [`dbt-versions.json`](../../packages/contracts/dbt-versions.json) with
   [`install-dbt-lines.py main`](../../apps/runner/install-dbt-lines.py#L17), which also writes
   `/opt/dbt/versions.json`.
10. **Stream logs.** [`parse_line`](../../apps/runner/starfield_runner/dbt_log.py#L39) drops debug events, maps levels,
    flags `hl` and `routine` lines; batches flush every 50 lines or 0.3 s to
    [`POST logs`](../../apps/api/src/routes/runner.ts#L619), which numbers `n` per (run, step) from `max(n)` and groups
    consecutive routine lines into one `collapse_group`.
11. **Results and artifacts.** After every dbt step, pass or fail,
    [`report_results`](../../apps/runner/starfield_runner/executor.py#L399) posts
    [`load_run_results`](../../apps/runner/starfield_runner/results.py#L14) +
    [`load_sources`](../../apps/runner/starfield_runner/results.py#L52) to
    [`POST results`](../../apps/api/src/routes/runner.ts#L656) (skipped for `dbt docs …`), which inserts `run_results`
    and updates project `tests` (by name) and `sources`.
    [`upload_artifacts`](../../apps/runner/starfield_runner/executor.py#L383) then posts each existing `target/` file to
    [`POST artifacts`](../../apps/api/src/routes/runner.ts#L748):
    [`artifactStore`](../../apps/api/src/lib/artifacts.ts#L98) (S3 if `ARTIFACTS_BUCKET`, else `ARTIFACTS_DIR`) at
    [`artifactKey`](../../apps/api/src/lib/artifacts.ts#L106) `<workspaceId>/<runId>/<name>`, upserted on (run_id, name).
    `semantic_manifest.json` (dbt's metric definitions) is only stored; `metric_sql` compiles from it later, with the
    tables and their models that parsing the run's `manifest.json` leaves in `artifacts.tables`.
    `manifest.json`/`catalog.json` go through [`ingestGraphArtifact`](../../apps/api/src/routes/runner.ts#L272) →
    [`parseManifest`](../../apps/api/src/lib/manifest.ts#L157) →
    [`ingestManifest`](../../apps/api/src/lib/manifest.ts#L294) when the environment `contributes_to_lineage`; only
    production deletes model rows ([`runEnvironment`](../../apps/api/src/routes/runner.ts#L234)). The same
    manifest's semantic layer goes through [`parseMetrics`](../../apps/api/src/lib/metricLayer.ts#L101) →
    [`ingestMetrics`](../../apps/api/src/lib/metricLayer.ts#L225) into `metrics`, under the same rules. A metric's
    health is not stored: [`lib/metricReads.ts`](../../apps/api/src/lib/metricReads.ts#L1), used by the Metrics routes and the MCP server, works it out on each read
    with [`metricHealth`](../../apps/api/src/lib/metricLayer.ts#L357), from the scoped environment's latest
    `run_results` for the models it is built on, everything upstream of them, and the tests on them, read through
    [`environmentState`](../../apps/api/src/lib/metricState.ts#L135). Its 14-run history replays the same results run
    by run, starting from the state before the first of those runs. Alert evaluation reads health the same way
    ([`metricHealthAcross`](../../apps/api/src/lib/metricState.ts#L217), see
    [jobs-scheduling-alerts.md](jobs-scheduling-alerts.md)).
12. **Outcome and cancel.** A non-zero exit fails the step with a
    [`describe`](../../apps/runner/starfield_runner/results.py#L134) sub line; run totals use
    [`merge_steps`](../../apps/runner/starfield_runner/results.py#L124) so a node built twice counts once. Status is
    `failed` if a step failed (or an error escaped a step, such as the API out of retries), `warning` if a test or a
    source warned (counted on the merged nodes), else `succeeded`. A step reports only the `target/` files its own
    command wrote ([`written_since`](../../apps/runner/starfield_runner/executor.py#L378)), so `dbt debug` after a build
    does not report the build's results again. Cancel
    ([`POST actions`](../../apps/api/src/routes/runs.ts#L824)) on a claimed run only sets `cancel_requested`; the
    heartbeat returns it, and a watcher thread on every child process (dbt and git) sends SIGINT, then kills after
    20 s, whether or not the child is printing. The run finishes `cancelled`. A step that fails for any reason also
    stops its child before the run finishes. An unclaimed run is
    closed by the web route itself, through `finalizeRun` like every other close.
13. **Finish.** In `finally` the executor uploads `logs.txt`
    ([`render_text`](../../apps/runner/starfield_runner/dbt_log.py#L59)), calls
    [`POST finish`](../../apps/api/src/routes/runner.ts#L783) and deletes the workdir. The API writes the terminal
    columns and `duration_ms` from `started_at`, clears the token, marks `run` steps `cancel` and `pending` steps `skip`
    on non-success, then hands off to [`finalizeRun`](../../apps/api/src/lib/finalizeRun.ts#L73) — the one place a
    terminal run is wrapped up, whichever path got it there. It calls
    [`completeCheck`](../../apps/api/src/lib/checkRuns.ts#L94),
    [`recordLastBuilds`](../../apps/api/src/lib/finalizeRun.ts#L15) (`models.last_*`, lineage environments only, and
    only when the run recorded build results), [`recordRunUsage`](../../apps/api/src/lib/plan.ts#L199) and
    [`scheduleAlertEvaluation`](../../apps/api/src/alerts/evaluate.ts#L73) (after commit). Its other callers are
    [`failUnstartableRun`](../../apps/api/src/routes/runner.ts#L387) (with `couldNotStart`, and `durationMs: null` so
    nothing is billed), [`closeLostRun`](../../apps/api/src/scheduler/index.ts#L166) and the cancel of an unclaimed run
    in [`runs.ts`](../../apps/api/src/routes/runs.ts#L927).
14. **Sweep.** [`tick`](../../apps/api/src/scheduler/index.ts#L69) (30 s, advisory lock) runs
    [`sweepLostRuns`](../../apps/api/src/scheduler/index.ts#L150): a `running` run with `claimed_at` set and
    `heartbeat_at` older than [`LEASE_MS`](../../apps/api/src/scheduler/index.ts#L19) (2 min) is failed by
    [`closeLostRun`](../../apps/api/src/scheduler/index.ts#L166) (`Runner lost contact`, token cleared, then
    `finalizeRun`: check, last builds, usage, alerts), never requeued. In ECS mode [`launchForQueued`](../../apps/api/src/scheduler/index.ts#L276)
    relaunches for runs queued over a minute per [`launchDecision`](../../apps/api/src/scheduler/index.ts#L231): wait 3
    min after a launch, at most 3 launches, then `failUnstartableRun` naming the adapter and dbt version nobody offered.
15. **Read.** [`RunsPage`](../../apps/web/src/features/runs/RunsPage.tsx#L37) uses
    [`runsQuery`](../../apps/web/src/lib/api/queries.ts#L288) and
    [`useActiveRuns`](../../apps/web/src/lib/api/queries.ts#L438) (2 s poll while anything runs).
    [`RunDetailPage`](../../apps/web/src/features/runs/RunDetailPage.tsx#L64) loads
    [`runDetailQuery`](../../apps/web/src/lib/api/queries.ts#L299), polls
    [`useRunStatus`](../../apps/web/src/lib/api/queries.ts#L317) at 1 s and refetches everything on the terminal
    transition, and tails [`stepLogsQuery`](../../apps/web/src/lib/api/queries.ts#L346) with a `since` cursor at 700 ms.
    The failure banner body is the failed step's last ERROR line, else its `sub`, else `runs.result`. Tabs read
    `run_results`; downloads go through [`streamArtifact`](../../apps/api/src/routes/runner.ts#L1112). The Sources tab
    shows dbt's own freshness age (`run_results.freshness_minutes`), falling back to `max_loaded_at` and then to the
    status plus when the check ran. See [web-app.md](web-app.md).
16. **Re-run.** [`POST actions`](../../apps/api/src/routes/runs.ts#L836) with `rerun_all`, `rerun_from_failure` or
    `rerun_failed_tests` calls `createRun` for a **new queued run** on the same job and environment, carrying the
    original's `git_sha`/`git_message`/`pr_number` (and its `kind` for `ci`/`merge`, so the same commit is checked out;
    anything else is re-run as `manual`), `retries + 1`, and `rerun_of_run_id` pointing at the original, which is never
    written to again. `trigger` reads `Re-run of #<n> · <initials>`. `rerun_from_failure` re-runs the job commands from
    the failed step onward and `rerun_failed_tests` only the `dbt test` ones, which marks the new run `overridden` when
    that is fewer commands than the job has. The response is
    [`RunActionResult`](../../packages/contracts/src/index.ts#L779) — `{ ok, runId }` — and
    [`RunDetailPage`](../../apps/web/src/features/runs/RunDetailPage.tsx#L64) navigates to `runId`. From there the run
    is an ordinary queued run: launched, claimed and billed like any other.

## State and data

```mermaid
stateDiagram-v2
    [*] --> queued: createRun
    queued --> running: claim
    queued --> cancelled: cancel before claim
    queued --> failed: launch cap reached
    running --> failed: spec build fails
    running --> succeeded: finish
    running --> warning: finish
    running --> failed: finish or lost sweep
    running --> cancelled: finish after cancel request
    failed --> [*]: re-run creates a new queued run
```

Terminal is terminal: a re-run action inserts a *new* run with `rerun_of_run_id` set and leaves the old row alone.
Steps: `pending → run → pass | fail | cancel`, or `pending → skip`.

| Writer | Writes |
|---|---|
| `createRun` | `runs` (queued, number, kind, trigger, commands, git_sha, pr_number, rerun_of_run_id), `run_steps` pending |
| claim | `runs.status/claimed_at/heartbeat_at/runner_id/runner_protocol`; same on `connection_tests` |
| `buildSpec` | `runs.started_at/result/progress_*/runner_token_hash/runner_token_expires_at/dbt_version` |
| steps, logs | `run_steps`, `run_logs`, `runs.progress_*/result/heartbeat_at` |
| heartbeat | `runs.heartbeat_at` |
| results | `run_results`, `tests`, `sources` |
| artifacts | `artifacts`, `runs.artifacts_prefix`, `models` (manifest ingestion) |
| finish | `runs` terminal columns and token, `run_steps`, then `finalizeRun` |
| sweep | `runs` failed and token, `run_steps`, `runs.launch_attempts/last_launched_at`, then `finalizeRun` |
| `finalizeRun` | GitHub check run, `models.last_*`, `usage_records`, alert evaluation (after commit) |

| Defined in | Symbols |
|---|---|
| Tables | [`runs`](../../packages/db/src/schema.ts#L343), [`runSteps`](../../packages/db/src/schema.ts#L418), [`runLogs`](../../packages/db/src/schema.ts#L439), [`runResults`](../../packages/db/src/schema.ts#L987), [`artifacts`](../../packages/db/src/schema.ts#L1012), [`usageRecords`](../../packages/db/src/schema.ts#L1039), [`connectionTests`](../../packages/db/src/schema.ts#L1057) |
| Wire types | [`RunnerClaimRequest`](../../packages/contracts/src/index.ts#L2746), [`RunSpec`](../../packages/contracts/src/index.ts#L2752), [`RunnerStepUpdate`](../../packages/contracts/src/index.ts#L2813), [`RunnerLogBatch`](../../packages/contracts/src/index.ts#L2822), [`RunnerResultsBatch`](../../packages/contracts/src/index.ts#L2836), [`RunnerFinish`](../../packages/contracts/src/index.ts#L2868), [`RunnerHeartbeat`](../../packages/contracts/src/index.ts#L2886), [`ConnectionTestSpec`](../../packages/contracts/src/index.ts#L2875) |
| Protocol versions | [`RUNNER_PROTOCOLS`](../../packages/contracts/src/index.ts#L2741) (API serves), [`PROTOCOL`](../../apps/runner/starfield_runner/api.py#L12) (runner sends); history in [SECURITY.md](../SECURITY.md#runner-protocol-versions-served) |

**Sample project.** `POST sample-project` creates a `sample=true` project, a DuckDB connection with
`secret_arn = sample://duckdb` and a `sample_build` job, then calls `createRun`. `profileFor` returns a DuckDB profile
without a path; the executor copies `Config.sample_dir` (`/examples/acme-analytics-dbt` in the image) and
[`sample_profile`](../../apps/runner/starfield_runner/executor.py#L125) puts the database at `<workdir>/sample.duckdb`,
deleted with the workdir. It bills minutes like any run.

## Invariants and gotchas

- **Protocol changes are additive.** New `RunSpec` fields get defaults; the API serves the current and previous
  protocol; `PROTOCOL` and `RUNNER_PROTOCOLS` move together; refusals happen at claim only
  ([RELEASES.md](../RELEASES.md) rule 1).
- **Only claim takes the shared token.** New per-run endpoints belong under `/api/runner/runs/:id/*` so
  `requireRunToken` and the tenant transaction cover them. A throw rolls back the handler's database writes, not an S3
  put already made.
- **The token hash is written last in `buildSpec`.** Put new fallible work before that `runs` update, so a run that
  cannot start never holds a valid token.
- **Heartbeats are the lease.** Heartbeat, step PATCH and log POST bump `heartbeat_at`; results and artifacts do not.
  Silence over 2 min fails a healthy run.
- **Retried POSTs are not idempotent.** If `logs` or `results` landed but the response was lost, the retry inserts
  duplicates; neither table has a unique key for it.
- **A run row is never re-run in place.** A re-run is a new queued run through `createRun`; the original keeps its
  status, result, steps, logs and usage for good. Anything that wants "how did this work go over time" follows
  `rerun_of_run_id`, not `runs.retries`. The re-run is billed like any other run, because it is one.
- **One close path.** Every terminal transition ends in `finalizeRun`; a new finishing side effect belongs there and
  nowhere else. `durationMs` decides billing: pass `null` when no compute was used (a run that could not start), never
  `0`, or the run is billed a minute it never spent.
- **`dbt docs generate` is not a results step.** It reports no results and uploads no `run_results.json`
  (`upload_artifacts(step, with_run_results=False)`), so the stored artifact stays the build's. Its `catalog.json` and
  `manifest.json` still go up.
- **Source freshness lives on `run_results`.** The runner's `freshnessMinutes`/`maxLoadedAt` are stored per node as
  well as rolled into `sources`. `run_results.rows` is null for a source and always was — do not read it as an age.
- **Secret project env vars are resolved at claim.** A secret variable's row holds a secret reference;
  `buildSpec` resolves it into `envVars` in the spec, which goes to the one runner that claimed the run and is never
  stored, and lists its key in `secretEnvKeys`. The runner masks those values, the profile's credentials, the clone
  token and credentials in any URL in every log line it stores ([`mask`](../../apps/runner/starfield_runner/executor.py#L119)),
  because dbt prints what a macro logs. A reference with no value fails the claim, the same way a connection without credentials does.
- **A job's `threads` and `timeout` win over the environment's.** `timeoutSeconds` (parsed from text such as
  `45 min`) goes in the spec; the runner stops dbt at it like a cancel, but the run ends `failed`, "timed out after N
  min".
- **Run numbers are allocated under a lock on the project row** (`createRun`), so two runs started at once get
  consecutive numbers instead of colliding on the unique index.
- **A runner's writes hold a key-share lock on the run row; `finish` takes the full lock.** Finish waits for writes
  already in flight, and a write that arrives after it sees the cleared token and gets 401. Heartbeats are not blocked.
- **Graph artifacts are parsed only up to 200 MB,** and parsed inside a savepoint: a manifest that fails to ingest
  rolls back only its own rows, never the artifact record. In production, uploads stream to S3 as a multipart upload.
- **A skipped test did not run.** Its result neither passes it nor resolves its issue.
- **`repo.sha` is sent only for `ci`/`merge` runs with a 40-char SHA;** anything else builds the branch head.

## Where to change things

- **Give the runner a new input**: `RunSpec` (with a default) in `packages/contracts/src/index.ts` → `buildSpec` in
  `apps/api/src/routes/runner.ts` → `apps/runner/starfield_runner/executor.py` → protocol bump only if old runners must
  be refused (`RUNNER_PROTOCOLS`, `api.py`, SECURITY.md table).
- **Change the step plan**: `plan` in `createRun` (`apps/api/src/routes/runs.ts`) → `execute` if the step is not a `dbt`
  command → banner and `failedStepName` in `runs.ts` → name matching in `apps/api/src/dev/simulator.ts`.
- **Add or bump a dbt line or adapter**: `packages/contracts/dbt-versions.json` → `DbtLine` in
  `packages/contracts/src/index.ts` → `apps/runner/pyproject.toml` dev pins if the default moves → new runner image →
  [RELEASES.md](../RELEASES.md) rule 4, [infra-and-deploy.md](infra-and-deploy.md).
- **Store a new per-node result field**: `results.py` → `RunnerResultsBatch` → `run_results` in
  `packages/db/src/schema.ts` plus migration → results handler in `runner.ts` → tab route and contract in `runs.ts`.
- **Tune lost or stuck run handling**: `LEASE_MS`, `closeLostRun`, `launchDecision` in `apps/api/src/scheduler/index.ts`
  → `_heartbeat_loop` interval → `launch.test.ts`.
- **Add a side effect when a run finishes**: `finalizeRun` in `apps/api/src/lib/finalizeRun.ts` only — every path calls
  it → `runs.test.ts`. Do not add it to the `finish` handler.
- **Upload a new artifact**: `ARTIFACT_NAMES` in `executor.py` → description map in the artifacts route in `runs.ts` →
  buffering in the artifacts handler if the API must parse it.

## Tests

- [`runner.test.ts`](../../apps/api/src/routes/runner.test.ts): bad token, 426 protocol refusal, trigger → claim →
  steps, logs, results, artifact → finish → read back, clone-failure banner. Needs `TEST_DATABASE_URL`
  ([`test-setup.ts`](../../apps/api/src/test-setup.ts) points `DATABASE_URL` at it, sets `RUNNER_LAUNCH=poll`,
  `SCHEDULER=false`); skips without one. Never aim it at a live stage: it claims queued runs.
- [`launch.test.ts`](../../apps/api/src/scheduler/launch.test.ts): `launchDecision`, plus the ECS queued sweep with a
  stub launcher (database needed). [`dbtProbe.test.ts`](../../apps/api/src/routes/dbtProbe.test.ts): a claimed run's
  line and `dbt_version`, no ingestion on non-lineage environments.
  [`manifest.test.ts`](../../apps/api/src/lib/manifest.test.ts): parsing from `lib/__fixtures__`.
  [`firstRun.test.ts`](../../apps/api/src/routes/firstRun.test.ts): sample project and trial minute limit.
  [`runs.test.ts`](../../apps/api/src/routes/runs.test.ts): a re-run queues a new linked run and leaves the original
  alone, the lost-run sweep and both cancels close through `finalizeRun` (usage and alerts), and the Sources tab reads
  the freshness the runner sent (database needed).
- Runner: `pnpm test:runner` (pytest in `apps/runner/.venv` with the `dev` extra, which pins the default line and
  dbt-duckdb). [`apps/runner/tests`](../../apps/runner/tests) covers the API client, clone failures and tokens,
  connection tests, dbt lines, log parsing, results, artifact upload (the docs step must not overwrite the build's
  `run_results.json`) and the sample; HTTP is monkeypatched, no API needed.
- No automated test runs the Python runner against the API; runner and infra changes are verified on dev.example.com
  ([OPERATIONS.md](../OPERATIONS.md)).
