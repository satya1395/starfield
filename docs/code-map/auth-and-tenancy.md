# Auth and tenancy: who is asking, what they may touch

How a request becomes a signed-in user, a workspace member with a project role, and a database transaction fenced to one
workspace. Read this before adding a route, a table, a background job that touches tenant rows, or anything that runs
before the workspace is known (sign-in, invitations, workspace creation).

## At a glance

```mermaid
sequenceDiagram
    participant B as Browser
    participant M as API middleware
    participant S as System pool
    participant T as withTenant
    participant A as App pool
    B->>M: GET /api/workspaces/acme/projects/x/runs with cookie
    M->>M: requireUser verifies signed cookie
    M->>S: currentUser - sessions join users
    S-->>M: user, or null which is 401
    M->>S: requireWorkspace - workspace by slug join membership
    S-->>M: no row or deprovisioned is 403
    M->>T: withTenant with the workspace id
    T->>A: BEGIN, set_config app.workspace_id
    M->>A: requireProject - project by slug, then grants
    A-->>M: no project is 404, no role is 403
    M->>M: requireProjectRole compares rank
    M->>A: handler queries through getDb, fenced by RLS
    T->>A: COMMIT, then afterCommit hooks run
    M-->>B: JSON response
```

## Step by step

1. **Sign-in starts.** The web sign-in screen asks [`/api/auth/providers`](../../apps/api/src/auth/routes.ts#L97) which
   methods exist. WorkOS is on when both `WORKOS_CLIENT_ID` and `WORKOS_API_KEY` are set
   ([`workosEnabled`](../../apps/api/src/env.ts#L156)); dev login is on when `NODE_ENV` is not production and
   `AUTH_DEV_LOGIN` is `"true"`, which is its default ([`devLoginEnabled`](../../apps/api/src/env.ts#L155)).
   [`GET /api/auth/login`](../../apps/api/src/auth/routes.ts#L113) redirects to AuthKit, packing `next` and `invite`
   into a base64url JSON `state`.
2. **WorkOS callback.** [`GET /api/auth/callback`](../../apps/api/src/auth/routes.ts#L136) turns an `error` query or a
   failed code exchange into a redirect to `/sign-in?reason=denied` with a fixed sentence from
   [`deniedRedirect`](../../apps/api/src/auth/routes.ts#L49), never the provider's text. On success it upserts `users`
   by email (a returning email gets its `workos_user_id` and name overwritten), runs domain join only when WorkOS says
   `email_verified`, creates a session, and redirects via [`landing`](../../apps/api/src/auth/routes.ts#L33): an invite
   token wins over `next`, and [`parseState`](../../apps/api/src/auth/routes.ts#L16) drops any `next` that is not
   app-relative (`//host` included).
3. **Dev login.** [`POST /api/auth/dev-login`](../../apps/api/src/auth/routes.ts#L99) returns 404 unless dev login is
   enabled, looks up an existing seeded user by email (no user creation, 400 if missing), runs domain join without any
   verification check, and sets the cookie.
4. **Domain join.** [`joinByDomain`](../../apps/api/src/auth/routes.ts#L63) finds workspaces with
   `join_policy = 'domain'` and a matching `join_domain` where the user has no membership, on the system pool, then
   inserts a `member` membership inside `withTenant` for each. Free-mail domains never match
   ([`isPublicEmailDomain`](../../packages/contracts/src/index.ts#L235)).
5. **Session cookie.** [`createSession`](../../apps/api/src/auth/session.ts#L10) inserts a `sessions` row and sets
   `starfield_session` ([`COOKIE`](../../apps/api/src/auth/session.ts#L7)) to the row id, HMAC-signed with
   `SESSION_SECRET`: httpOnly, `SameSite=Lax`, `Secure` only when `isProd`, 14-day max-age
   ([`TTL_MS`](../../apps/api/src/auth/session.ts#L8)). There is no sliding renewal.
   [`destroySession`](../../apps/api/src/auth/session.ts#L27) deletes the row and the cookie; expired rows are otherwise
   never deleted.
6. **Who is asking.** [`requireUser`](../../apps/api/src/lib/context.ts#L27) calls
   [`currentUser`](../../apps/api/src/auth/session.ts#L34), which verifies the signature, joins `sessions` to `users`
   and rejects an expired row; failure is 401 ([`unauthorized`](../../apps/api/src/lib/http.ts#L4)). This runs outside
   any tenant scope, so `getDb()` here is the owner pool.
7. **Which workspace.** [`requireWorkspace`](../../apps/api/src/lib/context.ts#L59) reads the `:workspace` slug joined
   to the caller's membership, still on the owner pool. An unknown slug and a non-member both get 403 ("not a member"),
   so slugs cannot be probed; a `deprovisioned_at` membership is 403. It sets `c.var.tenant` and then wraps **the rest
   of the request** in [`withTenant`](../../apps/api/src/lib/context.ts#L62).
8. **The tenant transaction.** [`withTenant`](../../apps/api/src/db.ts#L49) opens one transaction on the app pool
   ([`appDb`](../../apps/api/src/db.ts#L33)), runs `set_config('app.workspace_id', id, true)` (transaction-local), and
   stores the transaction in `AsyncLocalStorage`. Inside it [`getDb`](../../apps/api/src/db.ts#L26) returns that
   transaction; outside it `getDb()` returns the owner pool. Nesting for the same workspace reuses the scope, for another
   throws. [`afterCommit`](../../apps/api/src/db.ts#L79) hooks run after commit, never after a throw.
9. **Which project and role.** [`requireProject`](../../apps/api/src/lib/context.ts#L74) loads `:project` by slug inside
   the workspace (404 if absent). Workspace `owner`, `admin` and `service` memberships get project `admin`; `member`s
   get the highest of their direct `project_grants` row and any grant whose `group_name` is in `memberships.groups`;
   none is 403. It sets `c.var.project` and `c.var.projectRole`.
   [`requireProjectUnscoped`](../../apps/api/src/lib/context.ts#L130) does steps 7 and 9 in a transaction that ends
   before the handler starts, for a handler that waits on something slow (a metric's SQL). That handler must open
   `withTenant` around its own reads.
10. **Action checks.** [`requireProjectRole`](../../apps/api/src/lib/context.ts#L137)`("developer" | "admin")` guards
    project mutations by rank ([`roleRank`](../../apps/api/src/lib/context.ts#L65)).
    [`requireWorkspaceAdmin`](../../apps/api/src/lib/context.ts#L147) allows only `owner`/`admin` memberships. Route
    files compose them as `requireUser, requireWorkspace[, requireProject][, requireProjectRole(...)]`, or via the
    [`guard` / `admin`](../../apps/api/src/routes/workspaceAdmin.ts#L139) tuples in `workspaceAdmin.ts`. Which guard
    each kind of mutation carries:

    | Mutation | Guard | Where |
    |---|---|---|
    | Create, edit, pause/resume, delete a job; Run now; cancel and re-run | `requireProjectRole("developer")` | [jobs.ts](../../apps/api/src/routes/jobs.ts#L337), [runs.ts](../../apps/api/src/routes/runs.ts#L829) |
    | Quality rules and model writes | `requireProjectRole("developer")` | [quality.ts](../../apps/api/src/routes/quality.ts#L287), [models.ts](../../apps/api/src/routes/models.ts#L554) |
    | Project settings, environments, access | `requireProjectRole("admin")` | [projectSettings.ts](../../apps/api/src/routes/projectSettings.ts#L248) |
    | Every read of a project | `requireProject` only (viewer is enough) | jobs, runs, models, lineage |

    The resolved role is also returned to the browser as [`ProjectDetail.role`](../../packages/contracts/src/index.ts#L371)
    ([`GET .../projects/:project`](../../apps/api/src/routes/projects.ts#L42)), so the console can hide the controls a
    viewer would only get a 403 from. It is a display hint; the guard above is the enforcement.
    | Members, connections, channels, projects, governance | `requireWorkspaceAdmin` (the `admin` tuple) | [workspaceAdmin.ts](../../apps/api/src/routes/workspaceAdmin.ts#L140) |
    | Anything that grants or removes the **owner** role | `requireOwner` inside the handler, on top of the admin tuple | [workspaceAdmin.ts](../../apps/api/src/routes/workspaceAdmin.ts#L146) |
11. **Errors.** Middleware throws `HTTPException`s; [`createApp`](../../apps/api/src/app.ts#L34)'s `onError` turns them
    into `{ message }` with the status. A throw inside the tenant scope rolls back every write the request made.
12. **Plan limits.** Trial workspaces are refused with 402 from [`planLimit`](../../apps/api/src/lib/plan.ts#L17).
    [`assertCanRun`](../../apps/api/src/lib/plan.ts#L121) is the first line of
    [`createRun`](../../apps/api/src/routes/runs.ts#L43), so every run path (Run now, scheduler, PR/merge webhooks, the
    sample) hits it; [`assertCanCreateProject`](../../apps/api/src/lib/plan.ts#L141) is called from
    [`POST .../projects`](../../apps/api/src/routes/workspaceAdmin.ts#L396) and
    [`assertCanAddEnvironment`](../../apps/api/src/lib/plan.ts#L181) from project settings. Usage comes from
    [`planOf`](../../apps/api/src/lib/plan.ts#L75), which counts `usage_records` written by
    [`recordRunUsage`](../../apps/api/src/lib/plan.ts#L199) and excludes sample projects and `ci` environments. The
    scheduler and the GitHub webhook catch a 402 and skip that unit of work.
13. **Per-workspace overrides.** Every one of those checks reads `workspaces.overrides`
    **before** `TRIAL_LIMITS`, so one workspace's limit is a row, not a deploy. Precedence, in one line:
    override → column → `TRIAL_LIMITS` default.

    | Question | Answered by | Order |
    |---|---|---|
    | Is this plan limited at all? | [`planKindOf`](../../apps/api/src/lib/plan.ts#L36) | `overrides.plan` (`trial`/`paid`/`internal`), then `workspaces.plan` (`trial`/`team`). Only `trial` is limited |
    | How many projects / repositories / environments / compute minutes? | [`limitsOf`](../../apps/api/src/lib/plan.ts#L44) | `overrides.<name>`, then `TRIAL_LIMITS.<name>` — same names in both |
    | When does the trial end? | [`trialEnd`](../../apps/api/src/lib/plan.ts#L58) | `overrides.trialEndsAt`, then `workspaces.trial_ends_at`, then `created_at + 30d` |
    | May this workspace run at all? | [`assertCanRun`](../../apps/api/src/lib/plan.ts#L121) | `overrides.runsPaused` first, **on every plan**, refused with the same 402 and the [`RUNS_PAUSED`](../../apps/api/src/lib/plan.ts#L67) sentence |

    The column is validated by [`WorkspaceOverrides`](../../packages/contracts/src/index.ts#L2374), never by the
    database, and [`overridesOf`](../../apps/api/src/lib/plan.ts#L25) treats a row that does not parse as *no*
    overrides: a hand-written SQL typo must not be the thing that opens a limit. Nothing in the console reads or
    writes this column — it reaches the product only as the numbers `planOf` already returned.
14. **Staff surface.** [`/api/staff/*`](../../apps/api/src/routes/staff.ts#L1) is the operator's API:
    list and inspect workspaces, patch their overrides, extend a trial, pause and resume runs. It is authenticated by
    the bearer `STAFF_API_TOKEN` alone ([`requireStaff`](../../apps/api/src/routes/staff.ts#L52), `sameToken`), never by
    a session — a signed-in owner presenting a cookie gets 401 — and an unset token makes every route **404**, so a
    stage without the secret does not admit the surface exists. These routes are cross-tenant by nature and run on the
    owner/system pool with no `withTenant` and therefore no RLS; they are listed in
    [SECURITY.md §4](../SECURITY.md#4-paths-that-are-not-a-tenant-request). Every mutation writes an `audit_events` row
    into that workspace's own trail with actor label `starfield staff`. Operating it: [OPERATIONS.md, "Operations
    console"](../OPERATIONS.md#operations-console).
15. **Runner calls.** The runner does not use cookies. [`requireRunner`](../../apps/api/src/routes/runner.ts#L57)
    (shared `RUNNER_TOKEN`) guards only `/api/runner/claim`;
    [`requireRunToken`](../../apps/api/src/routes/runner.ts#L102) guards `/api/runner/runs/:id/*`: it loads the run on
    the system pool, compares the SHA-256 of the bearer with `runs.runner_token_hash` in constant time, checks expiry,
    then runs the handler inside `withTenant(run.workspaceId)`. Tokens come from
    [`mintRunToken`](../../apps/api/src/routes/runner.ts#L88) at claim. Protocol and lifecycle: [runs.md](runs.md),
    [SECURITY.md runner authentication](../SECURITY.md#runner-authentication).
16. **Agents: project API tokens and the MCP server.** An agent presents a project token instead of a cookie.
    - *Create and revoke.* Project admins use `create_token` and `revoke_token` in
      [`POST …/settings/actions`](../../apps/api/src/routes/projectSettings.ts#L688). Only a scope in
      [`PROJECT_TOKEN_SCOPES`](../../packages/contracts/src/index.ts#L1960) (`metrics:read`, `models:read`, `runs:read`)
      and a lifetime in `TOKEN_EXPIRY_DAYS` are accepted. A token holds one or more scopes, stored space-separated in
      `api_tokens.scope`; `parseTokenScopes` always adds `metrics:read`, so every project token can reach the MCP server. [`mintApiToken`](../../apps/api/src/lib/apiTokens.ts#L24) returns
      `sfp_` plus 32 random bytes, once; the row keeps its SHA-256 (`api_tokens.hash`, unique index) and a prefix.
      Both actions write an audit row tagged `TOKEN`. Revoking deletes the row. Workspace tokens are still refused (501).
      The Agents page connects an agent through the same action, with `tokenClient` (Claude Code, Cursor, other); the
      row keeps the client and `created_by_user_id`, and the action returns the new `tokenId`.
    - *Authenticate.* [`requireApiToken`](../../apps/api/src/lib/apiTokens.ts#L71)`(scope)` reads the bearer, looks the
      hash up on the system pool joined to its project and workspace
      ([`tokenFor`](../../apps/api/src/lib/apiTokens.ts#L41)), and refuses an unknown, expired or revoked token with 401,
      a token without that scope (`tokenScopes` splits the stored list) or an archived project with 403. It then sets `c.var.token`, `project` and `workspace`,
      and writes `last_used_at` at most once a minute, in a short transaction of its own, so no row
      lock on the token is held while the request's reads run (a revoke never waits on them).
      It opens no tenant scope for the route: the MCP server runs each tool in `withTenant(token's workspace)`,
      and `metric_sql` opens its own around its reads, so that no connection is held while it compiles.
      A token belongs to the project, not to a user: there is no membership or project role behind it.
    - *Limit.* [`countCall`](../../apps/api/src/lib/agentLimit.ts#L31) runs before every MCP tool call and every
      `POST /api/metrics/sql`. It counts on the token's row (`window_started_at`, `window_calls`) in one `UPDATE`, so the
      number holds across API tasks and parallel calls. A window opens with the first call and lasts a minute. The limit
      is `overrides.agentCallsPerMinute`, then `AGENT_CALLS_PER_MINUTE` (120), on every plan. Over it, MCP answers with a
      tool error and HTTP with 429 and `Retry-After`; the first refusal of a window is recorded as an `error`
      question and an audit row, the rest are not. `initialize` and `tools/list` do not count.
    - *MCP.* [`POST /api/mcp`](../../apps/api/src/routes/mcp.ts#L223) is under `/api/*` so CloudFront sends it to the
      API. It is stateless Streamable HTTP: one JSON-RPC message per POST, a JSON answer, 202 for a notification, and
      405 for GET (no event stream). It refuses a browser `Origin` other than the console's. Tools `list_metrics` and
      `read_metric` read through [`lib/metricReads.ts`](../../apps/api/src/lib/metricReads.ts#L1), the same reads as
      the Metrics screen, and add a sentence of guidance per health state. `metric_sql` is described below. A token's other scopes add the tools in
      [`lib/agentTools.ts`](../../apps/api/src/lib/agentTools.ts#L1): `search_models`, `read_model` and `lineage`
      (`models:read`) read through the Lineage and Model detail functions in `routes/models.ts` (`readLineage`,
      `readModelDetail`, `readModelColumns`); `run_status` and `failing_tests` (`runs:read`) read `runs` and
      `run_results`. Test results come from each environment's own runs (latest per test, 30 days), not the shared
      `tests` table, which only names a test's model; a test lists the metrics built on its model or downstream of it. They answer with names, states, counts, dbt's messages and links, never warehouse
      rows. `tools/list` and `initialize`'s instructions show only what the token's scopes allow, and a call outside
      them is answered with the scope it needs. Every tool call within the limit writes an audit row at the
      `tools/call` boundary, failures included (unknown environment or metric, invalid arguments, unknown tool): tag
      `AGENT`, source `MCP`, actor `API token <name>`. The same call writes an `agent_questions` row (tool, metric,
      `subject` for a model or run tool, environment, the health or outcome it was told, whether it carried a warning; the token's name is copied so a
      revoked agent's questions keep it).
    - *`metric_sql`.* [`askMetricSql`](../../apps/api/src/lib/metricSql.ts#L282) answers it for MCP and for
      [`POST /api/metrics/sql`](../../apps/api/src/routes/metricSql.ts#L1) (same token, log source `API`). It finds the
      environment's newest `semantic_manifest.json` from a finished run, has
      [`lib/metricCompiler.ts`](../../apps/api/src/lib/metricCompiler.ts#L1) compile the request in a child process
      ([`metric-compiler/compiler.py`](../../apps/api/metric-compiler/compiler.py#L1), dbt's MetricFlow), and returns
      the SQL. starfield never runs it. Health covers every table the SQL reads for each metric, joined
      dimensions and the time spine included: the compiler reports the tables, and `artifacts.tables`
      on the same run's `manifest.json` says which model each one is ([`semanticTables`](../../apps/api/src/lib/metricLayer.ts#L83),
      stored at upload). It is the run's own list, so a later run that is still going changes nothing. A table it does
      not have is named in `unchecked`; a model the project has since renamed or removed gets no SQL until the next build. A metric held back leaves the request with no SQL. One question row per metric, with
      the SQL in `agent_questions.sql`. Why: [design](../design/query-metric.md).
      [`readPanelSql`](../../apps/api/src/lib/metricSql.ts#L380) gives a project member the same SQL on the metric's
      panel (`GET …/metrics/:metric/sql`, session sign-in): one period, one column to split by, and the list of columns.
      It shares `readRequest` and `compileRead` with the agents' answer. It does not hold back: it says when agents do
      not get the SQL, and records no question.
    - *The rule for unhealthy metrics.* `projects.agent_rule` (null: the defaults in contracts'
      `DEFAULT_AGENT_RULE`) says, per state, whether agents get a metric with a warning or have it
      held back; [`readAgentRule`](../../apps/api/src/lib/agentReads.ts#L45) fills in the defaults. A held-back
      metric reaches the agent as its name, state, reason and `heldBack: true`, with no definition
      or lineage; the question is stored with `held`. Admins change it with `set_agent_rule` in the
      settings actions (audited, tag `AGENT`). The sentences agents are told (`agentGuidance`,
      `heldBackGuidance`) live in contracts, so the Agents page shows the same words.
    - *Agents page.* [`GET …/agents` and `…/agents/:agent`](../../apps/api/src/routes/agents.ts#L1) read the
      project's tokens that hold `metrics:read`, with their scopes, and their questions through [`lib/agentReads.ts`](../../apps/api/src/lib/agentReads.ts#L1),
      for any project member; the metrics an agent reads carry their health now from `readMetricList`. Connecting and
      revoking stay admin-only settings actions.
      The Metrics routes add agents' questions per metric (`readMetricAgents`) and, on one metric,
      which agents asked and what they got (`readMetricAgentDetail`); the MCP server reads the
      metric layer without them.

### Front door (before a tenant exists)

These handlers in [`onboardingRoutes`](../../apps/api/src/routes/onboarding.ts#L73) read on
[`getSystemDb`](../../apps/api/src/db.ts#L39) and write inside `withTenant` once the workspace id is known.
`onboardingRoutes` is mounted before `workspaceRoutes` in [`createApp`](../../apps/api/src/app.ts#L34) so
`/api/workspaces/slug-available` is not read as a workspace slug.

- **Create workspace.** [`POST /api/workspaces`](../../apps/api/src/routes/onboarding.ts#L330) rejects
  [`RESERVED`](../../apps/api/src/routes/onboarding.ts#L34) and taken slugs, refuses `joinPolicy: "domain"` for
  free-mail addresses, inserts the `workspaces` row on the owner pool with `plan: "trial"` and `trial_ends_at` (the one
  write with no tenant to fence it), then inside `withTenant` inserts the `owner` membership, the
  [`DEFAULT_TEAM`](../../apps/api/src/routes/onboarding.ts#L37) and `workspace_settings`. These are not in one
  transaction: a failure after the workspace insert leaves a workspace with no owner.
- **Send an invite.** Workspace admins post `action: "invite"` to
  [`members/actions`](../../apps/api/src/routes/workspaceAdmin.ts#L928); each email gets a row with a
  [`newInviteToken`](../../apps/api/src/routes/onboarding.ts#L40), a 7-day default expiry, and a `grants` array (project
  admin for an admin/owner invite, developer otherwise). An invite with `role: "owner"` needs an owner to send it. No
  email is sent from this handler.
- **Read an invite.** [`GET /api/invites/:token`](../../apps/api/src/routes/onboarding.ts#L115) needs no session: the
  token is the credential. It reads optionally-signed-in state via `currentUser` and returns
  [`inviteState`](../../apps/api/src/routes/onboarding.ts#L61) (`declined`, `accepted`, `expired`, `mismatch`, `ok`).
  [`GET /api/me/invites`](../../apps/api/src/routes/onboarding.ts#L75) lists pending invites for the caller's email
  across workspaces.
- **Accept / decline / renew.** [`accept`](../../apps/api/src/routes/onboarding.ts#L175) requires state `ok` (email
  match is case-insensitive), then in one tenant transaction inserts the membership (role `owner`/`admin` kept, anything
  else becomes `member`), the project grants, and `accepted_at`.
  [`decline`](../../apps/api/src/routes/onboarding.ts#L245) and
  [`request-renewal`](../../apps/api/src/routes/onboarding.ts#L247) write a `notifications` row for the inviter.
- **Who am I.** [`GET /api/me`](../../apps/api/src/routes/workspace.ts#L45) lists all memberships (deprovisioned too) on the owner pool.

### Web app

- [`api`](../../apps/web/src/lib/api/client.ts#L19) is the only fetch wrapper. Any 401 outside `/sign-in` does a full
  `location.assign` to `/sign-in?next=…`, adding `invite=` when on `/invite/<token>` and `reason=expired` when `/api/me`
  had succeeded earlier in the tab ([`hadSession`](../../apps/web/src/lib/api/client.ts#L16)).
- There is no auth guard in [`__root.tsx`](../../apps/web/src/routes/__root.tsx#L62).
  [`/`](../../apps/web/src/routes/index.tsx#L10) loads `/api/me` and redirects to the first workspace or
  `/workspaces/new`; [`/w/$workspace`](../../apps/web/src/routes/w.$workspace.tsx#L4) loads `/api/me` and the workspace,
  so a signed-out visit 401s into sign-in.
- [`/sign-in`](../../apps/web/src/routes/sign-in.tsx#L6) validates `next`, `invite`, `reason`, `detail` and renders
  [`SignInScreen`](../../apps/web/src/features/onboarding/SignInScreen.tsx#L39), which links to `/api/auth/login` or
  posts dev login and then navigates with its own copy of the landing rule.
- [`/invite/$token`](../../apps/web/src/routes/invite.$token.tsx#L6) loads the invite without a session. The web never
  calls `can()`: the one thing it hides by role it takes from `ProjectDetail.role`, through
  [`useCanEdit`](../../apps/web/src/lib/role.ts#L23) — job and run controls for a project `viewer`. It never looks at the
  workspace role for this, because a project viewer and a project developer are both workspace `member`. More in
  [web-app.md](web-app.md).

## State and data

| Table | Scope | Holds |
|---|---|---|
| [`users`](../../packages/db/src/schema.ts#L104) | global, **no RLS** | email (unique), `workos_user_id`, name |
| [`sessions`](../../packages/db/src/schema.ts#L112) | global, **no RLS** | id (the cookie value), `user_id`, `expires_at`. Nothing else: no workspace, no role |
| [`workspaces`](../../packages/db/src/schema.ts#L78) | RLS on `id` | slug, `join_policy`/`join_domain`, `plan` (`trial`/`team`), `trial_ends_at` |
| [`memberships`](../../packages/db/src/schema.ts#L125) | RLS | `role` ([`workspace_role`](../../packages/db/src/schema.ts#L22): owner, admin, member, service), `identity`, `groups` jsonb, `deprovisioned_at`; unique per workspace+user |
| [`project_grants`](../../packages/db/src/schema.ts#L241) | RLS | `role` ([`project_role`](../../packages/db/src/schema.ts#L23): admin, developer, viewer); exactly one of `user_id` / `group_name` |
| [`invites`](../../packages/db/src/schema.ts#L846) | RLS | `token` (unique), `email`, `role` (plain text), `grants` jsonb, `expires_at`, `accepted_at`, `declined_at` |
| [`usage_records`](../../packages/db/src/schema.ts#L1040) | RLS | billed minutes per run, unique on `run_id` |
| `runs`, `connection_tests` | RLS | `runner_token_hash`, `runner_token_expires_at` |

**Database roles.** The owner (`DATABASE_URL`) bypasses RLS and backs the system pool; `starfield_app`
([`DB_APP_URL`](../../apps/api/src/env.ts#L32), `NOBYPASSRLS`) backs the app pool. `DB_APP_URL` empty: both are owner.

**Policies.** Every table with `workspace_id` has one policy named `tenant`, `USING` and `WITH CHECK`
`workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid` (on `workspaces`, `id = …`). Created in
[`0009_rls_expand.sql`](../../packages/db/drizzle/0009_rls_expand.sql#L19), hardened to the `nullif` form in
[`0010_rls_nullif.sql`](../../packages/db/drizzle/0010_rls_nullif.sql#L5), extended in
[`0015_first_run.sql`](../../packages/db/drizzle/0015_first_run.sql#L17) (`usage_records`) and
[`0016_github_app.sql`](../../packages/db/drizzle/0016_github_app.sql#L19) (`github_installations`). RLS is enabled, not
forced. Grants to `starfield_app` come from `ALTER DEFAULT PRIVILEGES` in 0009, so new tables need no GRANT.

**Authorization matrix.** [`authz.ts`](../../packages/contracts/src/authz.ts#L39) defines
[`Actor`](../../packages/contracts/src/authz.ts#L10) (`workspaceRole` + resolved `projectRoles` map) and
[`Action`](../../packages/contracts/src/authz.ts#L17). `workspace:billing` and `members:set_owner` are owner only;
`workspace:manage`, `connections:*`, `channels:manage`, `members:manage`, `projects:create` need owner/admin; project
actions need viewer (`project:read`), developer (`jobs:write`, `runs:trigger`, `runs:override`) or admin
(`runs:approve`, `project:manage`). A `service` membership resolves to project admin, the same as `requireProject`
gives it. The file says so in its own header: **the matrix is documentation**. `can()` is exercised only by its unit
test; enforcement is the middleware in `context.ts`, which re-implements the same ranks, plus the in-handler
`requireOwner` check for the owner role, and routes pick the guard by hand. Changing a rule here changes nothing until
the route's guard changes with it.

**Trial limits.** [`TRIAL_LIMITS`](../../packages/contracts/src/index.ts#L2354): 30 days, 3 projects, 3 repositories, 4
non-CI environments, 100 compute minutes. `team` has no limits. A row with a null `trial_ends_at` ends 30 days after
`created_at` ([`trialEnd`](../../apps/api/src/lib/plan.ts#L58)). Each of those numbers is a *default*: an operator may
override it per workspace (step 13 above).

**Overrides.** `workspaces.overrides` (nullable jsonb,
[`0025_workspace_overrides.sql`](../../packages/db/drizzle/0025_workspace_overrides.sql#L9)) holds
[`WorkspaceOverrides`](../../packages/contracts/src/index.ts#L2374): the four limit names spelled exactly as in
`TRIAL_LIMITS`, plus `trialEndsAt`, `plan`, `runsPaused`, `agentCallsPerMinute`, `flags` and `note`. Null means "every default applies", which
is what every row meant before the column existed. It is written only by `/api/staff/*` or by SQL, and it is covered by
the `tenant` policy like the rest of the `workspaces` row.

## Invariants and gotchas

- **`getDb()` outside `withTenant` is the owner pool, silently.** Any handler without `requireWorkspace` (or its own
  `withTenant`) reads and writes across every tenant with no RLS. `getSystemDb()` is the explicit spelling; prefer it
  for deliberate pre-tenant reads so they are greppable.
- **Order matters inside `requireWorkspace`.** The slug and membership lookup must run before `withTenant`: under RLS on
  the app pool no `workspaces` row is visible until `app.workspace_id` is set. Same for `/api/me`, `currentUser`, invite
  lookups by token, and the run-token lookup.
- **Middleware order is fixed.** `requireProject` needs `c.var.tenant`, `requireProjectRole` needs `c.var.projectRole`;
  out of order they throw (500), not 403.
- **One transaction per tenant request.** A thrown `HTTPException` after writes rolls them back (audit rows included).
  Put `assert*` plan checks before the first write. If you catch a SQL error inside the scope, the Postgres transaction
  is already aborted and later queries fail. Side effects (launching a runner, sending) go through `afterCommit`.
- **Local and tests do not enforce RLS.** [`test-setup.ts`](../../apps/api/src/test-setup.ts#L20) forces
  `DB_APP_URL=""`, so route tests run as owner. A missing `workspace_id` filter or a cross-tenant read passes every
  route test; only a stage with `DB_APP_URL` set will return empty results or fail `WITH CHECK`.
- **`users` and `sessions` have no RLS.** Inside a tenant scope any user row is still readable and insertable (the
  `approve` action inserts users). Scope user data through `memberships`.
- **Inserts must set `workspace_id` to the scoped workspace**, or `WITH CHECK` rejects them under the app role. A
  background loop calls `withTenant` per unit of work, as the [scheduler](../../apps/api/src/scheduler/index.ts#L61) does.
- **`service` is project admin everywhere.** `requireProject` treats a `service` membership as project admin because
  API-token callers rely on it, and `authz.ts` now says the same. Change one and the other has to follow.
- **The owner role is owner-only, and it is checked in the handler, not by a guard.** `requireWorkspaceAdmin` still lets
  an admin into `members/actions`; the `set_role` and `invite` cases then call `requireOwner` before promoting anyone to
  owner, demoting anyone who is one, or storing an owner invite (403 otherwise). The demotion that would leave no owner
  is refused with 409. An invite that is accepted still keeps its stored `owner` role, so the refusal has to hold at the
  point the invite is written. Billing is readable by any member (`guard`), not owner only.
- **Dev login defaults on outside production.** Any environment with `NODE_ENV` other than `production` and no
  `AUTH_DEV_LOGIN=false` lets anyone sign in as any seeded email. AWS stages set it false
  ([SECURITY.md login](../SECURITY.md#login)).

## Where to change things

- **Add a new tenant-owned table**: define it in [`schema.ts`](../../packages/db/src/schema.ts#L73) with
  `workspaceId: workspaceRef()`; run `pnpm db:generate`; append `ALTER TABLE … ENABLE ROW LEVEL SECURITY` and
  `CREATE POLICY tenant … nullif(...)` to the generated SQL, copying
  [`0016_github_app.sql`](../../packages/db/drizzle/0016_github_app.sql#L19); write to it only inside `withTenant` with
  `workspaceId` set. If it must be read before the tenant is known, add that path to
  [SECURITY.md §4](../SECURITY.md#4-paths-that-are-not-a-tenant-request).
- **Add a workspace or project route**: compose `requireUser, requireWorkspace, requireProject,
  requireProjectRole("developer")` (or the `guard`/`admin` tuples); use `getDb()` only after them, filtering by
  `c.var.tenant.workspace.id`.
- **Add a pre-tenant endpoint**: in [`authRoutes`](../../apps/api/src/auth/routes.ts#L98) or
  [`onboardingRoutes`](../../apps/api/src/routes/onboarding.ts#L73); read with `getSystemDb()`, return only rendered
  fields, write inside `withTenant`; mind mount order in [`app.ts`](../../apps/api/src/app.ts#L66); list it in SECURITY.md §4.
- **Add or change a permission**: add the `Action` and its rule in
  [`authz.ts`](../../packages/contracts/src/authz.ts#L14) and its test, then enforce it with the matching middleware in
  [`context.ts`](../../apps/api/src/lib/context.ts#L99) on each route, since nothing calls `can()` at runtime.
- **Add a plan limit**: add the number to [`TRIAL_LIMITS`](../../packages/contracts/src/index.ts#L2354) and the
  `WorkspacePlan` contract, the count to [`planOf`](../../apps/api/src/lib/plan.ts#L75), an `assertCan…` that throws
  `planLimit`, and call it before the first write in the route; background callers must catch 402 like the scheduler.
  Give it the same name in [`WorkspaceOverrides`](../../packages/contracts/src/index.ts#L2374) and in
  [`limitsOf`](../../apps/api/src/lib/plan.ts#L44), so an operator can move it without a deploy; read `limitsOf(ws)`, never
  `TRIAL_LIMITS` directly.
- **Add a staff route**: in [`staff.ts`](../../apps/api/src/routes/staff.ts#L1) with `guard: requireStaff` and
  `tags: ["staff"], internal: true`; read on `getSystemDb()` with an explicit column list, write an audit row for the
  workspace it touched, and add a case to [`staff.test.ts`](../../apps/api/src/routes/staff.test.ts#L44)'s `ROUTES`
  so the door cases cover it.
- **Add an MCP tool**: a schema in `TOOLS` and a `case` in [`callTool`](../../apps/api/src/routes/mcp.ts#L154) that
  reads only through the token's `project` and returns its audit `line` and what it `asked` (stored in
  `agent_questions` for the Agents page); if it needs a new scope, add it to
  `PROJECT_TOKEN_SCOPES` and guard its route with `requireApiToken(scope, …)`.
- **Change session lifetime or cookie flags**: [`session.ts`](../../apps/api/src/auth/session.ts#L8) only; update the
  sign-in "expired" copy in [`SignInScreen`](../../apps/web/src/features/onboarding/SignInScreen.tsx#L39) to match.
- **Change who can accept an invite or what it grants**: [`inviteState`](../../apps/api/src/routes/onboarding.ts#L61)
  and [`accept`](../../apps/api/src/routes/onboarding.ts#L175) on the API; the `invite` case in
  [`members/actions`](../../apps/api/src/routes/workspaceAdmin.ts#L1090) for what gets stored.

## Tests

`pnpm --filter @starfield/api test` (vitest, one file at a time). Database cases need `TEST_DATABASE_URL` (migrated and
seeded); unset they skip, set but unreachable [`test-setup.ts`](../../apps/api/src/test-setup.ts#L17) fails the run.

- [`rls.test.ts`](../../apps/api/src/rls.test.ts#L47): the app role sees only the workspace in `app.workspace_id`, sees
  nothing when unset or empty, cannot update another tenant's row; `withTenant` defers `afterCommit` and refuses a
  nested different workspace. It runs `ALTER ROLE starfield_app LOGIN PASSWORD` on the test database, so it needs owner
  credentials.
- [`app.test.ts`](../../apps/api/src/app.test.ts#L32): 401 without a session, dev login plus a tenant read, 403 on an
  unknown workspace (needs seeded `uma@acme.com` / `acme-data`).
- [`callback.test.ts`](../../apps/api/src/auth/callback.test.ts#L21): denied redirects, mocked `fetch`, no database;
  [`domain.test.ts`](../../apps/api/src/auth/domain.test.ts#L4): free-mail domains.
- [`onboarding.test.ts`](../../apps/api/src/routes/onboarding.test.ts#L161): slug check, workspace creation, invite
  read, mismatch, expiry, accept, decline, pending list.
- [`firstRun.test.ts`](../../apps/api/src/routes/firstRun.test.ts#L92): trial start, 402 on spent minutes and a fourth project.
- [`plan.test.ts`](../../apps/api/src/lib/plan.test.ts#L43): one override knob at a time — each limit taken from the
  column without disturbing the others, the plan knob, the trial clock, a malformed column falling back to the
  defaults, and `planOf` reporting the overridden numbers.
- [`metrics.test.ts`](../../apps/api/src/routes/metrics.test.ts) "API tokens and the MCP server": a token is shown
  once and stored as a hash; MCP `initialize`, notifications, `tools/list`; `list_metrics` and `read_metric` agree with
  the Metrics routes; mistakes come back as tool errors; every call is audited; no, unknown, wrongly scoped, expired and
  revoked tokens and a foreign `Origin` are refused; the Agents reads count every call, failures included, keep a
  revoked agent's questions, and the audit log reads `TOKEN` and `AGENT` rows. A token with `models:read` and
  `runs:read` lists and calls the model and run tools; one without them sees three tools and is told the scope it needs.
  The limit: a parallel burst gets exactly its number, one log line, HTTP shares it, another token is not affected, and
  the next minute starts again.
  `metric_sql` compiles with the real compiler: health of joined tables, held-back metrics, refusals, and the HTTP route.
  The panel's SQL: the columns to split by, each reason there is none, who may read it, and that no transaction is open
  during a compile.
- [`metricCompiler.test.ts`](../../apps/api/src/lib/metricCompiler.test.ts): the compiler's client against a stand-in
  that crashes or writes nonsense. The compiler's own tests
  ([`test_compiler.py`](../../apps/api/metric-compiler/tests/test_compiler.py)) run its SQL on DuckDB.
- [`staff.test.ts`](../../apps/api/src/routes/staff.test.ts#L146): every staff route 404s with no `STAFF_API_TOKEN`,
  401s on a wrong token and 401s for the workspace owner's own session cookie; the list and detail bodies carry no
  secret or credential field; a patched `projects` override changes what `assertCanCreateProject` allows; `pause-runs`
  makes `assertCanRun` refuse with 402 on a trial *and* a paid plan; every mutation leaves an `starfield staff` audit row.
- [`runner.test.ts`](../../apps/api/src/routes/runner.test.ts#L116): shared and per-run token refusals ([runs.md](runs.md)).
- [`roleGuards.test.ts`](../../apps/api/src/routes/roleGuards.test.ts#L86): a project viewer reads jobs and runs but
  gets 403 on every job and run mutation; `ProjectDetail.role` is `viewer`, `developer` and `admin` for the seeded
  viewer, developer and owner; a developer may pause and resume; a workspace admin gets 403 promoting to
  owner, demoting the owner, and inviting an owner, while the owner may do all three; the last owner's own demotion is
  409.
- [`authz.test.ts`](../../packages/contracts/src/authz.test.ts#L10): the matrix, pure.
- [`onboarding.test.tsx`](../../apps/web/src/features/onboarding/onboarding.test.tsx#L79) (web): sign-in, create
  workspace, invitation screens and the 401 redirect, against MSW handlers.

Related maps: [runs.md](runs.md), [github.md](github.md), [jobs-scheduling-alerts.md](jobs-scheduling-alerts.md),
[web-app.md](web-app.md), [infra-and-deploy.md](infra-and-deploy.md). Background: [ARCHITECTURE.md](../ARCHITECTURE.md),
[SECURITY.md](../SECURITY.md), [OPERATIONS.md](../OPERATIONS.md).

