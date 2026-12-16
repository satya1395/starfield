# Releases — how a change reaches a running install

How a change to starfield gets from a merged pull request to the stages an operator runs, without
interrupting the dbt runs those stages are executing. Operating the stages day to day:
`docs/OPERATIONS.md`. What is still planned: [ROADMAP.md](../ROADMAP.md), "Promotion to
production".

## The guarantee

A deploy never stops, restarts or corrupts a run. There are no maintenance windows: teams schedule
jobs around the clock and across time zones, so there is no quiet hour to hide in.

## Why deploys are safe by construction

- **Runner tasks are one-shot and pinned.** A Fargate runner keeps the image it started with; a
  new task definition only changes what *new* runs get.
- **The API rolls over.** ECS replaces API tasks behind the ALB with old tasks draining; the API
  handles SIGTERM. Runners retry transient failures (`RETRY_DELAYS` = 1, 2, 4, 8, 15, 30 s in
  `apps/runner/starfield_runner/api.py`; a 4xx still fails immediately).

The only way a deploy can hurt a run is the API refusing a request that an already-running runner
makes. The rules below make that impossible.

## Rule 1 — every change is backward-compatible for one run window

A run is bounded by the run-token TTL (24 h, `docs/SECURITY.md`, "Runner authentication"). The API
therefore serves the **current runner protocol and the previous one** at all times; after one
window no old-protocol runner can exist and the previous version may be deleted.

- The runner sends its protocol version at claim (`X-Runner-Protocol`). The API records it on the
  run (`runs.runner_protocol`) and rejects unsupported versions **at claim** with
  `426 Upgrade Required` and a message, never mid-run (`RUNNER_PROTOCOLS` in
  `packages/contracts/src/index.ts`, `runnerProtocol()` in `apps/api/src/routes/runner.ts`).
- Removing a protocol version is its own release, gated by a query:
  `select count(*) from runs where status = 'running' and runner_protocol = <old>` must be zero.
- Database migrations are **additive in release N** (add column or table, backfill, dual-write)
  and **destructive in release N+1** (drop, rename, `not null`) once the code that used the old
  shape is fully out. Migrations never roll back; that is why they are additive.
- A destructive migration reverses the usual order: **deploy the API that stops reading the
  column first, then migrate**, because the previous API still selects it.
- A change that cannot satisfy this rule (an auth-model change is the typical case) is split into
  two releases, expand then contract. It is never scheduled into a window instead.

## Rule 2 — one artefact, promoted through stages

```
main ──CI builds once──▶ dev ──same digests──▶ staging ──same digests──▶ prod
```

- Every push to `main` builds the API and runner images once (`ci.yml` job `images`, after
  `verify`), pushes them to the shared repositories `starfield/api` and `starfield/runner` tagged
  with the commit SHA, and records both digests in the job summary and in an `images-<sha>`
  artefact.
- `release.yml` deploys dev automatically after every green `ci` on `main`, and staging on a
  `workflow_dispatch` naming the commit to promote. Both deploy the digests `ci` recorded, app
  stacks by name with `--exclusively`.
- Production deploys the same digests. Migrations run as a pipeline step **before** the API
  rollout.
- The web bundle is built in the release job from the same commit; `web-stack.ts` uploads
  `apps/web/dist`. (Promoting the bundle CI builds, instead of rebuilding it, is planned.)

## Rule 3 — gradual rollout, automatic rollback

- ECS rolling deploy: 100 % minimum healthy, 200 % maximum, 60 s health-check grace
  (`infra/cdk/lib/api-stack.ts`).
- Four alarms define a healthy deploy and roll it back automatically when they trip:
  1. API 5xx count (`Target5xx`)
  2. claim failures (`RunnerClaimFailed`: claim returned 5xx)
  3. runs failing with `Could not start: …` (`RunCouldNotStart`)
  4. runner refusals (`RunnerAuthRejected`: shared token, run token or protocol, 401/426)
  All four come from data the platform already records.
- API rollback means deploying the previous task definition. It is safe because of rule 1: the
  previous API still speaks to runs claimed by the newer one.

## Rule 4 — runner images are promoted, not replaced

A runner image carries every dbt line projects can pin (`packages/contracts/dbt-versions.json`:
one virtualenv per line under `/opt/dbt/<line>`; the API and the console read the same file).

- A new image becomes **the default for new runs**; it is never swapped under a running task.
- **A project pins a dbt line, not a version.** New projects get the newest line. Patch releases
  inside a line apply with the next image; that is the only change a pinned project takes without
  choosing it.
- **A line lives at least 12 months after the next line ships.** `retires` in the versions file
  drives the retirement label and hint in the console (`apps/web/src/lib/dbt.ts`). The move-up of
  projects still on a line when its date passes is planned (see the end of this page).
- **Adding or moving a line is a release like any other**: change the pins in the versions file,
  CI builds the image, and it is promoted by digest. The sample project and `smoke-dbt` must build
  on every line the file lists.
