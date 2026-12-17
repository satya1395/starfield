# Operating starfield

How a starfield installation is built, deployed, configured and paid for on AWS. This guide is for
the operator: the platform team that runs starfield for the data teams in its company.

Related: security posture in [SECURITY.md](SECURITY.md), the release model in
[RELEASES.md](RELEASES.md), the GitHub App in [GITHUB-APP.md](GITHUB-APP.md), the design in
[ARCHITECTURE.md](ARCHITECTURE.md), and what is planned in [../ROADMAP.md](../ROADMAP.md).

## Stages

`infra/cdk/lib/config.ts` defines four stage shapes. Pick the ones you need; most installations run
`dev` and `prod`, and add `staging` once releases need a rehearsal.

| Stage | Example URL | Database | Network | API tasks | Runner task |
|---|---|---|---|---|---|
| `dev` | https://dev.example.com | Neon project | public task subnets, no NAT, S3 gateway endpoint only | 1 | 1 vCPU / 2 GB, 5 concurrent |
| `staging` | https://staging.example.com | its own Neon project, never a branch of dev | private task subnets, 1 NAT gateway, Secrets Manager / ECR / ECR Docker / Logs interface endpoints | 1 | 1 vCPU / 2 GB, 5 concurrent |
| `prod` | https://starfield.example.com | Neon | as staging with 2 NAT gateways, retained resources | 2 | 2 vCPU / 4 GB, 20 concurrent |
| `dedicated` | — | RDS Postgres 16 in isolated subnets | as prod | 2 | as prod |

`dedicated` is for organisations that must keep the metadata database inside their own AWS
account; it is the same stacks with `database: "rds"`. The region defaults to `us-west-2` (next to
the Neon project); `-c region=` overrides it. On every AWS stage WorkOS is the only login
(`devLogin: false`); stages may share one WorkOS environment with one redirect URI each.

AWS allows one GitHub OIDC provider per account. `CiStack` creates that provider, so deploy the
`starfield-<stage>-ci` stack for one stage per account and let the other stages in that account use
its deploy role. One account per stage avoids the sharing entirely.

## Stacks

`infra/cdk/bin/starfield.ts` builds, per stage, nine stacks without a zone and eleven with one,
plus the shared ECR stack once per account:

