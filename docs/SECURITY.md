# Security — the workspace boundary

Each workspace is a tenant: one team's projects, connections and runs. One workspace must never
read or write another's data, and a runner executing one team's dbt project must never touch
another team's run or credentials. Four layers draw that line; each
is documented below with the code that enforces it.

| Layer | Boundary | Enforced by |
|---|---|---|
| Network | Browser → CloudFront → ALB, and the ALB forwards only requests carrying CloudFront's `x-origin-verify` header. Runner → API over the private Cloud Map name `api.starfield-<stage>.local:8787`, never the ALB. Staging/prod tasks have no public IPs | `infra/cdk/lib/api-stack.ts`, `web-stack.ts`, `network-stack.ts` |
| Database | Row-level security on every tenant table, evaluated for the `starfield_app` role the API connects as; policies fail closed when no tenant is set | migrations `0009_rls_expand`, `0010_rls_nullif`; `apps/api/src/db.ts` |
| Runner | The shared `RUNNER_TOKEN` buys exactly one call, the claim; every later call about a run carries a per-run token that dies with the run | `apps/api/src/routes/runner.ts` |
| Secrets | Warehouse credentials live only in Secrets Manager (`starfield/<stage>/<workspace-id>/connection-<uuid>`, a new one per credential change), referenced by ARN from `connections.secret_arn`, resolved by the API into the run spec at claim. The GitHub App private key is one secret per stage (`GITHUB_APP_PRIVATE_KEY_B64` in `starfield/<stage>/app`; `docs/GITHUB-APP.md`) | `apps/api/src/lib/secrets.ts`, `infra/cdk/lib/secrets-stack.ts:17-19` |

## Posture

What the CDK stacks configure. Stage differences
come from `config.ts`: `natGateway` is `false` for dev and `true` for staging, prod and the
synth-only `dedicated` stage; `devLogin` is `false` for every stage (`config.ts:53`).

### Edge and load balancer

- CloudFront terminates TLS (minimum TLS 1.2 2021, `web-stack.ts:67`); the SPA behavior redirects
  HTTP to HTTPS, `/api/*` is HTTPS-only for viewers with caching disabled (`web-stack.ts:76-87`).
- The `/api/*` origin is the ALB with a custom header `x-origin-verify` whose value is the API
  stack's GUID (`api-stack.ts:110`, `web-stack.ts:81`). The ALB listener's default action is a
  fixed 403; the only forwarding rule requires that header (`api-stack.ts:292-302`).
- With a domain the CloudFront → ALB hop is HTTPS with an ACM certificate validated in the
  stage's Route 53 zone (`api-stack.ts:273-290`); without one (dev without `-c zone`) it is plain
  HTTP behind the header.
- The ALB drops invalid header fields and writes access logs to the data stack's S3-managed
  `AccessLogs` bucket (`api-stack.ts:267-269`, `data-stack.ts:58-65`).
- The ALB security group admits the listener port from any IPv4 address (`api-stack.ts:283-287`);
  the header rule, not the security group, is what keeps non-CloudFront traffic out. See "Open".

### Security groups and task placement

- API service SG: ingress on 8787 from the ALB and from the runner SG only (`api-stack.ts:261,
  310`).
- Runner SG: egress only, no ingress rules (`api-stack.ts:119-123`).
- Staging/prod: API and runner tasks run in private subnets with NAT egress and no public IP
  (`network-stack.ts:23`, `api-stack.ts:149, 241`; the launcher passes `RUNNER_PUBLIC_IP=false`
  to `RunTask`, `apps/api/src/lib/launcher.ts:46`). Dev: public subnets with public IPs and the
  same security groups.
- RDS (`dedicated` only): isolated subnets, ingress on 5432 from the app subnet CIDRs
  (`data-stack.ts:72, 90-96`).

### IAM