- The image grows with the list (~700 MB per line). Run startup at p90 is the watch metric; if it
  becomes a problem the fallback is Fargate SOCI lazy loading, then per-line images.

### Trying a new dbt line before taking it

A job may override the project's line (`jobs.dbt_version`; null follows the project). A team adds
one job pinned to the next line, pointed at an environment with its own schema, running their real
`dbt build` nightly, while production keeps its pin and schedule. Deleting the job ends the
experiment; nothing else changes.

- Environments carry an explicit `contributes_to_lineage` flag. `authoritative` is derived
  (production kind and contributing).
- Every run records the exact version it built with (`runs.dbt_version`, set at claim), so the
  evidence outlives later edits to the job.
- The API, not the form, enforces the guardrails: an override needs an environment that does not
  contribute to lineage (a build from another version would otherwise overwrite the project's
  models, which are keyed by project only); no override on pull-request jobs (check runs are named
  per project, so a second line on a PR needs its own check name); the production environment
  always contributes.
- The upgrade report, `GET …/projects/:project/upgrade-report?days=30`, is computed on read from
  `runs`, `run_results` and `run_logs`: per night, the probe run against the project's nearest
  earlier production run — models failing only on one side, tests whose outcome changed, new
  deprecation warnings, duration — with a verdict per night (clean / differs / probe_failed /
  no_baseline) and a one-sentence roll-up.

Why not a dbt version per environment: an environment answers *where data lands*; a version is an
execution property that already lives with commands and threads on the job. Why not clone the
project onto the new line: the `pull_request` webhook builds every project matching repository and
base branch, so a clone posts two checks per review and drifts from the original.

## The release workflow

`.github/workflows/release.yml` deploys dev on every green `ci` and promotes the same artefacts to
staging on demand.

```
push to main ─▶ ci (lint · typecheck · tests · synth · images + images-<sha>)
             └▶ release / dev      (workflow_run, automatic): migrate → build web → deploy by digest → smoke
                 └▶ release / staging (workflow_dispatch, a chosen sha): the same, same digests
```

- **Digests, never a rebuild.** The `images` job writes `images.json` (`{sha, api, runner}`) and
  uploads it as `images-<sha>`; each release job downloads it — dev from the `ci` run that
  triggered it, staging from the `ci` run of the commit being promoted — and passes
  `-c imageDigest.api/runner`. An artefact is used because a `workflow_run` job cannot read another
  workflow's job outputs, and a promotion reads an older commit's.
- **Migrations are a pipeline step, before the API rolls.** `node scripts/ci/migrate.mjs` runs
  `pnpm db:migrate` with the environment's owner `DATABASE_URL`, retries up to three times, then
  compares `drizzle.__drizzle_migrations` with `packages/db/drizzle/meta/_journal.json`: the ledger
  decides, not drizzle-kit's exit code. A database *ahead* of the repository fails the job.
  Destructive migrations (rule 1) are run by hand after the deploy.
- **Secrets are not synced in CI.** `pnpm secrets:sync` reads the operator's `.env.<stage>`. Sync
  before running a release that needs a new key (OPERATIONS, "Secrets").
- **Deploy by name, `--exclusively`, `--output cdk.out.<stage>`**, the three app stacks only.
- **Smoke test** (`.github/scripts/smoke.sh`): `https://<zone>/api/health` reports `ok`, and the
  shell the edge serves names the `assets/index-*.js` this job just built.
- **One concurrency group per stage** (`deploy-dev`, `deploy-staging`), `cancel-in-progress: false`,
  so two runs never hold the same CloudFormation stack. A laptop deploy is outside the group; do
  not run one while a release is in flight.
- The workflow runs only when the repository variable `DEPLOY_ENABLED` is `true`, so a fork's CI
  never tries to deploy.

**Promoting to staging.** Actions → release → Run workflow → leave `sha` empty to promote the newest
commit on `main` with a green `ci` (what dev runs), or paste a full 40-character sha. The job
refuses a commit that is not an ancestor of `main`, or one whose `ci` run has no `images-<sha>`
artefact (artefacts expire; re-run that `ci` run, whose `images` job reuses the pushed tags).

## Deploying by hand

For what the workflow does not cover — GitHub unavailable, a stack other than api, runner and web,
a deploy pinned to an older digest, or the first deploy of a new stage:

1. Find the digests: the `images` job summary for the commit, or
   `aws ecr describe-images --repository-name starfield/api --image-ids imageTag=<sha>`.
2. Migrate the stage database as the owner: `DATABASE_URL=<owner url> pnpm db:migrate`.
3. If the app secret's key list (`APP_SECRET_KEYS`) changed, run
   `pnpm secrets:sync -- --stage <stage>` and confirm every key reads `set` before touching the
   API. Deploying the secrets stack does not write values: its `GenerateSecretString` template is
   stripped from the synthesized secret so an update can never empty it.
