# apps/api

Hono on Node 22: HTTP API, auth, runner protocol, GitHub webhooks, in-process scheduler and alerts.
Maps: [auth and tenancy](../../docs/code-map/auth-and-tenancy.md), [runs](../../docs/code-map/runs.md),
[GitHub](../../docs/code-map/github.md), [jobs, scheduling, alerts](../../docs/code-map/jobs-scheduling-alerts.md).
Every route and the contracts it parses: [docs/generated/api-routes.md](../../docs/generated/api-routes.md).
Every route is also registered as an OpenAPI operation (`src/lib/openapi.ts`'s `defineRoute` +
`newRouter`, same `@hono/zod-openapi` mechanism as the rest of the app), merged at
`GET /api/openapi.json`. A new route needs a `defineRoute(...)` call alongside it — copy the
pattern from a neighboring route in the same file — and, if its handler does its own tolerant
parsing (`safeParse`, a `.catch()` fallback, a bespoke error message) rather than a bare
`Contract.parse(...)`, leave that route's `query`/`body` unset (see the comment at the top of
`src/lib/openapi.ts`) so the library's validator cannot pre-empt the handler's own error response.

## Commands

- `pnpm --filter @starfield/api test` needs `TEST_DATABASE_URL`; stop any local runner first.
- A test that overrides `process.env` (WorkOS keys, secrets prefix, scheduler token) must set the
  values, call `vi.resetModules()`, and only then `await import("../app")`: `env.ts` parses
  `process.env` once per module registry and an earlier file in the worker may already have loaded
  it. The full suite runs together in CI, so this is enforced by CI.
- After adding or moving a route, run `pnpm docs:gen` from the root.
- `metric-compiler/` is a Python project of its own (MetricFlow, for `metric_sql` and a metric's page): `uv sync` in it
  once, `uv run pytest -q` after a change. The API's test that compiles a metric skips without it,
  except in CI. Never pass text from a request into its SQL: `literal()` writes every value.

## Tenancy (read before writing a query)

- `getDb()` inside `withTenant` is the tenant transaction on the RLS-enforced role. Outside a
  scope it is the owner pool with no warning, and RLS does not apply. Use `getSystemDb()` for
  deliberate pre-tenant reads (slug and membership lookup, sessions, invite tokens, run tokens,
  webhook installation lookup) so they are easy to find.
- Tests run on the owner connection (`test-setup.ts` sets `DB_APP_URL=""`); only `rls.test.ts`
  uses the app role. A missing `workspace_id` filter passes CI, so always filter explicitly.
- A workspace request is one transaction. A thrown `HTTPException` (including a 402 from a plan
  check) rolls back every earlier write, audit rows included: run `assertCan*` before the first
  write, send side effects through `afterCommit`, and do not catch SQL errors inside the scope.
- A handler that waits on something slow (the metric compiler) must not hold that transaction: guard it
  with `requireProjectUnscoped` and open `withTenant` around each of its own reads.
- Background loops open `withTenant(row.workspaceId, …)` per unit of work and catch 402s there.
  Nesting `withTenant` for a different workspace throws.
- Middleware order is `requireUser` → `requireWorkspace` → `requireProject` → `requireProjectRole`
  (or `requireWorkspaceAdmin`). Out of order it fails with a 500. `can()` in contracts' `authz.ts` is
  not called at runtime: a route is protected only by its guard, so add the role guard on every
  mutation.
- `users` and `sessions` have no RLS; reach user data through `memberships`.

## Runs, webhooks, scheduler

- `createRun` (`routes/runs.ts`) is the only way to start a run and throws 402 when the trial is
  spent; callers that start several runs catch it per run.
- Every path that finishes a run must also call `completeCheck`; check-run helpers never throw and
  skip projects without an installation.
- All GitHub HTTP goes through `lib/github.ts` (`call` with an installation token); tests fake it
  with `setGithubFetchForTests`. A direct `fetch` reaches the network in tests. GitHub writes cannot
  be rolled back, so do them after commit where possible.
- Webhooks resolve the tenant from `installation.id` and never create or attach installations; only
  the signed-state setup callback does. Deliveries are not deduplicated.
- The scheduler advances `jobs.nextRunAt` before calling `createRun`; keep that order, it is what
  prevents double runs.
- The tick's clock is EventBridge Scheduler on every AWS stage: it calls
  `POST /api/internal/scheduler/tick` (token from `SCHEDULER_TOKEN`) once a minute. The in-process
  timer runs only when `SCHEDULER_IN_PROCESS` says so — on by default for `STAGE=local` alone.
  `tick()` itself is unchanged and still advisory-locked; do not add work that assumes 30 s.
- Alert evaluation runs after commit and after the response; tests rely on
  `drainAlertEvaluations` (called in `test-setup.ts`).

## Config

- A new env var goes in `Env` (`src/env.ts`). If it is a secret it also needs the four-step secret
  change in [infra/cdk/CLAUDE.md](../../infra/cdk/CLAUDE.md), or the API fails at boot on the stages.
- Dev login is on whenever `NODE_ENV` is not `production` (`AUTH_DEV_LOGIN` defaults to true).
- A workspace package the API starts importing needs a `COPY` line in `Dockerfile`.