- API task role (`api-stack.ts:186-231`): read/write on the artifacts bucket and its KMS key;
  `secretsmanager:GetSecretValue/CreateSecret/PutSecretValue/TagResource` on
  `starfield/<stage>/*` only; `ecs:RunTask/ListTasks/DescribeTasks` conditioned on the stage's
  cluster ARN; `iam:PassRole` for the two runner roles by name, conditioned on
  `iam:PassedToService = ecs-tasks.amazonaws.com`; `ses:SendEmail` on identities and
  configuration sets.
- Runner task role: no policies at all (`runner-stack.ts:35-39`). The runner reaches S3, Secrets
  Manager and Postgres only through the API.
- CI deploy role (`ci-stack.ts`): assumable only by this repository's OIDC subject (immutable
  form pinned to the owner and repo ids, `config.ts:58`), may assume the CDK bootstrap roles and
  push to the two shared ECR repositories.

### VPC endpoints and flow logs

- Every stage: S3 gateway endpoint (`network-stack.ts:48`).
- Stages with `natGateway: true`: interface endpoints for Secrets Manager, ECR, ECR Docker and
  CloudWatch Logs (`network-stack.ts:49-61`), so image pulls, secrets and logs never leave AWS.
  Neon, WorkOS, Slack and PagerDuty are reached over TLS through the NAT gateway.
- VPC flow logs for rejected traffic go to `/starfield/<stage>/vpc-flow` (30 days;
  `network-stack.ts:37-46`).

### Secrets in AWS

- `starfield/<stage>/app` (operator-filled; `DATABASE_URL`, `DB_APP_URL`, WorkOS, GitHub App,
  origins), `starfield/<stage>/session` and `starfield/<stage>/runner-token` (both generated) are
  created by the secrets stack, retained, and injected into the API task as ECS secrets, never as
  plain environment (`secrets-stack.ts`, `api-stack.ts:177-182`). The runner task gets only
  `RUNNER_TOKEN` (`runner-stack.ts:67`).
- The app secret's `GenerateSecretString` is stripped from the synthesized template so a later
  stack update can never overwrite the values an operator synced (`secrets-stack.ts`).

### Login

- `AUTH_DEV_LOGIN` is set from `cfg.devLogin`, which is `false` for every stage (`api-stack.ts:165`,
  `config.ts:53`); WorkOS AuthKit is the only login on an AWS stage.

### Deployment alarms

- Four alarms per stage live in the API stack (`api-stack.ts:315-349`), not the observability
  stack, because that stack already depends on this one and ECS must find the alarms when the
  service deploys: `Target5xx ≥ 5`, `RunnerClaimFailed ≥ 1`, `RunCouldNotStart ≥ 3`,
  `RunnerAuthRejected ≥ 5`, each over one 5-minute period. The service lists them with
  `ROLLBACK_ON_ALARM` next to the health-check circuit breaker (`api-stack.ts:244-250`).
  `RunnerAuthRejected` counts every refused shared token, run token or protocol version
  (`runner.ts:45-48`), so a runner/API mismatch after a deploy rolls the deploy back.
- The observability stack forwards their state changes to the SNS topic through an EventBridge
  rule by alarm name (`observability-stack.ts:64-80`).

### Requests to URLs users enter

Alert channels make the API send requests to URLs a workspace admin chose. Every such request goes
through `apps/api/src/lib/outbound.ts`, so a channel cannot be used to reach services inside the
network the API runs in (server-side request forgery):

- HTTPS only, and no credentials in the URL. Known services are fixed to their own hosts: Slack to
  `hooks.slack.com`, PagerDuty to `events.pagerduty.com`.
- The host is resolved first and every address it returns must be public. Private, loopback,
  link-local (including the cloud metadata endpoint `169.254.169.254`), carrier-grade NAT,
  multicast and reserved ranges are refused, for IPv4, IPv6, and IPv4 written as IPv6.
- The connection goes to the address that was checked, so a DNS answer that changes between the
  check and the request (rebinding) cannot redirect it.
- Redirects are not followed. Only the status code is kept; the response is read up to 64 KB and
  discarded, so a delivery result never shows an internal page.