| Stack | Holds | Touched by app deploys |
|---|---|---|
| `starfield-shared-ecr` | ECR `starfield/api` and `starfield/runner`: immutable tags, scan on push, last 50 builds and last 100 released images kept; retained | no |
| `starfield-<stage>-network` | VPC 10.40.0.0/16, 2 AZ; reject-traffic flow logs; S3 gateway endpoint; NAT + interface endpoints when `natGateway: true` | no |
| `starfield-<stage>-dns` | (zone only) Route 53 zone for the stage, delegated from your parent DNS zone with one NS record | no |
| `starfield-<stage>-secrets` | `starfield/<stage>/app` (see Secrets), generated `…/session` (64 chars), `…/runner-token` (48 chars) and `…/scheduler-token`; retained | **no — see Deploying** |
| `starfield-<stage>-data` | KMS key `starfield/<stage>`, artifacts bucket (365 d), logs bucket (90 d), ALB access-log bucket (90 d, 365 d in prod); RDS only for `database: "rds"` | no |
| `starfield-<stage>-api` | ECS cluster + Cloud Map namespace `starfield-<stage>.local`, API Fargate service, internet-facing ALB reachable only from CloudFront's origin-facing prefix list and the VPC, and only with `x-origin-verify` (403 otherwise; HTTPS with a zone), runner security group, the four deploy alarms, the scheduler tick, API certificate | yes |
| `starfield-<stage>-runner` | one-shot task definition `starfield-<stage>-runner`, runner task and execution roles | yes |
| `starfield-<stage>-cert` | (zone only, us-east-1) CloudFront certificate for the site hostname | no |
| `starfield-<stage>-edge` | (us-east-1) WAFv2 WebACL `starfield-<stage>-console` for the console distribution: per-IP rate rule blocking at 2000 requests / 5 min, `AWSManagedRulesCommonRuleSet` and `AWSManagedRulesKnownBadInputsRuleSet` counting — see Edge protection | rarely — **before web**, and only when the rules change |
| `starfield-<stage>-web` | S3 site bucket, CloudFront (`/api/*` → ALB with the verify header, SPA rewrite function, the edge stack's WebACL, standard access logs under `cloudfront/` — 90 d, 365 d in prod), upload of `apps/web/dist` in two parts: hashed `assets/*` with `max-age=1y, immutable` and nothing invalidated; the shell with `no-cache` and only `/index.html` invalidated, old chunks kept | yes |
| `starfield-<stage>-observability` | the stage alarm set from `alarms.ts` → SNS topic; EventBridge rules for runner task failures and deploy-alarm state changes; dashboard `starfield-<stage>` | no |
| `starfield-<stage>-ci` | GitHub OIDC provider + role `starfield-<stage>-github-deploy` (assume `cdk-*` roles, push to the shared repositories) | no |

The web stack's split upload is what keeps a deploy from serving stale UI: hashed chunks never
change and are kept, so a browser holding an older shell can still load its chunks, and the shell
itself is never cached. Invalidating `/*` instead would make every first visit after a deploy cold.

## Deploying

Images are built once per commit on `main` by the `images` job in `.github/workflows/ci.yml`,
pushed to the shared repositories tagged with the commit SHA (tags are immutable, so a re-run
reuses what was pushed), and both digests are printed in the job summary. A deploy names digests,
never tags or branches. Without `-c imageDigest.*` the stacks build the images locally with Docker
(`stageImage()` in `infra/cdk/lib/ecr-stack.ts`); that is fine for a first experiment and wrong for
a live stage.

**Dev and staging are deployed by `release.yml`** (see Releasing). Deploy from a laptop for what the
workflow does not cover: GitHub unavailable, a stack other than api/runner/web (network, data,
secrets, observability, dns, cert, shared-ecr), a deploy pinned to an older digest, or the first
deploy of a new stage. Before you do, check that no `release` run is in flight: the workflow's
per-stage concurrency group cannot see a laptop, and two `cdk deploy`s on one stack collide.

A laptop deploy of a live stage, with your AWS profile exported and `pnpm build` done:

```
pnpm --filter @starfield/cdk exec cdk diff -c stage=<stage> -c zone=<zone> \
  -c imageDigest.api=sha256:… -c imageDigest.runner=sha256:…
pnpm --filter @starfield/cdk exec cdk deploy starfield-<stage>-api starfield-<stage>-runner starfield-<stage>-web \
  --exclusively -c stage=<stage> -c zone=<zone> \
  -c imageDigest.api=sha256:… -c imageDigest.runner=sha256:… --require-approval never
```

`starfield-<stage>-edge` is not in that list: it changes only when the WAF rules change. When it
does, **deploy it before web**, on its own, because the web stack reads the ACL ARN as a
cross-region reference (an SSM parameter the edge stack writes in us-east-1):

```
pnpm --filter @starfield/cdk exec cdk deploy starfield-<stage>-edge --exclusively \
  -c stage=<stage> -c zone=<zone> --require-approval never
```

On a new stage the pair goes `…-edge`, then `…-web`; naming both in one `cdk deploy` also works,
since CDK orders them, but each still needs `--exclusively`.

### Rules

- **Deploy app stacks by name with `--exclusively`. Never `--all` on a live stage.** `--all` also
  updates `starfield-<stage>-secrets`. If that stack's key list has changed since it was last
  deployed, CloudFormation re-applies the secret's template, which can empty `DATABASE_URL` and
  `DB_APP_URL`; every new API task then crashes at boot and the circuit breaker rolls the service
  back. `secrets-stack.ts` strips `GenerateSecretString` from the synthesized template so there is
  nothing left to write on an update, and the rule stands anyway.
- `pnpm cdk:deploy` is `cdk deploy --all --require-approval never` (`infra/cdk/package.json`). Use
  it only to stand up a throwaway stage.
- **After any deploy that touches `starfield-<stage>-secrets`**, run
  `pnpm secrets:sync -- --stage <stage>` and check every key reads `set` before the next API deploy.
- **Sync a new secret key before deploying the API that reads it.** An ECS task whose secret JSON
  lacks a mapped key fails to start, and the deploy rolls back.
- **Migrate before deploying an API that needs the migration**, as the database owner, never as
  `starfield_app`: `DATABASE_URL=<owner url> pnpm db:migrate`. `release.yml` does this step itself
  with `node scripts/ci/migrate.mjs`, which retries drizzle-kit and then checks the migration
  ledger against the journal.
- **Schema changes are expand → contract** ([RELEASES.md](RELEASES.md), rule 1). An additive
  migration (new column, new table, new enum value) runs before the API that uses it, and an older
  API ignores it. A migration that drops something an older API still reads runs in the reverse
  order: **deploy the API that stops reading it first, then migrate**, by hand, after the release.
  Enum values are added outside any use in the same migration, so they are safe inside the
  migrator's transaction.
- After a secret sync with no stack change, the running API keeps its old values:
  `aws ecs update-service --cluster <cluster> --service <service> --force-new-deployment`, or
  redeploy the api stack.

Rollback of the API is automatic during a deployment: the circuit breaker rolls back on failed
health checks, and the service lists the four deploy alarms (`starfield-<stage>-Target5xx` ≥ 5,
`-RunnerClaimFailed` ≥ 1, `-RunCouldNotStart` ≥ 3, `-RunnerAuthRejected` ≥ 5, each over 5 minutes)
with `ROLLBACK_ON_ALARM`. Outside a deployment, redeploy the previous digests. The data and secrets
stacks are never touched by an app deploy.

### Rolling back a runner image

The runner has no ECS service, so nothing rolls it back automatically: a bad image shows up in the
deploy alarms (`RunCouldNotStart`, `RunnerAuthRejected`) and in failed runs. Redeploy the runner
stack with the previous digest (from the previous `images` job summary, or
`aws ecr describe-images --repository-name starfield/runner`):

```
pnpm --filter @starfield/cdk exec cdk deploy starfield-<stage>-runner -c stage=<stage> -c zone=<zone> \
  -c imageDigest.runner=sha256:<previous digest> --exclusively
```

Runs already executing keep the image they started with; the next launched task uses the restored
task definition. API and runner ship together: the API serves the runner protocols in
`RUNNER_PROTOCOLS` (`packages/contracts/src/index.ts`) and refuses others at claim with 426, so an
old runner image against a new API fails fast rather than mid-run ([SECURITY.md](SECURITY.md)).

### Releasing (dev automatically, staging on demand)

`.github/workflows/release.yml` is the normal way dev and staging are deployed. Rules and
procedure: [RELEASES.md](RELEASES.md), "Release workflow". In short:

- **dev** runs on `workflow_run` after a successful `ci` on `main`, in the GitHub `dev`
  environment: check out that sha, read the digests from `ci`'s `images-<sha>` artefact, migrate
  with `node scripts/ci/migrate.mjs`, build `apps/web/dist`, `cdk deploy` the three app stacks
  `--exclusively` by digest into `cdk.out.dev`, then run `.github/scripts/smoke.sh` (health plus
  the entry chunk the edge serves).
- **staging** is the same job behind Actions → release → **Run workflow**, with the sha to promote
  (empty = the newest commit on `main` with a green `ci`, which is what dev runs). It deploys the
  digests of *that* commit, not a rebuild. On a plan with environment protection rules, add a
  required reviewer to the `staging` environment; otherwise running the workflow is the gate.
- **The workflow never syncs secrets.** `pnpm secrets:sync -- --stage <stage>` reads the
  operator's local `.env.<stage>`; sync from a laptop *before* the release that needs a new key.
- Each stage has a concurrency group (`deploy-dev`, `deploy-staging`); a laptop deploy is outside
  it, so do not run one while a release is in flight.
- The workflow deploys only `starfield-<stage>-api`, `-runner` and `-web`. Everything else is a
  laptop deploy, by name, as above.
- **Product analytics are optional.** The web build reads `VITE_POSTHOG_KEY` / `VITE_POSTHOG_HOST`
  from the GitHub **variables** `POSTHOG_KEY` / `POSTHOG_HOST` on each environment (a public
  token, so `vars`, not `secrets`). Unset, the console never initialises PostHog: no SDK load, no
  network call.
- The workflows that touch AWS (`images`, `release`, drift, heartbeat, uptime) run only when the
  repository variable `DEPLOY_ENABLED` is `true`, so a fork runs CI without any cloud account.

## Scheduler

EventBridge Scheduler invokes a small Lambda in the VPC once a minute
(`starfield-<stage>-scheduler-tick`, `infra/cdk/lambda/scheduler-tick/index.mjs`), and the Lambda
POSTs `/api/internal/scheduler/tick` over the internal Cloud Map name. The API task runs with
`SCHEDULER_IN_PROCESS=false`, so no API process keeps its own timer; whichever API task takes the
Postgres advisory lock does the tick.

The two sides authenticate with `starfield/<stage>/scheduler-token`, generated by CloudFormation
in the secrets stack. The API task reads it as `SCHEDULER_TOKEN`; the Lambda gets it as a
deploy-time environment variable, because a Lambda ENI on a NAT-less stage cannot reach Secrets
Manager at runtime. Nothing goes in `.env.<stage>`. Rotating it means a new secret version and a
redeploy of `starfield-<stage>-api`, which carries both sides.

**On a new stage** deploy the secrets stack first, so the token exists before the API task looks
it up, then the api stack, which creates the schedule, the Lambda and the security-group rule that
opens 8787 to the Lambda. Confirm the secret with
`aws secretsmanager describe-secret --secret-id starfield/<stage>/scheduler-token`; never print the
value.

**Verifying ticks:** `aws logs tail /aws/lambda/starfield-<stage>-scheduler-tick --since 5m` shows
a line a minute, `tick ok in <ms>ms: {"ran":true}` (`"ran":false` only means another API task held
the lock that minute). The API log group should not show `[scheduler] on` from the service's tasks,
and a due job should actually fire.

**Rollback:** set `SCHEDULER_IN_PROCESS: "true"` in `infra/cdk/lib/api-stack.ts` and redeploy the
api stack (in an emergency, edit the task definition's environment and force a new deployment);
the in-process 30 s timer comes back. Disable the schedule at the same time —
`aws scheduler update-schedule --name starfield-<stage>-scheduler-tick --state DISABLED …` — or the
stage ticks from both clocks. That is not corruption (the advisory lock and `nextRunAt` being
advanced first both still hold), but it doubles the tick rate and makes the logs hard to read.

## Edge protection

Two gates in front of the console, both in CDK, neither with a console switch.

### WAF on the console distribution

`starfield-<stage>-edge` (us-east-1, `infra/cdk/lib/edge-stack.ts`) holds the WebACL
`starfield-<stage>-console`, attached to the console CloudFront distribution. Default action is
allow.

| Rule | Priority | Action | Applies to |
|---|---|---|---|
| `RateLimitPerIp` | 0 | **block** | every path, `/api/*` included — 2000 requests per 5-minute window per source IP |
| `AWSManagedRulesCommonRuleSet` | 1 | **count** | everything whose URI path does not start with `/api/` |
| `AWSManagedRulesKnownBadInputsRuleSet` | 2 | **count** | the same |

The two managed groups count rather than block on purpose: they are tuned for HTML form traffic
and their body rules are known to trip on JSON, so they run as a meter until you have seen what
they match on your own console traffic. The scope-down keeps them off `/api/*` for the same reason.
The rate rule blocks from the first deploy — 2000 requests in five minutes is far above a browser
session, and a blocked IP is released automatically once its rate falls back under the limit.

**Reading what they would have done.** Metrics are in CloudWatch, namespace `AWS/WAFV2`, region
**us-east-1** (CloudFront-scoped ACLs report there whatever the stage region), with
`Rule=starfield-<stage>-AWSManagedRulesCommonRuleSet` and `WebACL=starfield-<stage>-console`. A
non-zero `CountedRequests` is a rule that *would* have blocked. Sampled requests (WAF console → the
ACL → Sampled requests) show which rule and which URI.

```
aws cloudwatch get-metric-statistics --region us-east-1 --namespace AWS/WAFV2 \
  --metric-name CountedRequests --statistics Sum --period 3600 \
  --start-time "$(date -u -v-7d +%Y-%m-%dT%H:%M:%SZ)" --end-time "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --dimensions Name=WebACL,Value=starfield-<stage>-console Name=Rule,Value=starfield-<stage>-AWSManagedRulesCommonRuleSet Name=Region,Value=CloudFront
```

**Flipping a group to block** once a week or two of counts looks clean: delete that group's
`overrideAction: { count: {} }` in `edge-stack.ts` and deploy `starfield-<stage>-edge` alone
(command above). Dev first, then staging, then prod. The ACL ARN does not change, so the web stack
needs no redeploy. To exclude one noisy rule instead of the whole group, keep the group blocking
and add that rule to `ruleActionOverrides` with `count`.

### The ALB admits only CloudFront and the VPC

The API's ALB security group admits the listener port from exactly two places:

- the AWS-managed prefix list `com.amazonaws.global.cloudfront.origin-facing`, which AWS keeps
  current. Its id differs per region and CDK has no lookup for it, so the api stack resolves it at
  deploy time with one `ec2:DescribeManagedPrefixLists` call (an `AwsCustomResource`; the deploy
  role already has EC2 describe rights). Nothing about this needs credentials at synth time.
- the VPC's own CIDR, so an ECS exec shell or a one-off task inside the VPC can still `curl` the
  listener and tell "the ALB is unhealthy" apart from "CloudFront is unhealthy".

The `x-origin-verify` header condition is still required on top: the prefix list admits every
CloudFront distribution in the world, the header admits only yours.

**What this means for an operator.** `curl https://api.<zone>/api/health` from a laptop **times
out**, because the packet never reaches the load balancer. Check the console URL instead
(`https://<zone>`, which goes through CloudFront), the ECS service's target health, or run the curl
from inside the VPC. Nothing automated depends on the direct path: the nightly drift check calls
only CloudFormation, ECS, ECR and Postgres and runs `cdk diff`; runner tasks reach the API through
Cloud Map; the ALB's own target health checks originate inside the VPC; and there is no Route 53
health check on `api.<zone>`.

## Nightly drift check

`.github/workflows/drift.yml` runs at 09:00 UTC (`cron: "0 9 * * *"`, plus `workflow_dispatch`)
for `dev` and `staging` and asks one question per stage: does what is deployed still match what this
repository and this file say? It is read-only — it describes, diffs and reads, never deploys — and
it never handles a secret value. The work is `infra/cdk/scripts/drift-check.mjs`; the workflow only
assumes the stage's AWS role and files the result.

| Check | What it compares |
|---|---|
| images | The API service's running task definition and the `starfield-<stage>-runner` family reference digests in the shared `starfield/api` / `starfield/runner` repositories, tagged with a commit that is an ancestor of `main`. A laptop deploy without `-c imageDigest.*` lands in a `cdk-*-container-assets-*` repository with no commit tag and is caught here. |
| cdk diff | `cdk diff starfield-<stage>-api` and `-runner`, `--exclusively`, with `-c stage=… -c zone=…` and the digests found above — the deploy command from Deploying minus the deploy. Anything but "There were no differences" is drift. |
| migrations | `max(created_at)` in `drizzle.__drizzle_migrations` against the newest entry of `packages/db/drizzle/meta/_journal.json`, and the row count against the journal's length (the database being *ahead* is drift too). |
| secret keys | `starfield/<stage>/app` carries every key that `APP_SECRET_KEYS` and `apps/api/src/env.ts` agree on. **Key names only**: a missing key stops an ECS task from starting, and that is all this needs to know. Values are never printed, compared or logged. |

The result is one GitHub issue per stage, titled **`Drift: dev`** / **`Drift: staging`**. The first
drifting night opens it; every night it is still drifting appends a dated comment; the first clean
night comments and closes it. The full markdown report is also in the run's job summary.

The migrations check needs a **read-only** connection string per stage, as repository secrets (a
role with `SELECT` on `drizzle.__drizzle_migrations` is enough — not the owner):

- `DRIFT_DATABASE_URL_DEV`
- `DRIFT_DATABASE_URL_STAGING`

Without them that one check reports `skipped` and the other three still run. Everything else comes
from the GitHub environment `dev` / `staging`: `AWS_ROLE_ARN` and the `DNS_ZONE` variable, the same
ones the `images` job and `release.yml` use.

Running it by hand:

```
node infra/cdk/scripts/drift-check.mjs --stage staging \
  --zone staging.example.com --database-url "postgresql://…read-only…"
```

`--help` lists the rest. Exit 0 is clean, 2 is drift, 1 means the check itself could not run. The
web stack is deliberately not diffed: its asset hash comes from whatever `apps/web/dist` the
checkout holds, so it would report the local build rather than the stage — add it with
`--stacks api,runner,web` after a `pnpm build` from the deployed commit if you want it.

Two more scheduled checks watch a running stage from outside AWS: `.github/workflows/uptime.yml`
(every 15 minutes, opens an issue when any address in the repository variable `UPTIME_URLS` is
down; list each stage's console and its `/api/health`) and `.github/workflows/run-heartbeat.yml`
(daily: if the scheduler fired any job in the last 26 hours, one of those jobs must have a
scheduled run that succeeded in that window, and no job may be more than an hour past its next run;
it reads the scheduler's own fire times, so a weekly job expects nothing between its runs). "Is it up?" and "is it doing work?" are different questions; an
API that answers 200 while every scheduled run is refused looks healthy to the first check only.

## Secrets

`starfield/<stage>/app` is one JSON secret whose keys are `APP_SECRET_KEYS` in
`infra/cdk/lib/secrets-stack.ts`. The API task maps every key with
`Secret.fromSecretsManager(secret, key)`, so a key missing from the JSON stops the task from
starting; an empty value is fine where the table says so.

| Key | Value | Required |
|---|---|---|
| `DATABASE_URL` | owner connection (`neondb_owner` on Neon); migrations, `pnpm db:seed`, and the API's system pool (claim, sessions, scheduler scan) | yes |
| `DB_APP_URL` | the same database as `starfield_app`, the RLS role the API uses for every workspace request ([SECURITY.md](SECURITY.md)) | yes on AWS stages (empty falls back to `DATABASE_URL`, meant for local tests only) |
| `WORKOS_CLIENT_ID`, `WORKOS_API_KEY` | WorkOS environment credentials | yes |
| `WORKOS_REDIRECT_URI` | derived: `<APP_ORIGIN>/api/auth/callback`; add it in WorkOS too | derived |
| `GITHUB_WEBHOOK_SECRET` | HMAC secret for `POST /api/webhooks/github` | yes |
| `GITHUB_APP_SLUG`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_B64` | the stage's GitHub App (one App per stage); the slug drives the install button, empty means "no App on this stage" | may be empty |
| `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` | the stage's GitHub App OAuth credentials; without them no installation can be connected | empty only without a GitHub App |
| `PUBLIC_ORIGIN`, `WEB_ORIGIN` | derived from `APP_ORIGIN` | derived |
| `EMAIL_FROM` | verified SES sender; empty logs alert emails to the console | may be empty |
| `STAFF_API_TOKEN` | bearer token for the admin API, `/api/staff/*`; empty closes that surface (every route answers 404) | may be empty |

`pnpm secrets:sync -- --stage <stage>` (`infra/cdk/scripts/sync-app-secret.mjs`) needs
`DATABASE_URL` and `APP_ORIGIN`, reads values in this order — the process environment, then the
gitignored `.env.<stage>`, then `.env` — strips one pair of surrounding quotes from every value (a
quoted URL would otherwise reach the driver with the quotes in it), and writes the secret with
`aws secretsmanager put-secret-value`. It prints `KEY=set|empty` per key, then the hosts of
`DATABASE_URL` and `DB_APP_URL` (a host is not a secret; the two differing is a bug), and never a
value.

- Dev: values live in `.env`; `APP_ORIGIN=https://dev.example.com pnpm secrets:sync -- --stage dev`.
- Other stages: values live in `.env.<stage>` (`APP_ORIGIN`, `DATABASE_URL`, `DB_APP_URL`, and any
  key that differs from dev); keys a stage shares with dev, such as WorkOS, come from `.env`. Run
  `pnpm secrets:sync -- --stage <stage>`. **Do not `source` an env file into a shell first**: a
  value with an unquoted `&` stops `source` halfway, and the keys after it silently keep whatever
  the shell already had, possibly another stage's database.
- `GITHUB_APP_SLUG`, `GITHUB_APP_ID` and the private key are per stage and are never taken from
  `.env` for any stage but dev: a stage with no App of its own gets empty values.
- `DATABASE_URL`, `DB_APP_URL`, `APP_ORIGIN` and `STAFF_API_TOKEN` are never taken from `.env` for
  any stage but dev either. A stage without its own `DATABASE_URL`, `DB_APP_URL` or `APP_ORIGIN`
  stops the sync, so it can never be pointed at dev's database.
- The GitHub App key is never pasted: `GITHUB_APP_PRIVATE_KEY_FILE` names a gitignored
  `secrets/*.pem` (`*.pem`, `*.key` and `/secrets/` are ignored, and excluded from Docker and CDK
  asset staging), and the script base64-encodes it into `GITHUB_APP_PRIVATE_KEY_B64`. CI never
  syncs secrets or sets this value.
- The stage's `…/session`, `…/runner-token` and `…/scheduler-token` secrets are generated by
  CloudFormation and never synced. Rotating the runner token means a new secret version, then
  redeploying api and runner; runs in flight keep their per-run tokens.

Rotating the GitHub App private key: [GITHUB-APP.md](GITHUB-APP.md), "Key-rotation runbook".

Warehouse credentials are separate secrets, `starfield/<stage>/<workspace-id>/connection-<uuid>` (see
Warehouses). Alert channels use the same shape, `starfield/<stage>/<workspace-id>/channel-<uuid>`, and
are written by the app: **Add channel** takes the one credential the kind needs and stores it there,
keeping only the reference in `channels.secret_arn`. One key per kind, which is what
`alerts/deliver.ts` reads back:

| Kind | Secret | Needed? |
| --- | --- | --- |
| `slack` | `{"webhookUrl": "https://hooks.slack.com/services/…"}` | yes, or the delivery fails with "no Slack webhook URL configured" |
| `pagerduty` | `{"routingKey": "…"}` (Events v2 integration key) | yes |
| `webhook` | `{"token": "…"}`, sent as `Authorization: Bearer` | optional; the URL is the channel's target |
| `email`, `github`, `teams` | none | — |

The value is never returned by any route and never stored on the row; in local development it lives
in the `RUNNER_SECRETS_FILE` map instead of Secrets Manager. Names use the workspace's ID, never
its slug, so renaming a workspace cannot make two rows share a secret.

Every credential change through the app writes a **new** secret and points the row at it in the same
request; the old secret is deleted (7-day recovery window) only after that request commits. A
failed save therefore leaves the old credentials in use, at worst with an unused new secret behind.
To replace a channel's credential by hand, put a new version on the secret its row references (`aws
secretsmanager put-secret-value --secret-id <channels.secret_arn>`), or remove the channel and add
it again. `resolveSecret` caches for five minutes per API task, so a replaced value can take that
long to take effect.

Alerts are sent only to public HTTPS hosts, and Slack and PagerDuty channels only to those
services' own hosts (docs/SECURITY.md, "Requests to URLs users enter"). To deliver a webhook to an
internal system, list its host name in `ALERT_ALLOWED_PRIVATE_HOSTS` on the API.

## Creating a stage

1. Export your AWS profile; `pnpm --filter @starfield/cdk exec cdk bootstrap` if the
   account/region is new; `pnpm build` so the web stack has something to upload.
2. Durable stacks first: `cdk deploy starfield-<stage>-network starfield-<stage>-dns
   starfield-<stage>-secrets starfield-<stage>-data -c stage=<stage> -c zone=<zone>`. Copy the dns
   stack's `DelegationRecord` output into your parent DNS zone (any provider) as an NS record for
   the subdomain, with all four name servers. If the provider proxies traffic, turn that off for
   this record.
3. Create the database (a Neon project per stage, or nothing for `dedicated`, which creates RDS),
   migrate it as the owner, then `ALTER ROLE starfield_app LOGIN PASSWORD '…'` and put that URL in
   `DB_APP_URL`. Migration `0009_rls_expand` creates the role.
4. Sync the app secret (above) **before** the api stack exists: the container refuses to start
   without `DATABASE_URL`, and CloudFormation would roll the new stack back.
5. Add `https://<zone>/api/auth/callback` to the WorkOS environment.
6. Deploy the rest by name, edge and cert before web: `cdk deploy starfield-<stage>-api
   starfield-<stage>-runner starfield-<stage>-cert starfield-<stage>-edge
   starfield-<stage>-web starfield-<stage>-observability --exclusively -c stage=<stage> -c zone=<zone>
   -c imageDigest.api=… -c imageDigest.runner=…`. Certificates validate through Route 53
   automatically once the delegation resolves.
7. Deploy `starfield-<stage>-ci` if this is the first stage in the account (one GitHub OIDC
   provider per account, see Stages), and put its `DeployRoleArn` output in the GitHub environment
   as `AWS_ROLE_ARN`.

The deploy role trusts this repository's GitHub OIDC subject. Set the repository with
`-c githubRepo=<owner>/<repo>` (default in `config.ts`); if the repository uses GitHub's immutable
subject form (`repo:<owner>@<owner id>/<repo>@<repo id>`), pass that as `-c githubOidcSubject=…`
too, which also stops a renamed or re-created repository from taking over the role.

Without a zone (drop `-c zone=`, no dns/cert stacks) the site is the CloudFront default URL and the
CloudFront → ALB hop is plain HTTP with the verify header; use that shape for experiments only.

## Domain

Each stage owns a Route 53 zone (`dev.example.com`, `staging.example.com`): the site at the apex,
the ALB at `api.<zone>`. CDK manages every record and both ACM certificates (ALB in the stage
region, CloudFront in us-east-1); the parent zone holds only the NS delegation. Moving to a new
domain is a new zone name plus a redeploy of the dns, cert, api and web stacks.

## Admin and reporting

Two narrow doors for the platform team, outside the product: the admin API for changes, and the
`ops_reader` database role for reads. Design and threat model:
[SECURITY.md, "Staff surface"](SECURITY.md#staff-surface).

Reporting needs no tool of its own: [ops-queries.sql](ops-queries.sql) holds read-only queries
(workspaces with plan and minutes used, adoption, failed and stuck runs, admin changes) for any
SQL or BI tool connected as `ops_reader`. They read only the `ops.*` views.

### Rules

These hold whatever the tools can technically do:

- **Never show anyone a secret** — no warehouse credential, no Slack webhook URL, no API token, no
  private key. The admin routes and the `ops` views are built so this cannot happen by accident;
  do not work around them with the owner connection.
- **Never look at warehouse data.** Run logs, failed-row samples and anything a team's warehouse
  produced belong to that team. `runs.stored_failures` is deliberately not in the views.
- **Never run dbt or SQL against a team's warehouse** from the operator side, not to reproduce a
  bug and not to check a connection. Ask the team to run it.
- **Never edit a team's projects, jobs or environments** from the operator side. The admin API
  cannot, and neither should a person with the owner connection. If a team needs a change, walk
  them through it or ask to be added to their workspace.

Everything the operator may change is in `workspaces.overrides`, and every change through the admin
API leaves an audit row the workspace's members can read.

### Plans and per-workspace overrides

New workspaces start on the `team` plan, which has no limits: the right default for a company
running starfield for itself. Set `NEW_WORKSPACE_PLAN=trial` (`apps/api/src/env.ts`) to start new
workspaces on a 30-day plan with caps on projects, repositories, environments and runner minutes
(`TRIAL_LIMITS`, `apps/api/src/lib/plan.ts`), when you run starfield for groups you want to meter.

Overrides adjust one workspace without a deploy. `workspaces.overrides` is nullable JSONB validated
by `WorkspaceOverrides` (`packages/contracts/src/index.ts`). Null means "every default applies".
`planOf` and every `assertCan…` read it **before** `TRIAL_LIMITS`, so a change takes effect on the
next request.

| Key | Type | Effect |
|---|---|---|
| `projects` | int | Projects other than the sample |
| `repositories` | int | Distinct repositories |
| `environments` | int | Non-CI environments across the workspace |
| `computeMinutes` | int | Runner minutes in the window |
| `trialEndsAt` | ISO 8601 string | Overrides `trial_ends_at` |
| `plan` | `trial` \| `paid` \| `internal` | Overrides `workspaces.plan`; only `trial` is limited |
| `runsPaused` | bool | Every run path refuses with 402, on any plan |
| `agentCallsPerMinute` | int, 1 or more | Calls each agent's token may make in a minute, on any plan; 120 if unset |
| `flags` | `{ [name]: bool }` | Inert until some code reads one |
| `note` | string | Why the operator did this |

`runsPaused` is the one most installations use: it stops a workspace's runs (a runaway schedule, a
warehouse under maintenance) without touching its jobs.

By SQL, as the owner (`jsonb ||` merges, so one key at a time is safe):

```sql
-- raise one workspace's project cap and say why
update workspaces
   set overrides = coalesce(overrides, '{}'::jsonb)
                || '{"projects": 10, "note": "finance team onboarding"}'::jsonb,
       updated_at = now()
 where slug = 'acme-data';

-- stop runs / let them go again
update workspaces set overrides = coalesce(overrides, '{}'::jsonb) || '{"runsPaused": true}'::jsonb
 where slug = 'acme-data';
update workspaces set overrides = overrides - 'runsPaused' where slug = 'acme-data';

-- what is set right now
select slug, plan, trial_ends_at, overrides from workspaces where overrides is not null;
```

A value the contract rejects is ignored at read time (`overridesOf` falls back to no overrides at
all), so a typo quietly does nothing rather than opening a limit. Prefer the admin API below, which
validates and leaves an audit row.

### Admin API

`/api/staff/*`, bearer `STAFF_API_TOKEN` only — no session cookie reaches it, and an empty token
makes every route answer 404. Set the token per stage (see Secrets) and export it before using
these:

```
export STAFF_API_TOKEN=…            # from .env.<stage>
export API=https://dev.example.com

# list (paged; `q` matches slug or name)
curl -s -H "Authorization: Bearer $STAFF_API_TOKEN" \
  "$API/api/staff/workspaces?page=1&pageSize=50&q=acme"

# one workspace: the list row plus its overrides and the limits in force
curl -s -H "Authorization: Bearer $STAFF_API_TOKEN" "$API/api/staff/workspaces/acme-data"

# merge-patch the overrides; null removes a key, an absent key is left alone
curl -s -X PATCH -H "Authorization: Bearer $STAFF_API_TOKEN" -H 'content-type: application/json' \
  -d '{"projects": 10, "note": "finance team onboarding"}' \
  "$API/api/staff/workspaces/acme-data/overrides"
curl -s -X PATCH -H "Authorization: Bearer $STAFF_API_TOKEN" -H 'content-type: application/json' \
  -d '{"projects": null}' "$API/api/staff/workspaces/acme-data/overrides"

# 14 more days on a trial plan (negative shortens it)
curl -s -X POST -H "Authorization: Bearer $STAFF_API_TOKEN" -H 'content-type: application/json' \
  -d '{"days": 14}' "$API/api/staff/workspaces/acme-data/extend-trial"

# stop and start runs
curl -s -X POST -H "Authorization: Bearer $STAFF_API_TOKEN" \
  "$API/api/staff/workspaces/acme-data/pause-runs"
curl -s -X POST -H "Authorization: Bearer $STAFF_API_TOKEN" \
  "$API/api/staff/workspaces/acme-data/resume-runs"
```

Every mutation writes an `audit_events` row for that workspace with actor label `starfield staff`,
visible in the workspace's own audit trail. A 404 from all of them at once means the stage has no
`STAFF_API_TOKEN`; a 401 means the token is wrong.

### The `ops_reader` role

Migration `0026_ops_reader.sql` creates the `ops` schema, one `security_barrier` view per table
reporting may read, and the role `ops_reader` with `SELECT` on those views and **nothing** in
`public`. The views are owned by the database owner, so they see every workspace; the role itself
cannot reach a table directly.

It is created `NOLOGIN`, like `starfield_app`: give it a password out of band, per stage, as the
owner.

```sql
-- as the owner (psql with DATABASE_URL, or your provider's SQL editor)
ALTER ROLE ops_reader LOGIN PASSWORD '<generated, e.g. openssl rand -base64 32>';
```

Build the reporting tool's connection string from the stage's database host with user
`ops_reader` and that password. Keep it in a password manager, not in the repository and not in
`.env`. To check what it can see:

```
psql "postgresql://ops_reader:…@<host>/<db>" \
  -c "select slug, plan, overrides from ops.workspaces limit 5" \
  -c "select count(*) from public.connections"     -- must fail: permission denied
```

Adding a table to reporting is a new view in `ops` and a migration, never a grant on `public`: that
is what keeps a column added later out of reporting by default.

## Runner

One Fargate task per queued run (`RUNNER_LAUNCH=ecs`), launched by the API with `startedBy =
starfield:run-<n>`, capped at `RUNNER_MAX_CONCURRENT` (5 on dev/staging at 1 vCPU / 2 GB, 20 on
prod at 2 vCPU / 4 GB; 40 GiB ephemeral storage). The task claims a run over the private Cloud Map
name `http://api.starfield-<stage>.local:8787`, runs dbt (`--once`) and exits; its task role has no
AWS permissions and it never holds Postgres credentials. The scheduler tick relaunches for runs
still queued and fails runs without a heartbeat for 2 minutes (`LEASE_MS`,
`apps/api/src/scheduler/index.ts`).

Relaunching is bounded, because a run no runner can claim — an adapter no image has, an unavailable
dbt line, a task that starts and exits without claiming — would otherwise buy a task every 30 s
forever. Each sweep launch is recorded on the run (`launch_attempts`, `last_launched_at`); the sweep
leaves a run alone while its last task is younger than 3 minutes (`LAUNCH_GRACE_MS`) and starts at
most 3 tasks for it (`MAX_LAUNCH_ATTEMPTS`), logging one `[scheduler] … runner task launch n/3` warn
line each time. Past the cap the run is failed with `No runner could start this run after 3
attempts: <reason>` through the same path as a run whose spec would not build, so the check run,
alerts and notifications fire as usual. Poll mode (a long-lived runner) launches nothing and is
unaffected. A run stuck this way is a signal to look at the runner image's adapters and dbt lines,
not something to retry blindly.

The image (`apps/runner/Dockerfile`) installs one virtualenv per dbt line from
`packages/contracts/dbt-versions.json` under `/opt/dbt/<line>` (dbt-core plus the snowflake,
bigquery, postgres, redshift, databricks and duckdb adapters at that line's pins; `/opt/dbt/default`
points at the default line) and bakes `examples/` at `/examples`, and the task definition sets
`RUNNER_LOCAL_REPOS=acme/analytics=/examples/acme-analytics-dbt`, so the sample project builds
without a Git credential. Protocol versions and auth: [SECURITY.md](SECURITY.md).

Logs: CloudWatch `/starfield/<stage>/api` and `/starfield/<stage>/runner` (one month; six and three
months on prod), `/starfield/<stage>/vpc-flow` for rejected traffic. Runner tasks are visible in the
ECS cluster while they run.

The API prints one JSON line per request to `/starfield/<stage>/api`:
`{t, id, method, path, status, ms, user?, error?}`. No query strings, bodies, headers or secrets;
health checks and runner polling are omitted unless they fail. Every response carries
`x-request-id` (a caller's own is kept). To answer "it spins":
`aws logs filter-log-events --log-group-name /starfield/<stage>/api --filter-pattern '{ $.status >= 400 }'`,
or `'{ $.ms > 2000 }'`, or `'{ $.user = "<user id>" }'` for one person's last minutes.

## Warehouses (connections)

Teams add warehouses in the app: Workspace → Connections → **Add connection**. They pick the type,
fill the warehouse's own fields (host/database/user, MotherDuck database, Snowflake
account/warehouse…), enter the credentials, and choose the owner team and which projects may use
it. Credentials go straight from the form to the secret store
(`starfield/<stage>/<workspace-id>/connection-<uuid>` in Secrets Manager; a local JSON map named by
`RUNNER_SECRETS_FILE` in local development), are never stored in Postgres or returned by the API,
and reach a runner task only at run time. **Test connection** runs a real `dbt debug` on a runner
task and shows the adapter's message; it does not count against compute minutes. Replacing
credentials later is the same form with empty fields meaning "keep". Secrets created by hand in
Secrets Manager also work if they use the adapter's own keys (`motherduck_token`, `password`,
`private_key`, `keyfile_json`, `token`).

The sample project's connection is `sample://duckdb` (`SAMPLE_SECRET`, `apps/api/src/lib/plan.ts`):
not a real connection. It resolves to no secret, the runner creates a DuckDB file in the run's
workdir and deletes it with the task, and the API hides it from Connections and refuses to edit or
test it. `local://duckdb` is the local-development equivalent. Sample jobs from the seed start
paused because their connections are samples.

## CI

`.github/workflows/ci.yml` runs on every pull request and push to `main`:

| Job | When | Does |
|---|---|---|
| `verify` | always | `pnpm install --frozen-lockfile`; migrates a test database — a throwaway Neon branch (`ci-<run>-<attempt>`) when `NEON_API_KEY` and `NEON_PROJECT_ID` are set, otherwise a Postgres 16 service container — then `pnpm lint`, `pnpm typecheck`, `pnpm test` with `TEST_DATABASE_URL`, deletes the branch; `pnpm build`; synthesizes dev, prod and dedicated |
| `images` | push to `main`, after `verify`, when `DEPLOY_ENABLED` is `true` | assumes `AWS_ROLE_ARN` from the GitHub `dev` environment, builds `apps/api/Dockerfile` and `apps/runner/Dockerfile` for linux/amd64 (no provenance/SBOM, so the digest is the manifest), pushes `starfield/<name>:<sha>`, prints both digests and uploads them as `images-<sha>` (`images.json`: `{sha, api, runner}`), which `release.yml` reads |
| `runner` | always | `pytest` in `apps/runner` on Python 3.12 |
| `metric-compiler` | always | `pytest` in `apps/api/metric-compiler`, then builds the API image and compiles a metric in it, as the user the API starts it as (`tests/image.sh`) |

CI needs no secrets to pass. With `NEON_API_KEY` and `NEON_PROJECT_ID` (a key scoped to the dev
project) it tests on a Neon branch instead of the service container; `AWS_ROLE_ARN` is the
`DeployRoleArn` output of `starfield-<stage>-ci`.

`.github/workflows/release.yml` deploys from the same artefacts; `.github/workflows/drift.yml`
checks the result nightly. What each GitHub environment holds:

| Environment | Secrets | Variables |
|---|---|---|
| `dev` | `AWS_ROLE_ARN` (the deploy role), `DATABASE_URL` (dev **owner** string, migrations only) | `DNS_ZONE` and `AWS_REGION` optional; the workflows default to `dev.example.com` and `us-west-2` |
| `staging` | `AWS_ROLE_ARN` (this account's deploy role), `DATABASE_URL` (staging owner string) | `DNS_ZONE` = `staging.example.com`, `AWS_REGION` = `us-west-2` |

Repository secrets, for the drift check only: `DRIFT_DATABASE_URL_DEV`,
`DRIFT_DATABASE_URL_STAGING` (read-only strings). The `DATABASE_URL` above is a different,
write-capable credential and belongs to the environment, not the repository, so a pull-request
workflow can never reach it. Repository variable `DEPLOY_ENABLED=true` turns on everything that
touches AWS.

## Cost

Estimates for each stage shape, before traffic:

| Stage | Monthly | Made of |
|---|---|---|
| dev | ~$40 | API task 0.5 vCPU / 1 GB ~$15, ALB ~$17, Route 53 zone $0.50, CloudFront/S3/Secrets pennies, runner tasks per run minute, Neon free tier or $19 |
| staging | ~$130 | NAT gateway ~$33 plus data processing, four interface endpoints across two AZs ~$58, ALB ~$18, API task ~$18, runner tasks per run (a canary every 30 minutes would be under $2), Neon within the current plan |
| prod | ~$180, estimated, not measured | staging plus a second NAT gateway (~$33 plus data processing) and a second API task (~$18); grows with runner minutes |
| dedicated | prod plus RDS | a Multi-AZ `t4g.medium` instance and its storage instead of Neon |

Dev saves ~$60/month by running tasks with public IPs in public subnets (`natGateway: false`);
security groups still admit only the ALB and runner traffic. Runner tasks and connection tests are
billed by AWS per task minute on every stage; a 1 vCPU / 2 GB task costs about $0.0008 a minute.
Probe runs (a job overriding the project's dbt line) meter compute minutes the same as any other
run.

## Local development

- `docker compose up -d` starts Postgres 16 on **:5433** (user, password and database `starfield`,
  `docker-compose.yml`); `.env.example` points `DATABASE_URL` and `TEST_DATABASE_URL` at it. A Neon
  branch works too (`?sslmode=require`).
- `pnpm dev` runs the web app on :5173 (proxying `/api`) and the API on :8787 with `tsx watch`.
  `DB_APP_URL` empty means both pools use `DATABASE_URL`; tests force it empty
  (`apps/api/src/test-setup.ts`).
- `pnpm dev:runner` runs a long-lived runner in poll mode against the local API: it claims queued
  runs, executes dbt from `apps/runner/.venv`, and reports back over the same protocol as a Fargate
  task. `RUNNER_LOCAL_REPOS` maps a repository to a local directory (the example dbt project by
  default) and `RUNNER_SECRETS_FILE` holds warehouse credentials, so nothing needs AWS. Stop it
  before `pnpm test`: the protocol test claims its own run.
- API tests run only against `TEST_DATABASE_URL` and skip without one.
- `uv sync --directory apps/api/metric-compiler` installs the metric compiler, which `metric_sql`
  needs; without it an agent is told the SQL could not be written. `METRIC_COMPILER` is the command
  that starts it; the API image sets it.
- `pnpm cdk:synth` and the synth tests in `infra/cdk/test` need no AWS credentials.

## Observability

Metrics and alarms live in CloudWatch, because CDK already owns it and nothing else needs running.

### What emits

- **Container Insights** is on for the ECS cluster (`ContainerInsights.ENABLED` in
  `infra/cdk/lib/api-stack.ts`). API and runner tasks share one cluster, so that covers both. The
  `ENABLED` set is per-task CPU, memory and network; `ENHANCED` costs roughly ten times as much and
  nothing here reads it.
- **The API's own metrics**, namespace `starfield`, as embedded-metric-format lines on stdout
  (`apps/api/src/lib/metrics.ts`): no SDK call, so nothing to fail or retry. Dimensions are always
  `Stage`, plus at most one of `DbtLine`, `Outcome`, `Kind`, each as its own dimension set so the
  stage-wide number stays readable. **A workspace or project slug is never a dimension**: it is
  unbounded cardinality, and it would put team and project names in a store that is not
  workspace-scoped.

  | Metric | Unit | Extra dimension | Emitted where |
  |---|---|---|---|
  | `QueuedRuns` | Count | — | scheduler tick, inside the advisory lock |
  | `OldestQueuedRunAgeSeconds` | Seconds | — | scheduler tick, inside the advisory lock |
  | `RunnerTasksLaunched` | Count | — | `lib/launcher.ts`, per successful `RunTask` |
  | `RunDurationSeconds` | Seconds | `DbtLine`, `Outcome` | `lib/finalizeRun.ts` |
  | `ScheduledRunSucceeded` | Count | — | `lib/finalizeRun.ts`, scheduled runs only |
  | `RunsCreated` | Count | `Kind` (`ci`, `merge`) | `webhooks/github.ts` |
  | `WebhookDelivery` | Count | `Outcome` (`ok`, `ignored`, `rejected`, `error`) | `webhooks/github.ts` |
  | `ConnectionTest` | Count | `Outcome` (`ok`, `fail`) | `routes/runner.ts`, at finish |
  | `GithubRateLimitRemaining` | Count | — | `lib/github.ts`, when an installation token is minted |
  | `RunnerClaimFailed`, `RunCouldNotStart`, `RunnerAuthRejected` | Count | — | the deploy alarms, see RELEASES.md |

  `DbtLine` is the minor line (`1.12`), never the exact version, and anything the runner image does
  not ship is bucketed as `unknown`, so a release cannot invent dimension values.
- **Metric filters on the API request log** (`/starfield/<stage>/api`, one JSON line per request
  from `apps/api/src/lib/requestLog.ts`), same namespace, dimension `Stage` read from the line's own
  `stage` field: `Log5xx` (`$.status >= 500`), `LogSlowRequests` (`$.ms > 2000`), `Log402`,
  `Log401`, and `NeonConnectionErrors` (`$.error` matching the node-postgres messages for a dropped
  connection, a pool that could not open one, or the database out of connection slots).

Renaming a metric or a log field silently disarms whatever reads it. Change
`apps/api/src/lib/metrics.ts`, `infra/cdk/lib/alarms.ts` and this table in one commit.

### Alarms

All in `infra/cdk/lib/alarms.ts` (`StageAlarms`), instantiated by the observability stack, so every
stage gets the same set. Each alarm notifies on both ALARM and OK, and every description says what
to check first and links back to this section. Eight alarms is the whole list on purpose: a second
alarm on the same symptom is a second page for one incident.

| Alarm (`starfield-<stage>-…`) | Fires when | Missing data |
|---|---|---|
| `Api5xxRate` | ALB target + ELB 5xx over 2 % of requests, one 5-minute period | not breaching |
| `ApiLatencyP99` | ALB `TargetResponseTime` p99 over 3 s for two 5-minute periods | not breaching |
| `ApiCpuHigh` | API service CPU over 85 % for two 5-minute periods | not breaching |
| `OldestQueuedRun` | `OldestQueuedRunAgeSeconds` over 300 for two 5-minute periods | not breaching |
| `NoScheduledRunSuccess` | fewer than one `ScheduledRunSucceeded` in 12 hours | **breaching** |
| `WebhookFailures` | any `WebhookDelivery` with `Outcome=error` in 15 minutes | not breaching |
| `NeonConnectionErrors` | any `NeonConnectionErrors` log line in 5 minutes | not breaching |
| `SchedulerTickErrors` | more than two errors from `starfield-<stage>-scheduler-tick` in 5 minutes | not breaching |

`SchedulerTickErrors` is the near side of the same failure `NoScheduledRunSuccess` sees twelve
hours later: the tick Lambda throws whenever the API answers anything but 2xx, so a 401 (the API
and the schedule disagree about the token) or a timeout (the service is not answering on the
internal name) shows up within minutes. See Scheduler for its log lines.

`NoScheduledRunSuccess` treats missing data as breaching on purpose: a scheduler that stopped
ticking emits nothing at all, which is exactly the failure. On a stage where nothing is scheduled
it will fire and stay fired; that is the signal to schedule something or to disable it for that
stage, not to loosen it.

Two things reach the topic as EventBridge rules rather than alarms:

- **Runner task failures.** ECS publishes no per-task exit-code metric. A rule matches
  `ECS Task State Change` for the runner family on the stage's cluster with `lastStatus: STOPPED`
  and a container `exitCode` that is `anything-but 0`, and sends the task ARN and stopped reason
  straight to the topic. The alternatives — a rule writing a metric for an alarm to read, or an
  alarm on the gap between `RunnerTasksLaunched` and finished runs — add plumbing and fire late.
- **The deploy alarms** (`Target5xx`, `RunnerClaimFailed`, `RunCouldNotStart`,
  `RunnerAuthRejected`), which live in the api stack and cannot name the topic without a stack
  cycle: their state changes come here by alarm name (see RELEASES.md, "Deploy alarms and
  rollback").

### Subscribing an address

The topic `starfield-<stage>-alerts` is created with no subscription. To add one:

```
pnpm --filter @starfield/cdk exec cdk deploy starfield-<stage>-observability --exclusively \
  -c stage=<stage> -c alertEmail=ops@example.com
```

AWS sends a confirmation email that must be clicked; until then the subscription is pending and
delivers nothing. Deploying again without `-c alertEmail` removes the subscription, so keep the
address in the deploy command for that stage (or subscribe by hand in the console and never pass
the flag). A Slack or PagerDuty endpoint subscribes to the same topic the same way.

The dashboard is `starfield-<stage>` in CloudWatch: traffic, 5xx/slow/402/401, p99, CPU, memory,
database connection errors, queue depth and age, runner tasks, run duration p90 per dbt line, runs
created, webhook outcomes, connection tests and the GitHub budget.

### Cost

Roughly $25–40/month for dev and staging together: Container Insights is about $10–20 (per task,
so it tracks how many runner tasks actually run), the custom metrics about $10 (nine API metrics
plus five log filters, each dimension value its own metric — the bounded dimensions are what keeps
this small), alarms $0.10 each, and dashboard and API reads a few dollars.

**Not planned:** self-hosted Prometheus/Grafana, a third-party APM, or EKS. EKS becomes worth it
only for per-team VPC deployments, gVisor-isolated runs, or many more services.
