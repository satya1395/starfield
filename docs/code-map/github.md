# GitHub: installs, webhooks and check runs in code

This maps the GitHub App integration to functions, call order and rows: linking an installation to a workspace, the
webhook receiver, pull-request and merge runs, check runs, and the per-run clone token. Read it before changing anything
under `apps/api/src/{routes,webhooks,lib}/github.ts` or `lib/checkRuns.ts`. For why the design is this way, and for the
operator steps on GitHub's settings pages, read [GITHUB-APP.md](../GITHUB-APP.md).

## At a glance

```mermaid
sequenceDiagram
  participant GH as GitHub
  participant WH as Webhook route
  participant DB as Postgres
  participant API as Runner API
  participant R as Runner task
  GH->>WH: pull_request opened
  WH->>WH: verify x-hub-signature-256
  WH->>DB: installation id to workspace
  WH->>DB: createRun per enabled pr job
  WH->>GH: POST check-runs status queued
  WH->>DB: runs.check_run_id
  R->>API: POST /api/runner/claim
  API->>GH: mint repo-scoped clone token
  API->>GH: PATCH check in_progress
  API-->>R: RunSpec with repo.token
  R->>GH: git clone then fetch head sha
  R->>API: POST finish with status
  API->>GH: PATCH check completed
```

## Flows

### Install and link a workspace