4. **Deploy the app stacks by name, never `--all`, on a live stage:**
   ```
   pnpm --filter @starfield/cdk exec cdk deploy starfield-<stage>-api starfield-<stage>-runner starfield-<stage>-web \
     --exclusively -c stage=<stage> -c zone=<zone> -c imageDigest.api=sha256:… -c imageDigest.runner=sha256:…
   ```
   `--all` also updates `starfield-<stage>-secrets`, the one stack whose values an operator, not
   CloudFormation, owns.
5. Watch the four alarms and `/api/health`; an API deploy that trips one rolls itself back.
6. Tag the images the stage now runs, so they outlive the rolling limit of 50 builds:
   `./.github/scripts/tag-release.sh <stage> <sha> <api digest> <runner digest>`. The workflow
   does this for staging; dev deploys every commit and needs no tag.

**Rolling back the runner image**, which has no service to roll it back: redeploy the runner stack
with the previous digest, `--exclusively`. Runs already executing keep the image they started with.

## Promotion by digest

`ContainerImage.fromAsset` would build the images during every `cdk deploy`, so two stages would
never run the same bytes. Instead:

1. `starfield-shared-ecr` (`infra/cdk/lib/ecr-stack.ts`, one per account) holds `starfield/api` and
   `starfield/runner`: immutable tags, scan on push, retained. The last 50 builds are kept, and
   separately the last 100 images tagged `release-<stage>-<sha>`, the ones a stage was released
   with, so a stage that stays on a release can always start a task from it.
2. CI on `main`, after checks pass, builds both images once for `linux/amd64` (no provenance or
   SBOM attestations, so the digest is the image manifest itself), pushes them tagged with the
   commit SHA, and records the digests. A re-run for the same commit reuses what was pushed.
3. `ApiStack` and `RunnerStack` take `-c imageDigest.api=sha256:…` / `-c imageDigest.runner=…`
   through `stageImage()` and use `ContainerImage.fromEcrRepository(repo, digest)`; a tag is
   refused. Without them they fall back to `fromAsset` (a local Docker build), which is for
   experiments, not a live stage.
4. Bootstrap once per account, before the first `images` job:
   `cdk deploy starfield-shared-ecr starfield-dev-ci -c stage=dev`.

## Deploy alarms

- The API emits CloudWatch Embedded Metric Format lines (`apps/api/src/lib/metrics.ts`; no SDK
  call, no cost beyond log ingestion): `RunnerClaimFailed`, `RunCouldNotStart`,
  `RunnerAuthRejected`, namespace `starfield`, dimension `Stage`.
- Four alarms per stage over one 5-minute period:

  | Alarm | Metric | Threshold |
  |---|---|---|
  | `starfield-<stage>-Target5xx` | ALB target 5xx count | ≥ 5 |
  | `starfield-<stage>-RunnerClaimFailed` | claim returned 5xx | ≥ 1 |
  | `starfield-<stage>-RunCouldNotStart` | spec build failed at claim | ≥ 3 |
  | `starfield-<stage>-RunnerAuthRejected` | shared token, run token or protocol refused | ≥ 5 |

- They live in the **API stack**, not the observability stack: the observability stack depends on
  the API stack for ALB and service metrics, and ECS must find the alarms when the service deploys.
  The observability stack forwards their state changes to the alerts topic through an EventBridge
  rule.
- The API service's deployment configuration lists them (`deploymentAlarms`,
  `behavior: ROLLBACK_ON_ALARM`) next to the health-check circuit breaker.
- The runner task definition has no service to roll back; a bad runner image shows up in the same
  alarms and is reverted by redeploying the previous digest.

## What each stage proves

Dev proves features. Staging proves **releases**: the exact artefacts that will reach production,
on the production network shape, against a database migrated from the previous release.

| Risk | Dev | Staging |
|---|---|---|
| Private subnets, NAT egress, VPC interface endpoints | public subnets, no NAT | same shape as prod |
| The artefact that ships is the one that was tested | same digests | same digests |
| Migration applied to a database with real history | migrated by the release job | migrated before the API rolls |
| A bad API task version stays up | deploy alarms roll back | deploy alarms roll back |

Give staging its own Postgres database (never a branch of dev) and, ideally, its own AWS account;
production should always have its own account.

## Planned

Tracked in [ROADMAP.md](../ROADMAP.md):

- **Promotion to production** — a `canary` job in staging (a `dbt build` every 30 minutes; after
  each staging deploy the pipeline triggers it with a service token and waits up to 10 minutes for
  `succeeded` or `warning`), an alarm soak, and a `deploy-prod.yml` with one approval step that
  runs migrate → api → runner → web (CloudFront invalidation last, so the console never runs ahead
  of the API) with the same digests.
- dbt line retirement notices and the automatic move-up on the retirement date.
- Promoting CI's web bundle instead of rebuilding it in the release job.