- `ALERT_ALLOWED_PRIVATE_HOSTS` (comma-separated host names, empty by default) lets the operator
  allow named internal hosts. Workspace admins cannot change it.

A network-level layer, such as security-group egress rules or an egress proxy, is planned with the
AWS deployment.

### Pull requests from forks

A CI run executes the pull request's own code: Jinja, macros and packages, with the CI environment's
warehouse login and the project's variables. Anyone can open a pull request from a fork of a public
repository, and GitHub serves a fork's commits through the parent repository, so the webhook
(`apps/api/src/webhooks/github.ts`) builds a pull request only when its head branch is in the
repository itself. Whoever can push a branch there can already run code as CI.

### Open

- ECS runner tasks still receive the shared runner token as an environment secret; see
  "Still open" under [Runner authentication](#runner-authentication).

## Runner protocol versions served

The source of truth is `RUNNER_PROTOCOLS` in `packages/contracts/src/index.ts` (what the API
serves) and `PROTOCOL` in `apps/runner/starfield_runner/api.py` (what the runner image sends);
do not rely on this table staying current.

| Version | Meaning | Status |
|---|---|---|
| 1 | shared token for every call | refused at claim (a request without `X-Runner-Protocol` is treated as 1) |
| 2 | per-run tokens after claim | served |
| 3 | adds `RunSpec.sample` (the runner supplies the sample project's code and its temporary DuckDB file) | served; current |

## Row-level security

Policies use `nullif(current_setting('app.workspace_id', true), '')::uuid` so an empty setting
fails closed instead of erroring (migrations `0009_rls_expand`, `0010_rls_nullif`; the seam is in
`apps/api/src/db.ts`, the tests in `apps/api/src/rls.test.ts`). **RLS is not FORCEd, on purpose**:
the migration role owns the tables, and on RDS it has no `BYPASSRLS`, so a forced policy would make
cross-workspace backfills in future migrations silently touch zero rows. The boundary is enforced by
the API connecting as `starfield_app`, never as the owner, for workspace work. Complements
[Runner authentication](#runner-authentication), the runner side of the same boundary.

### Problem

Without RLS, every workspace-facing query would filter by `workspace_id` in application code: over
a hundred `getDb()` call sites, each responsible for remembering the `where`. One missed filter, one
join that forgets the workspace column, or one `id` taken from the URL without checking its owner
is a cross-tenant read or write. Nothing in the database stops it.

Two facts shape the fix:

- 33 of 36 tables carry `workspace_id` (the exceptions are `workspaces` itself, the global
  `users`, and `sessions`, which has no RLS policy), so a single uniform policy covers most of
  the schema.
- Migrations connect as the database **owner** (`neondb_owner` on Neon, the master user on RDS),
  which bypasses RLS. Policies do not apply to it, so the API needs a second role.

### Design

#### 1. Two database roles

| Role | Used by | RLS |
|---|---|---|
| owner (`neondb_owner` / RDS master) | migrations, `pnpm seed`, break-glass | bypasses |
| `starfield_app` (`LOGIN`, `NOBYPASSRLS`, not a table owner) | the API at runtime | enforced |

The role is created by a migration (`CREATE ROLE starfield_app NOLOGIN` plus grants on all
tables and sequences, with `ALTER DEFAULT PRIVILEGES` so future tables inherit them). Its login
password is set out of band per stage (Neon console/API; on RDS a one-off `ALTER ROLE` in the
deploy runbook) and stored in the stage secrets stack as `DB_APP_PASSWORD`. Migrations keep
using the owner credentials.

#### 2. Policies

For every table with `workspace_id`:

```sql
ALTER TABLE runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant ON runs
  USING (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid);
```

`workspaces`: `USING (id = current_setting('app.workspace_id', true)::uuid)`.
`users`: no policy (global identities); everything tenant-specific about a user lives in
`memberships`, which is scoped.

With the setting unset `current_setting(..., true)` is NULL, the comparison is NULL, and the
policy admits **no rows**. Forgetting to set the tenant fails closed.

#### 3. One seam: the request-scoped connection

Rather than touching 118 call sites, `getDb()` becomes request-aware through
`AsyncLocalStorage`:

- `requireWorkspace` (after it has resolved membership) wraps the rest of the request in
  `db.transaction(async (tx) => { await tx.execute(sql\`select set_config('app.workspace_id', ${id}, true)\`); return als.run(tx, next); })`.
- `getDb()` returns the transaction from the store when one is active, otherwise the pool.

Handlers do not change. `set_config(..., true)` is transaction-local, so a pooled connection can
never leak a workspace into the next request. The transaction also makes each request's writes
atomic.

Cost: one extra round trip per request (`set_config`) and one connection held for the request's
duration. Pool `max` is 20 per API task; the runs log endpoint, the only long
request, already returns in one page.

#### 4. Paths that are not a tenant request

| Path | Scope | Pool |
|---|---|---|
| `/api/workspaces/:workspace/**` | the resolved workspace | app role, RLS |
| `/api/runner/runs/:id/**` (after token check) | the run's workspace, set from the row | app role, RLS |
| `/api/mcp` (after token check) | the token's workspace, set from the `api_tokens` row | app role, RLS |
| `/api/runner/claim` | cross-tenant by nature (the queue) | owner |
| session lookup, WorkOS callback, invites | pre-tenant | owner |
| scheduler, alert evaluation, GitHub webhook | iterate workspaces; set the tenant per unit of work | owner for the scan, app role inside each unit |
| `/api/staff/**` (admin API) | cross-tenant by nature (it lists every workspace) | owner; no `withTenant`, so no RLS |

Two pools, one per role, both from `createDb`. The owner pool is used only where the table above
says so, and each use is one function with a comment saying why. The runner token lookup needs
the owner pool for the one `select ... where id = ?` that finds the run before the tenant is
known; everything after runs scoped.

#### 5. Tests

- Policy test: seed two workspaces; with `app.workspace_id = A` on the app role, every tenant
  table returns zero rows of B, and an update targeting B's row by id affects zero rows.
- Fail-closed test: on the app role with the setting unset, `select count(*) from runs` is 0.
- Regression: the existing route tests run on the owner pool (`test-setup.ts` sets
  `DB_APP_URL=""`, so `appDb()` falls back to `getSystemDb()`); only `rls.test.ts` connects as
  the app role.

### Setting it up on a new database

1. Migrations create the role, grants and policies (RLS enabled, not forced).
2. As the owner, give the role a password: `ALTER ROLE starfield_app LOGIN PASSWORD '…'`, and set
   `DB_APP_URL` for the API to that connection string (`pnpm secrets:sync` on AWS stages).
   `DATABASE_URL` keeps the owner credentials for migrations and the paths in section 4.
3. With `DB_APP_URL` empty both pools use `DATABASE_URL`; that is for local tests only, since the
   owner bypasses the policies.

### Out of scope

- Per-user or per-project policies. Project access stays in `requireProject`; RLS draws the
  workspace line, the application draws finer lines inside it.
- Column-level secrets. Connection secrets are already outside the database.

## Admin surface

Two narrow doors for the platform team that operates starfield, outside the console. Neither ever
reaches a secret or a workspace's warehouse.

### `/api/staff/*` (writes)

`apps/api/src/routes/staff.ts`. What it is for: pausing or resuming one workspace's runs, and, on
installs that use the trial plan (`NEW_WORKSPACE_PLAN=trial`), raising its limits or extending its
trial, without a code change or a deploy.

- **Authentication is the bearer `STAFF_API_TOKEN`, compared with `sameToken` (constant time), and
  nothing else.** There is no `requireUser` in the file, so no session cookie opens these routes —
  a signed-in workspace owner presenting a valid cookie gets the same 401 as a stranger. This is
  deliberate: an admin tool reachable from a browser tab is an admin tool reachable by anyone
  who gets a session.
- **An unset token closes the surface.** `STAFF_API_TOKEN` empty makes every staff route answer
  **404**, not 401, so a stage that was never given the secret does not admit that `/api/staff/*`
  exists. `sameToken` refuses an empty secret anyway, so the two agree.
- **Cross-tenant on the owner pool, on purpose** (section 4's table). There is no one workspace to
  fence a list of every workspace to. The mitigation is not RLS but the response shape: every
  query names its columns by hand, and the `StaffWorkspace` / `StaffWorkspaceDetail` contracts are
  a slug, a name, counts, dates, the owner's email and the GitHub install state. Never a
  `secret_arn`, a connection detail, a warehouse identifier, a token or a token hash; `staff.test.ts`
  asserts this against the raw response text, so a field added later is caught.
- **Every mutation writes an `audit_events` row** into the workspace's own trail, actor label
  `starfield staff`. The workspace's members can see what an operator changed.
- The token is a stage secret (`APP_SECRET_KEYS`), generated per stage and never in the repository.

### `ops_reader` (reads)

`packages/db/drizzle/0026_ops_reader.sql`. A third database role, for reporting queries from any SQL or BI tool.

| Role | Used by | RLS |
|---|---|---|
| `ops_reader` (`NOLOGIN` until an operator sets a password; `NOBYPASSRLS`) | reporting queries | not reached — it has no direct table access |

- It holds **no privileges in `public`**. 0009's grants and `ALTER DEFAULT PRIVILEGES` name
  `starfield_app`, not this role, so a table or column added later is not exposed by default.
- It reads through an allow-list of `security_barrier` views in the `ops` schema, one per table
  reporting needs: workspaces, memberships, users (id, email, name, created_at), projects,
  environments, jobs, runs, run_steps, usage_records, github_installations, audit_events. Each view names its columns, so widening a table does not widen what the role sees.
- **RLS**: the views are owned by the database owner, which also owns the tables, and a view reads
  its tables as its owner, so the `tenant` policies do not apply and the role sees every workspace
  — which is what it is for. `ops_reader` itself is `NOBYPASSRLS` and can reach no row except
  through a view. If RLS is ever FORCED on the owner, the views return nothing until they are
  given a policy: they fail closed.
- Deliberately never exposed: `connections` (`secret_arn`, `details`), `channels.secret_arn`,
  `sessions`, `invites.token`, `api_tokens`, `service_accounts`, `runs.runner_token_hash`,
  `runs.stored_failures` (it can hold rows sampled from a warehouse), and the
  `environments` fields that name warehouse objects (`database`, `schema`, `role`).

Operating both, and the rules operators work to: [OPERATIONS.md, "Operations
console"](OPERATIONS.md#operations-console).

## API tokens

Agents read a project through the MCP server at `/api/mcp` with a **project API token**, never a
session cookie.

- **Created by a project admin**, in Settings, then Tokens. It is shown once. The database keeps its SHA-256 and a
  display prefix, never the token. Only scopes a route accepts can be chosen: `metrics:read`, which every
  token has, and optionally `models:read` (models, columns, tests, lineage) and `runs:read` (runs, what failed
  in them, failing tests). None of them reads rows from the warehouse.
  Every token expires (30, 90 or 365 days).
- **Checked on every request.** The hash is looked up on the owner pool, the one read that finds
  the tenant. An unknown, expired or revoked token is refused with 401, and a token of another scope or for
  an archived project with 403. Within the MCP server, a tool outside the token's scopes is not listed and is
  answered with the scope it needs. Every read and write after that runs in `withTenant` for the token's workspace, so RLS
  fences it like a browser request. The token's project is the only one it can read.
- **Revoking deletes the row**, so the next request fails; there is no cache.
- **A token is not a user.** It has no membership or role behind it. A user removed from the
  workspace does not take the tokens they created with them; revoke them.
- **Every tool call that is answered is audited** in the workspace's audit log: the token's name, the tool, the
  metric and environment, and the health the answer carried. Creating and revoking tokens are
  audited too.
- **Each token may make 120 calls a minute**, over MCP and plain HTTP together, so an agent stuck in
  a loop cannot keep the API and the compiler busy for everyone. Over that, a call does no work and
  the agent is told how many seconds to wait: as a tool error over MCP, so its model reads it, and as
  429 with `Retry-After` over HTTP. The count is on the token's row, so it holds across API tasks. The
  log gets one line for each minute a token goes over, not one per refused call. An operator can
  change the number for a workspace ([OPERATIONS.md](OPERATIONS.md#plans-and-per-workspace-overrides)).
- **A metric's SQL is written by starfield and run by the agent** (`metric_sql`), so a token never
  reaches the warehouse. The request holds no SQL: filter values are quoted for the warehouse, and
  names must be ones the project defines. The SQL given out is stored with the question. Anyone who
  can read the project sees the same SQL on the metric's page, also when the project's rule holds it
  back from agents: that rule stops an agent quoting a wrong figure, it does not hide the definition.
- **The compiler is a separate process** (`apps/api/metric-compiler`), because it parses projects'
  files and agents' requests with a large library. It gets an empty environment and, in the image,
  its own system user, so it can read neither the API's secrets nor its memory; `doas` lets the API
  start that one command and nothing else. It may use 768 MB, write no files and start no processes.
  It is not cut off from the network, and one process serves every workspace, so it holds the metric
  definitions and table names of the projects asked about most recently.
- **Browsers on other sites are refused.** A request whose `Origin` is not the console's origin
  gets 403, so a page cannot drive the server with a token it got hold of. MCP clients send no
  `Origin`.

## Runner authentication

How a runner proves it may claim work and report on it. The code is
`apps/api/src/routes/runner.ts` (API side) and `apps/runner/starfield_runner/api.py` (client side).

### Why two tokens

Runners are one-shot Fargate tasks (or a long-lived local process) that execute teams' dbt projects.
They talk only to `/api/runner/*`. If one shared secret, `RUNNER_TOKEN`, authorised every call, a
leaked token from any runner could read or write any workspace's run: fake log lines, mark a run
succeeded, or download another project's production manifest.

The fix separates *getting work* from *reporting on it*:

| Token | Who holds it | What it buys | Lifetime |
|---|---|---|---|
| Shared `RUNNER_TOKEN` | every runner task, from Secrets Manager (`starfield-<stage>-secrets`) | one call: `POST /api/runner/claim` | until rotated |
| Per-run token | exactly one runner, in memory only | every call about the run (or connection test) it claimed | until the run finishes, is swept as lost, or 24 h |

A leaked shared token cannot touch a run that another runner holds, but it can claim queued work, and
a claim answers with that run's warehouse profile. Treat it as a credential for every workspace: the
runner removes it from the environment dbt starts with (`dbt_environ` in `dbt_lines.py`), and one-time
claim tokens are on the [roadmap](../ROADMAP.md).

### Lifecycle

1. **Claim.** The runner posts `{runnerId, adapters}` with the shared token. The API atomically
   claims the oldest queued run (or connection test) matching the adapters, mints a token
   (`randomBytes(32)`, base64url), stores `sha256(token)` and `now + 24h` on the row
   (`runs.runner_token_hash`, `runs.runner_token_expires_at`; same columns on `connection_tests`),
   and returns the token in the spec as `runToken` together with the resolved warehouse profile.
   The token is minted only after the profile resolves, so a run that fails at claim ("Could not
   start: …") never carries a token.
2. **Work.** The runner switches clients (`ApiClient.for_work(spec)`) and uses the per-run token for
   steps, logs, results, artifacts, heartbeats and the deferred-CI manifest. The middleware loads
   the run named in the URL, checks hash, expiry and constant-time equality, and hands the row to
   the handler; a token for run A on a URL for run B is a 401.
3. **Finish.** `POST /runs/:id/finish` (or `connection-tests/:id/finish`) clears the hash. The
   scheduler's lost-run sweep (no heartbeat for `LEASE_MS`, 2 min) clears it too, so a runner that
   reconnects after being declared lost cannot write into a run that is already closed.

```
runner                                  API                                   database
  │ POST /claim  (Bearer shared)          │                                       │
  │──────────────────────────────────────▶│ claim FOR UPDATE SKIP LOCKED           │
  │                                       │ mint token, store sha256 + expiry ────▶│
  │◀── spec {runId, runToken, profile…} ──│                                       │
  │ PATCH /runs/:id/steps/1 (Bearer run)  │                                       │
  │──────────────────────────────────────▶│ hash(bearer) == runs.runner_token_hash │
  │ … logs / results / artifacts …        │                                       │
  │ POST /runs/:id/finish (Bearer run)    │ close run, hash := null ──────────────▶│
```

### Endpoints

| Path | Auth |
|---|---|
| `POST /api/runner/claim` | shared token |
| `POST /api/runner/runs/:id/heartbeat` | run token for `:id` |
| `PATCH /api/runner/runs/:id/steps/:index` | run token for `:id` |
| `POST /api/runner/runs/:id/logs` · `/results` · `/artifacts/:name` | run token for `:id` |
| `GET /api/runner/runs/:id/defer-manifest` | run token for `:id`; the API resolves the newest production `manifest.json` *of that run's project* server-side |
| `POST /api/runner/runs/:id/finish` | run token for `:id`; revokes it |
| `POST /api/runner/connection-tests/:id/finish` | the test's own token; revokes it |

There is deliberately no route that lets a runner name an arbitrary run's artifacts.

### Operating notes

- **Rotation.** Rotating the shared token (`starfield/<stage>/runner-token` secret, then redeploy
  api + runner) does not affect runs in flight; their per-run tokens are independent.
- **Protocol version.** Every runner request carries `X-Runner-Protocol` (currently `3`, which
  adds `RunSpec.sample`; a request without the header is treated as protocol 1 and therefore
  refused, `runner.ts:66-76`). A sample run is only handed to a runner on 3 or later, since older
  ones cannot supply its code or its temporary database. The API serves the versions in
  `RUNNER_PROTOCOLS` (`packages/contracts`) and refuses others **at claim** with
  `426 Upgrade Required` and a message naming what it serves, so a runner never learns mid-run.
  The version is recorded on `runs.runner_protocol`; retire a version only when
  `select count(*) from runs where status = 'running' and runner_protocol = <v>` is zero.
  See [Runner protocol versions served](#runner-protocol-versions-served).
- **Deploys.** API and runner ship together. The runner retries transient failures for ~60 s
  (`RETRY_DELAYS` in `api.py`), enough to ride out an API rollout. A protocol change is shipped
  expand-then-contract (`docs/RELEASES.md`): the API serves both versions for one run window
  (24 h), then the old one is removed.
- **Expiry.** 24 h is a ceiling on run duration, not a target; a run past it gets 401s and is
  swept. Raise `RUN_TOKEN_TTL_MS` in `runner.ts` if a legitimate job needs longer.
- **Secrets in logs.** The token travels only in the claim response and the `Authorization`
  header; neither is logged. `RunSpec.runToken` is marked never-log in the contract.
- **Tests.** The protocol test (`apps/api/src/routes/runner.test.ts`) covers claim → run token →
  revoke against a throwaway Postgres; locally, `pnpm dev:runner` exercises the same path.

### Planned

- ECS tasks receive the shared token as an environment secret. Next step: have the launcher
  pass a single-use, run-scoped *claim* token as a container override so the shared secret leaves
  runner tasks entirely; the per-run token model above stays unchanged.
- [Row-level security](#row-level-security) in Postgres (`app.workspace_id` per request) is the
  complementary control on the tenant-facing API.