The tenant boundary is the signed state
([GITHUB-APP.md § Tenancy](../GITHUB-APP.md#which-workspace-owns-an-installation)). The three browser-facing
start routes share [`startFlow`](../../apps/api/src/routes/github.ts#L88); the callback is one handler.

1. **Get started renders the links.** The [`GET …/get-started`](../../apps/api/src/routes/firstRun.ts#L43) handler reads
   the workspace's `github_installations` row (installed means a row with `suspended_at` null) and returns relative
   start URLs from [`installStartUrl`](../../apps/api/src/lib/github.ts#L124),
   [`attachStartUrl`](../../apps/api/src/lib/github.ts#L345) and
   [`manageStartUrl`](../../apps/api/src/lib/github.ts#L339). Each returns null when the stage lacks `GITHUB_APP_SLUG`;
   install and attach also need the App's client id and secret. It does not call GitHub; the repository count is the stored column.
2. **Start route.** [`startFlow`](../../apps/api/src/routes/github.ts#L88) resolves `?workspace=<slug>` plus the
   caller's membership on the owner pool. A non-admin or a deactivated admin is redirected to `get-started?github=forbidden`. The target is
   [`installUrl`](../../apps/api/src/lib/github.ts#L112) or, for attach,
   [`authorizeUrl`](../../apps/api/src/lib/github.ts#L329); both embed a fresh
   [`signedState`](../../apps/api/src/lib/github.ts#L70) (`base64url(json).hmac(SESSION_SECRET)`, 10 minutes). For
   manage, the target becomes the org or user configure page built from the installation row, and the state travels only
   in the cookie. The state is then set as cookie [`STATE_COOKIE`](../../apps/api/src/routes/github.ts#L79)
   (`starfield_gh_state`, HttpOnly, Lax, path `/api/github`, 10 minutes) and the browser is sent to GitHub with a 302.
3. **Callback reads the state.** [`GET /api/github/setup`](../../apps/api/src/routes/github.ts#L151) takes `?state=`
   first, else the cookie, and deletes the cookie before verifying anything.
   [`verifyState`](../../apps/api/src/lib/github.ts#L82) returns the workspace id or null.
   [`unverifiedWorkspaceId`](../../apps/api/src/routes/github.ts#L46) decodes an invalid state only to choose where to
   redirect. With no verified state, or no membership, the result is `?github=expired`, or the web root when nothing
   names a workspace. A non-admin or a deactivated admin gets `?github=forbidden`.
4. **Person check.** When the redirect carries `code`,
   [`exchangeUserCode`](../../apps/api/src/lib/github.ts#L274) then
   [`userInstallations`](../../apps/api/src/lib/github.ts#L296) produce `mine`. Any error is swallowed to null. The user
   token is not stored ([§5c](../GITHUB-APP.md#the-person-not-only-the-installation)).
5. **Attach flow (no `installation_id`).** Without `mine` the result is `expired`. Otherwise every claimed installation
   id across all workspaces is loaded on the owner pool and filtered out of `mine`. Exactly one must remain; zero gives
   `?github=none`, several give `?github=several`
   ([§5d](../GITHUB-APP.md#attaching-an-installation-made-on-github)).
6. **Ownership and proof.** A row for this id owned by another workspace gives `?github=taken`. If the row is not
   already this workspace's, the id must be in `mine`, else `?github=unverified`, logged.
   An update to an installation the workspace already owns passes with no code
   ([§5b′](../GITHUB-APP.md#install-versus-update-at-the-setup-callback)).
7. **Ask GitHub, then write.** [`getInstallation`](../../apps/api/src/lib/github.ts#L252) (App JWT) and
   [`countRepositories`](../../apps/api/src/lib/github.ts#L366) run before any write. Then, in one
   [`withTenant`](../../apps/api/src/db.ts#L49) transaction: delete this workspace's rows for other installation ids;
   upsert `github_installations` on `installation_id`; disconnect the projects on another installation id; re-link every
   non-sample project whose `installation_id` is null when [`repositoryReachable`](../../apps/api/src/lib/github.ts#L422) succeeds (sets `installation_id`,
   clears `github_disconnected_at`); insert a `REPO` audit event. The redirect is `?github=connected`.
8. **Web.** The `github` search param is parsed by the section route's
   [`search`](../../apps/web/src/routes/w.$workspace._ws.$section.tsx#L14) schema and toasted by
   [`GetStartedPage`](../../apps/web/src/features/workspace/GetStartedPage.tsx#L101).

**Wizard search and probe.** [`NewProjectWizard`](../../apps/web/src/features/workspace/NewProjectWizard.tsx#L68) calls
[`githubReposQuery`](../../apps/web/src/lib/api/queries.ts#L1107), only once Get started says installed, and
[`githubDbtProbeQuery`](../../apps/web/src/lib/api/queries.ts#L1118). On the API, both routes go through
[`installationOf`](../../apps/api/src/routes/github.ts#L59) (404 with no row, 409 when suspended).
[`searchRepositories`](../../apps/api/src/lib/github.ts#L378) pages `/installation/repositories` (at most 5 pages of
100) for `selected`, or uses `/search/repositories` with `org:` or `user:` for `all`.
[`probeDbtProject`](../../apps/api/src/lib/github.ts#L451) tries the given subdirectory, the root, `dbt/` and
`transform/`; the first hit wins and `name:`/`profile:` are read by regex. The wizard adopts the probe's subdirectory.
[`POST …/projects`](../../apps/api/src/routes/workspaceAdmin.ts#L396) re-checks that the installation belongs to the
workspace, is not suspended and can reach the repository, then stores `projects.installation_id`, the environments the
wizard sent, and a `repositories` row.

### Pull request and merge runs

1. **Receive.** [`webhookRoutes`](../../apps/api/src/webhooks/github.ts#L225) reads the raw body.
   [`verify`](../../apps/api/src/webhooks/github.ts#L33) checks `x-hub-signature-256` with a timing-safe compare: 400
   when `GITHUB_WEBHOOK_SECRET` is unset, 401 on mismatch. `ping` returns ok. Events other than `installation`,
   `installation_repositories`, `pull_request` and `push` return `{ ignored }` with 200.
2. **Resolve the tenant.** [`installationRow`](../../apps/api/src/webhooks/github.ts#L78) looks up
   `payload.installation.id` on the owner pool. With no row the event is ignored with 200. A webhook never creates or
   attaches a row.
3. **Filter.** For `push`: only `refs/heads/*`, not `deleted`, `after` a 40-hex SHA. For `pull_request`: only `opened`,
   `synchronize` and `reopened`. `closed` is ignored, so nothing drops the PR schema. A pull request from a fork is
   never built: the run would execute a stranger's code with the CI environment's warehouse login.
4. **Match projects and jobs.** Inside `withTenant(row.workspaceId)`,
   [`projectsOn`](../../apps/api/src/webhooks/github.ts#L268) matches `repo_full_name` plus `repo_branch`: the PR's base
   ref, or the pushed branch. "Production branch" means `projects.repo_branch`.
   [`jobsOn`](../../apps/api/src/webhooks/github.ts#L282) returns enabled jobs with trigger `pr` or `merge`.
5. **Queue.** [`buildPullRequest`](../../apps/api/src/webhooks/github.ts#L367) and
   [`buildMerge`](../../apps/api/src/webhooks/github.ts#L321) call [`createRun`](../../apps/api/src/routes/runs.ts#L43)
   per job. PR runs get kind `ci`, the full head SHA, the PR title and `prNumber`. Merge runs get kind `merge`, `after`
   and the first line of the commit message. `createRun` calls [`assertCanRun`](../../apps/api/src/lib/plan.ts#L121),
   inserts `runs` (queued) and `run_steps`, and defers `launchRunners` with
   [`afterCommit`](../../apps/api/src/db.ts#L79).
6. **Open the check.** [`openCheck`](../../apps/api/src/lib/checkRuns.ts#L71) runs for each queued run
   once the delivery's transaction has committed. A runner may have claimed the run by then, so it reads the run's
   status when it stores the check id and brings the check up to date.
7. **Trial exhausted.** A 402 from `createRun` is caught per job and written to the delivery log; any other error is
   rethrown and becomes a 500 to GitHub. [`recordDelivery`](../../apps/api/src/webhooks/github.ts#L297) prepends to
   `repositories.deliveries` (last 20). The response is 202 with the created run numbers.
8. **Environment and schema.** Jobs pick the environment.
   [`assertTriggerEnvironment`](../../apps/api/src/routes/jobs.ts#L275) allows `pr` jobs only on the `ci` environment
   and keeps every other trigger off it. At claim, [`buildSpec`](../../apps/api/src/routes/runner.ts#L415) replaces
   `{number}` in the environment's schema with `run.prNumber ?? run.number`. The wizard defaults the CI schema to
   `pr_{number}`, and [`ciSchemaFor`](../../apps/api/src/routes/workspaceAdmin.ts#L295) appends `_<project>` when
   another CI environment on the same connection already uses that schema. More on runs in [runs.md](runs.md); job
   triggers are in [jobs-scheduling-alerts.md](jobs-scheduling-alerts.md).
9. **Clone.** [`buildSpec`](../../apps/api/src/routes/runner.ts#L415) refuses a project with `github_disconnected_at`.
   It mints [`cloneToken`](../../apps/api/src/lib/github.ts#L223) (one repository, `contents: read`) when
   `installation_id` is set; a failure throws a 400 that the claim loop turns into
   [`failUnstartableRun`](../../apps/api/src/routes/runner.ts#L377). `repo.sha` is sent only for `ci`/`merge` runs with
   a 40-hex SHA. The runner's [`prepare_workspace`](../../apps/runner/starfield_runner/executor.py#L186) prefers
   `repo.token` over `GITHUB_TOKEN`, puts it in the URL as `x-access-token`, runs a shallow clone of `repo_branch` and
   then `git fetch`/`checkout` of the SHA, and filters output through
   [`redact_secrets`](../../apps/runner/starfield_runner/executor.py#L85).

### Check runs

Every function in `checkRuns.ts` loads the project and workspace through
[`context`](../../apps/api/src/lib/checkRuns.ts#L25). It does nothing when the project has no `installation_id`, and it
logs GitHub errors without throwing. Tokens come from [`checksToken`](../../apps/api/src/lib/github.ts#L515): one
repository, `checks: write`.

1. **Queued.** [`openCheck`](../../apps/api/src/lib/checkRuns.ts#L71), called only by the webhook (PR and merge):
   [`createCheckRun`](../../apps/api/src/lib/github.ts#L524) with name `starfield / <project slug>`, the head SHA,
   `details_url` pointing at the run page and `external_id` = `runs.id`. It then writes `runs.check_run_id` and
   `check_head_sha`.
2. **In progress.** [`startCheck`](../../apps/api/src/lib/checkRuns.ts#L102), called by `buildSpec` after the run row
   gets `started_at` and the runner token. It is skipped when `check_run_id` is null.
3. **Completed.** [`completeCheck`](../../apps/api/src/lib/checkRuns.ts#L94) maps status through
   [`conclusionOf`](../../apps/api/src/lib/checkRuns.ts#L18) (`succeeded`→success, `warning`→neutral,
   `cancelled`→cancelled, anything else→failure). `couldNotStart` forces `action_required`. It is called from:
   - [`POST /api/runner/runs/:id/finish`](../../apps/api/src/routes/runner.ts#L783), with the runner's status and
     summary;
   - [`failUnstartableRun`](../../apps/api/src/routes/runner.ts#L377), with `couldNotStart`, both from the claim loop
     (bad spec, disconnected repository, token mint) and from the scheduler's launch give-up in
     [`launchForQueued`](../../apps/api/src/scheduler/index.ts#L276);
   - [`closeLostRun`](../../apps/api/src/scheduler/index.ts#L166), as `failed`, so the conclusion is `failure`, not
     `action_required`.

## State and data

| Where | What | Written by |
|---|---|---|
| [`github_installations`](../../packages/db/src/schema.ts#L926) | PK `installation_id` (GitHub's id, so one workspace per installation); `workspace_id`, `account_login`, `account_type`, `repository_selection`, `repository_count`, `suspended_at`, `connected_by` | setup callback (insert/upsert, deletes the workspace's other rows); `installation` webhook (patch; `deleted` removes it); `installation_repositories` (count) |
| [`projects`](../../packages/db/src/schema.ts#L194) `.installation_id`, `.github_disconnected_at` | the installation to mint clone and check tokens from; set when the repository left the installation | project create; setup re-link; `installation` `deleted` (nulls id, sets disconnected); `installation_repositories` removed/added |
| `projects.repo_full_name`, `repo_branch`, `repo_subdirectory` | what webhooks match on and what the runner clones | wizard; Repository page ([`PUT …/repository/settings`](../../apps/api/src/routes/projectSettings.ts#L447)) |
| [`runs`](../../packages/db/src/schema.ts#L343) `.kind`, `.git_sha`, `.pr_number`, `.check_run_id`, `.check_head_sha` | `ci`/`merge` run identity and the check to PATCH | `createRun`, `openCheck` |
| [`environments`](../../packages/db/src/schema.ts#L257) kind `ci` | schema template with `{number}`, `contributes_to_lineage=false` | project create, from wizard input |
| [`repositories`](../../packages/db/src/schema.ts#L714) `.deliveries` | last 20 webhook outcomes per project | `recordDelivery` |
| `starfield_gh_state` cookie | signed state, path `/api/github`, 10 min | `startFlow`; deleted by the callback |
| process memory [`tokens`](../../apps/api/src/lib/github.ts#L187) | installation tokens keyed `installationId:JSON(scope)`, reused until 60 s before expiry | [`installationToken`](../../apps/api/src/lib/github.ts#L196); cleared per installation by [`forgetInstallationTokens`](../../apps/api/src/lib/github.ts#L232) on any `installation` event |

No token, repository list or code is persisted. The run's clone token lives only in the `RunSpec`.

## Invariants and gotchas

- **Webhooks learn the tenant from `installation.id` on the owner pool, then do every write inside `withTenant`.**
  Unknown installations get a 200 `ignored`. That includes `installation.created` for an installation the setup callback
  has not attached yet: only the callback writes the row.
- **No idempotency on deliveries.** `x-github-delivery` is never read. A redelivery, or `reopened` after `opened`,
  queues new runs and opens new checks. Superseded PR runs are not cancelled: they build one after the other
  ([`waitsForPullRequest`](../../apps/api/src/lib/runQueue.ts#L11)), because they share a schema, and every PR job in a project posts a
  check with the same name.
- **Checks are posted after the runs commit**, because GitHub cannot take one back. If the API stops in between, the run
  builds without a check.
- **Cancelling a queued CI run** (the [`…/runs/:runId/actions`](../../apps/api/src/routes/runs.ts#L824) `cancel` case)
  sets `cancelled` without `completeCheck`, so its check stays `queued`. A running run is cancelled through the runner
  and completes normally.
- **Webhook matching ignores `paused`, `archived` and `github_disconnected_at`.** A disconnected project still gets
  queued runs, which then fail at claim with `action_required`.
- **Changing `repo_branch` on the Repository page** changes which PR bases and pushes match. Nothing re-probes or
  re-verifies the repository.
- **`userCanAccessInstallation` is exported but unused**; the setup callback inlines the check.
- **GitHub failures in the setup callback throw** (`getInstallation`, `countRepositories`, `installationToken`). The
  browser then gets the API's JSON error, not a `?github=` redirect. [`call`](../../apps/api/src/lib/github.ts#L140)
  maps 401/403/404 to 400 "not reachable through the installation", a rate-limited 403 to 429, and anything else to
  502. A network rejection is not wrapped.
- **The API redirects `?github=forbidden`**, but the web's
  [`search.github`](../../apps/web/src/routes/w.$workspace._ws.$section.tsx#L22) enum does not include it.
- **The wizard's "Manage" link uses [`githubManageUrl`](../../apps/web/src/lib/github.ts#L4) directly, not
  `manageUrl`.** Save there returns to the callback with no state or cookie, lands on the web root and attaches nothing.
  Get started uses `manageUrl`.
- **Replacing an installation disconnects the projects the new one cannot reach.** Their `installation_id` is cleared, so
  no clone token is minted from an installation the workspace no longer owns.
- **Suspension is not checked at claim.** A suspended installation fails at `cloneToken` with GitHub's message, prefixed
  "GitHub installation token:".

## Where to change things

- **Handle a new webhook event**: subscribe the App on each stage
  ([App settings](../GITHUB-APP.md#creating-the-app-for-a-stage)); add a branch and payload type in
  [`webhookRoutes`](../../apps/api/src/webhooks/github.ts#L225), resolving the tenant with `installationRow` and writing
  inside `withTenant`; add a case using the [`webhook`](../../apps/api/src/routes/github.test.ts#L164) helper in
  `github.test.ts`.
- **Drop the PR schema when a pull request closes**: handle `pull_request` `closed` in
  [`webhookRoutes`](../../apps/api/src/webhooks/github.ts#L225), find the project's `ci` environment and apply the same
  `{number}` substitution as [`buildSpec`](../../apps/api/src/routes/runner.ts#L415). Warehouse DDL belongs to the
  runner, so it needs a new run kind or command; see [runs.md](runs.md).
- **Change a check's name, text or conclusion mapping**: [`conclusionOf`](../../apps/api/src/lib/checkRuns.ts#L18) and
  `completeCheck`, then update the assertions in the `check runs on pull requests` block of
  [`github.test.ts`](../../apps/api/src/routes/github.test.ts#L678). Closing checks for cancelled queued runs belongs in
  the `cancel` case of [`…/actions`](../../apps/api/src/routes/runs.ts#L824).
- **Add a GitHub API call or token scope**: add a function in `lib/github.ts` that goes through
  [`call`](../../apps/api/src/lib/github.ts#L140) and a scoped `installationToken`, never `fetch` in a route. Extend the
  fake in [`github.test.ts`](../../apps/api/src/routes/github.test.ts#L115). A new App permission means re-consent from
  every installed org.
- **Add a setup-callback outcome**: [`GET /api/github/setup`](../../apps/api/src/routes/github.ts#L151), the
  [`search.github`](../../apps/web/src/routes/w.$workspace._ws.$section.tsx#L22) enum, the toast in
  [`GetStartedPage`](../../apps/web/src/features/workspace/GetStartedPage.tsx#L101), and tests under
  `connecting an installation`.
- **Change where the probe looks for `dbt_project.yml`**: the `candidates` list in
  [`probeDbtProject`](../../apps/api/src/lib/github.ts#L451), then the probe tests in
  [`github.test.ts`](../../apps/api/src/routes/github.test.ts#L485).
- **Deduplicate webhook deliveries**: read `x-github-delivery` in
  [`webhookRoutes`](../../apps/api/src/webhooks/github.ts#L225) and store it in a new table with a migration in
  `packages/db`. The tenant scope and RLS rules are in [auth-and-tenancy.md](auth-and-tenancy.md).

## Tests

- [`apps/api/src/routes/github.test.ts`](../../apps/api/src/routes/github.test.ts#L236): signed state, the setup
  callback (admin, expired, cookie fallback, person check, attach none/several, taken, re-link), live search and probe,
  project creation, installation webhooks, PR and merge check lifecycle, and clone token and disconnected project at
  claim. GitHub is faked through [`setGithubFetchForTests`](../../apps/api/src/lib/github.ts#L21). The suite skips when
  the database is unreachable, and fails instead when `TEST_DATABASE_URL` is set.
- [`apps/api/src/test-setup.ts`](../../apps/api/src/test-setup.ts#L28): a throwaway RSA App key, client id and webhook
  secret, so a stage's `.env` never leaks into tests.
- [`apps/api/src/routes/runner.test.ts`](../../apps/api/src/routes/runner.test.ts#L152): the reason shown for a failed
  clone step.
- [`apps/runner/tests/test_clone_token.py`](../../apps/runner/tests/test_clone_token.py#L55) and
  [`test_clone_failure.py`](../../apps/runner/tests/test_clone_failure.py#L83): the spec token beats `GITHUB_TOKEN` and
  never reaches a log line.
- Web: [`GetStartedPage.test.tsx`](../../apps/web/src/features/workspace/GetStartedPage.test.tsx#L82) and
  [`NewProjectWizard.test.tsx`](../../apps/web/src/features/workspace/NewProjectWizard.test.tsx#L51), against MSW
  handlers in `apps/web/src/mocks/handlers.ts`.
- Not covered: the lost-runner and could-not-start check conclusions, 402 skips, and redelivery.
