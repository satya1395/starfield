# GitHub App — architecture and design

starfield reaches GitHub through a GitHub App that the operator creates, one per stage. This
document explains why it is an App, how an installation is tied to exactly one workspace, what is
stored, and how to create, configure and rotate the App. The code-level walk-through is
[code-map/github.md](code-map/github.md).

## What the App is for

Three capabilities, and nothing beyond them:

1. **List a team's repositories** so they can pick one in the New project wizard.
2. **Clone dbt code** so the runner can build it, including from private repositories.
3. **Post pass/fail check runs on pull requests** so CI results show up where the team reviews
   code.

Everything below follows from how the credential behind those three is held, and from keeping one
workspace's credential away from every other workspace.

## Why a GitHub App

There are four ways a service can hold access to GitHub repositories it does not own.

| Option | How it works | Why not |
|---|---|---|
| Personal access token | Someone pastes a token from their own account | Belongs to a person, not the org; leaves when they do; scoped to everything that person can see; must be stored forever; no webhooks |
| Deploy key per repository | A generated SSH key pair whose public half is pasted into each repository | One key per repository to store and rotate; clone works but there is no API for listing repositories or posting checks; manual per-repository setup |
| OAuth user token | "Sign in with GitHub" and act as that user | Same person-not-org problem as a PAT; broad scope (all repositories the user can see); a long-lived refresh token to store; cannot be narrowed to chosen repositories |
| **GitHub App** | The org installs the App on chosen repositories; starfield mints short-lived tokens from the App's key | — |

The App wins on every axis a security team cares about: the installation is **owned by the
org**, not a person; it is **scoped to the repositories the org chose**; the tokens starfield
uses **expire hourly**; the org can **revoke it in one click** from its settings page; and
**webhooks come with it**, so pull-request events arrive without further setup. It is the model
dbt Cloud, Vercel and Datadog use for the same reason.

## The trust chain

```
App private key (in Secrets Manager, one per stage)
   └─ signs a 9-minute JWT proving "I am this starfield stage"
        └─ GitHub trades it for an installation token
              (1 hour, scoped to ONE workspace's chosen repositories)
                 └─ narrowed per run: ONE repository, read-only
                       └─ handed to the runner task, dies with the run
```

- **No GitHub credential is stored.** Not in Postgres, not in logs, not in artifacts.
  Installation tokens live in memory for at most an hour; clone tokens live in the run spec and
  die with the task. The only durable secret is the App's own key.
- **Blast radius of a leaked clone token:** one repository, read-only, for at most one hour.
- **Blast radius of a leaked App key:** the root. A holder could mint tokens for any installation
  of that App. Hence the key lives in Secrets Manager only, one per stage, is rotatable from
  GitHub's UI, and a dev key cannot reach production repositories because the dev App is not
  installed on them (see Operational posture).
- **The org can cut starfield off** from its GitHub settings page. Existing tokens expire within
  the hour, new ones cannot be minted, and everything stops.

## Which workspace owns an installation

When someone installs the App, GitHub redirects back saying "installation N was created". It does
not, and cannot, say which starfield workspace the person came from. Guessing (most recent
sign-in, same email domain, whoever is logged in) would let workspace A attach workspace B's
installation, and from then on A could list and clone B's repositories.

The fix is the standard pattern used by OAuth, Slack's app install and Stripe Connect: the
install link carries a tamper-proof ticket (a **signed state**) naming the workspace it was issued
for. The ticket expires after 10 minutes and is HMAC-signed with a server secret, so a browser
cannot alter or forge it. On return the API verifies the signature and expiry, checks that the
signed-in user is still an admin of that workspace, and only then attaches the installation.

This is the workspace boundary for GitHub the way RLS (`docs/SECURITY.md`) is the boundary for the
database. The rule: **one installation belongs to one workspace, ever.** A second workspace
claiming the same installation is refused.

## What is stored

| Record | What it holds | Why |
|---|---|---|
| Installation | GitHub's installation id, the account it is installed on, whether it is suspended, how many repositories it covers | One row per workspace; this is what "GitHub is connected" means, and what tokens are minted from |
| The project's repository | On the project itself: full name, branch, subdirectory, and which installation grants access to it | The only repository starfield needs to know about is one attached to a project |

There is **no inventory of the org's repositories**. An enterprise may install the App on selected
repositories out of thousands; the wizard searches GitHub live at the moment of choosing, and only
the chosen repository is written down, on the project. There is nothing to sync and nothing to go
stale, and the answer to "what does starfield store about our GitHub" is: the repository you
connected. **No code and no tokens** are stored: code is cloned into the runner task and deleted
with it.

## Operational posture

- **One App per stage:** `starfield-dev`, `starfield-staging`, `starfield-prod` (any names work;
  the slug is configuration), each with its own private key in its own stage secret. A dev
  mistake cannot reach production repositories, because the dev key cannot mint tokens for the
  prod App's installations.
- **Keep non-production Apps private** to the operator's own GitHub org. Whether the prod App is
  public depends on who installs it; for a single company, private is enough. Making an App public
  is a one-way flip on GitHub's side, so start narrow.
- **Rate limits:** 5,000 requests per hour per installation, and 30 per minute for search. A
  wizard keystroke (debounced) is one call; picking a repository is up to three more to find its
  `dbt_project.yml`. There is no background traffic, because there is no catalog to keep fresh.
- **Failure handling:**
  - Installation revoked or suspended by the org: Get started step 1 shows attention with a plain
    sentence saying the connection is gone and how to restore it.
  - Token mint fails at run start: the run fails to start and the `RunCouldNotStart` alarm counts
    it, so it pages like any other start failure.
  - Repository has no `dbt_project.yml`: it is listed greyed out in the wizard, not pickable.

## Risks worth naming

1. **The App private key is the crown jewel.** It lives in Secrets Manager per stage and in a
   gitignored `secrets/*.pem` on the operator's machine. GitHub allows two keys on an App at once,
   so rotation is zero-downtime; the runbook is below.
2. **The wizard depends on GitHub being up** at the moment someone creates a project, since it
   searches live rather than reading a cache. GitHub answers in ~300 ms and the budget above is
   ample. When GitHub is down the wizard has no distinct state for it: the repository list renders
   empty, the same as a genuine zero-result search. A distinct error state is an open
   improvement. The alternative, a synced catalog, trades this for a stale-cache class of bugs and
   an inventory of the org in the database.
3. **Check runs are the only write to GitHub.** Keep it so. "starfield opens pull requests" would
   be a new permission on the App, a re-consent from every installed org, and a new security
   review; it is not a feature toggle.

## How it works

### 1. An installation belongs to one workspace

GitHub's post-install redirect carries `installation_id` and `setup_action`, plus whatever `state`
was on the install link. `state` is the only place a workspace can be named, and it arrives from
the user's browser, so it is signed:

```
state = base64url({ workspaceId, nonce, exp }) + "." + hmac(SESSION_SECRET, payload)
```

The install button on Get started links to `GET /api/github/install?workspace=<slug>`, which
checks the caller administers that workspace, puts the signed state in a ten-minute `HttpOnly`
cookie scoped to `/api/github`, and redirects to
`https://github.com/apps/<slug>/installations/new?state=<signed>`. GitHub keeps `state` on the URL
only for a fresh install; when the account already has the App it goes to its configure page and
comes back (after Save, with **Redirect on update** ticked on the App) with `installation_id`
alone, and the cookie is what still names the workspace. `GET /api/github/setup` takes the state
from the query, else the cookie, clears the cookie, then verifies the signature, the expiry and
that the signed-in user is still an admin of that workspace before storing anything. An unsigned
or expired state is refused; an installation is never attached on the webhook's word alone,
because `installation.created` has no workspace in it.

Two workspaces may not share an installation: the row is unique on `installation_id`, and a
second workspace claiming it is refused with "this GitHub installation is already connected to
another workspace".

### 2. The data model

```sql
github_installations (
  workspace_id uuid not null references workspaces on delete cascade,
  installation_id bigint primary key,     -- GitHub's id; unique across workspaces
  account_login text not null,            -- "acme"
  account_type text not null,             -- "Organization" | "User"
  repository_selection text not null,     -- "all" | "selected"
  repository_count integer not null,      -- for the Get started line; refreshed by webhooks
  suspended_at timestamptz,               -- GitHub suspends rather than deletes
  connected_by uuid references users,
  ...timestamps
)
```

RLS policy `tenant` like every other workspace table, one row per workspace in practice.

`projects.installation_id` (null for a local or sample repository) names the installation a run's
clone token is minted from. That, with `repo_full_name`, `repo_branch` and `repo_subdirectory`, is
the whole record of a project's repository.

### 3. Live search and the dbt probe

Nothing runs in the background. Two endpoints, both under the workspace's installation token:

- `GET …/github/repositories?q=` answers a debounced typeahead. For an installation on selected
  repositories (the normal case, tens of them) it lists `GET /installation/repositories` — one or
  two pages — and filters by name. For an installation on *all* repositories of a large org it
  uses GitHub's search API scoped to that org (`q=org:<login> <term>`), which honours the
  installation's access, so a thousand-repository enterprise is handled without ever holding the
  list. Each hit carries `full_name`, `default_branch`, `private`, `pushed_at`.
- `GET …/github/repositories/<owner>/<repo>/dbt-project?branch=&subdirectory=` runs when one is
  picked: `GET /repos/<o>/<r>/contents/<subdirectory>/dbt_project.yml` on that branch, then the
  root, then `dbt/` and `transform/` as the two common conventions. The first hit fills the
  wizard's "Found dbt_project.yml" box with the project's `name:` and `profile:`; none shows "No
  dbt_project.yml found", which blocks Continue.

Tokens: an App JWT (RS256, `iss` = `GITHUB_APP_ID`, 9-minute expiry) signed with the private key
is traded at `POST /app/installations/<id>/access_tokens` for an installation token (1 hour), held
in memory to its expiry. **Never written to Postgres and never logged.**

### 4. Cloning: a token the run never stores

`RunSpec.repo.token` is `string | null`. At claim, if the project's repository belongs to an
installation, the API mints an installation token scoped to that one repository
(`repositories: [name]`, `permissions: { contents: read }`) and puts it in the spec — the same
place the warehouse profile travels, over the private Cloud Map address, under the run's own
token. The runner uses it in the clone URL and redacts it from logs. It expires in an hour, dies
with the run, and is never written to `runs` or to an artifact. The field is optional, so a
runner that ignores it still builds public repositories.

### 5. Check runs on pull requests

The webhook enqueues CI runs for `pull_request`, except from a fork: a run executes the commit's own
dbt code with the CI environment's warehouse login, and on a public repository anyone can open such
a pull request. To build a contribution, a maintainer reviews it and pushes the branch to the
repository itself. With `checks: write` the API also:

- creates a check run `starfield / <project>` at `queued` when the run is queued, on the PR's head
  commit, with the run's URL as `details_url` and the run id as `external_id`; the claim moves it
  to `in_progress`;
- completes it when the run ends: `success` for succeeded, `neutral` for warning, `cancelled`,
  `failure` otherwise (including a runner that loses contact mid-run, closed by the scheduler's
  lost-run sweep), and `action_required` only when the run never started at all (no runner, bad
  token — `couldNotStart`), with the run's summary line (`8 models · 16 tests · 2 warnings`) and a
  link to the run as the check's output. A check that cannot be posted is logged and never fails
  the run.
- The delivery's `installation.id` names the workspace (on the owner pool); only that workspace's
  projects on the repository and base branch build the PR, inside its tenant scope.

`installation` events (`created`, `deleted`, `suspend`, `unsuspend`) update or clear the
installation row and its `repository_count`. `installation_repositories` does three things for
repositories **attached to a project**: a repository removed from the installation marks that
project disconnected so its next run fails with a sentence instead of a clone error; a repository
added back clears that flag and re-connects the project; either way the installation's
`repository_count` is refreshed. Repositories attached to nothing are not tracked.

### 6. Merges and the CI environment

- **`push` to a project's production branch** (a merge, or a direct push) queues a run per job
  with the `merge` trigger, at exactly that commit (`runs.git_sha`, run kind `merge`), with the
  same check `starfield / <project>` on the merge commit. Tags, deleted branches and every other
  branch are ignored. The trigger is on the job, not on the repository: a team can have a merge
  job that runs `dbt build`, another that only runs `dbt docs generate`, or none. **The App must
  be subscribed to the `push` event**; `contents: read` already covers it.
- **The CI environment is optional in the New project wizard.** A "Create the CI environment"
  toggle (on by default) adds an environment of kind `ci` at project creation: production's
  connection, schema `pr_{number}` where `{number}` is the **pull request's** number
  (`runs.pr_number`, recorded by the webhook; every push to the same pull request rebuilds one
  schema), `contributes_to_lineage=false`. Two projects in the same workspace building through
  the same connection cannot share that schema name: `ciSchemaFor`
  (`apps/api/src/routes/workspaceAdmin.ts`) appends `_<project-slug>` on collision. It does not
  count against a plan's environment limit. A pull-request job may only target it, and no other
  trigger may; the API refuses both. Dropping the schema when the pull request closes is planned
  (a `pull_request` `closed` handler with a warehouse `drop schema`); until then starfield never
  runs DDL a team did not ask for.

### 7. What Get started reports

`github.installed` means "this workspace has an installation that is not suspended". `account`
comes from `account_login`, and the step's meta line reads `Installed on <account> ·
<repository_count> repositories accessible`. The install URL carries the signed state.

### Install versus update at the setup callback

Two events reach `GET /api/github/setup`, and they carry different proof:

| Event | GitHub sends | The callback does |
|---|---|---|
| Install (first time, or a reinstall) | `installation_id`, `state`, OAuth `code` | Exchanges the code, asks GitHub which installations this person belongs to, attaches only when the id is on that list (below). |
| Update ("Redirect on update" after Save on the configure page, reached through the Manage button) | `installation_id`, `state` from the cookie, **no code** | If the installation already belongs to the workspace the state names, refreshes the repository count and re-links projects. Otherwise refuses. |

The update path skips the person check on purpose: GitHub issues a code only on install; the
workspace proved itself when it attached the installation; the caller must still be a signed-in
owner or admin of that workspace holding a state signed in the last ten minutes; and an update
attaches nothing — which repositories the installation sees is decided on GitHub, by GitHub's own
permission check. What cannot happen, with or without a code: claiming an unclaimed installation
(needs the code), claiming one that belongs to another workspace ("taken"), or attaching anything
from a stateless redirect. `github.test.ts` covers the three refusals and the update.

Saving on GitHub's own settings page (rather than through the Manage button) sends a redirect with
no `state`, no cookie and no `code`. The callback cannot tell which workspace it is for and lands
on the web root; nothing is attached, and the `installation_repositories` webhook has already
updated the repository count, so nothing is lost.

### The person, not only the installation

A valid state proves the caller administers the workspace; it does not prove the caller may use
the installation. Without a further check, an admin of any workspace could call the callback with
a guessed installation id inside their own ten-minute window and claim an unclaimed installation.

With "Request user authorization during installation" on, GitHub adds a one-time `code` to the
redirect. The callback trades it for a user token (`GITHUB_APP_CLIENT_ID` / `_SECRET`), asks
`GET /user/installations` whether that user can access the installation, and drops the token. A
return without a code, a code GitHub rejects, or an installation the user cannot see is refused
with `?github=unverified` and logged with the workspace, user and installation id. The callback never
accepts a new installation without a code, so a stage without the App's client id and secret cannot
connect one, and Get started does not offer it. No token is stored; sign-in stays
with WorkOS.

### Attaching an installation made on GitHub

Someone may install the App from GitHub's own page, so the redirect carries no state and nothing
is attached. Get started has a second link under Install for that case: it goes to GitHub's
authorize page for the App with the signed state (`GET /api/github/attach?workspace=` sets the
cookie first), and returns to the callback with a `code` and no installation id. The callback
lists the installations the user belongs to, drops those any workspace has claimed, and attaches
exactly one. None → `?github=none`; several → `?github=several`, with a message saying to open the
intended one on GitHub and use Connect GitHub from there. Nothing is ever attached from a webhook
or from a guess, and the account names of other people's installations never reach a browser.

### Failure modes, and what the user sees

| What happens | What starfield does |
|---|---|
| State missing, tampered with or expired | Refuse; "That install link expired. Start again from Get started." |
| Installation already connected elsewhere | Refuse; redirect to `get-started?github=taken` with a generic toast ("That GitHub installation is already connected to another workspace.") — the other workspace is never named |
| App suspended by the org | `suspended_at` set by the webhook; Get started shows step 1 as needing attention. Nothing pre-checks `suspended_at` before minting a token, so a run that needs a clone fails when GitHub refuses the `access_tokens` call (same path as "Token minting fails at claim") |
| Installation deleted on GitHub | Row cleared; projects keep their history and say the repository is disconnected |
| A project's repository removed from the installation | That project is marked disconnected; its next run fails with a plain reason |
| Token minting fails at claim | The run fails to start with "Could not start: GitHub installation token" and the `RunCouldNotStart` alarm counts it |
| Repository has no `dbt_project.yml` | The probe says so on selection; the wizard refuses to continue |
| GitHub unreachable during the wizard | No distinct state: a failed search renders the same "No repository matches" empty state as zero results, with no retry affordance |

### Not in scope

- GitHub Enterprise Server (the API base URL would become configuration).
- Pushing commits, opening pull requests, or writing any file — the App has no write scope to code
  and should keep none.
- Multiple installations per workspace (an org plus a personal account). One row, one workspace.
- "Sign in with GitHub" for users. Sign-in stays with WorkOS; this App is repository access only.

## Creating the App for a stage

GitHub → Settings → Developer settings → GitHub Apps → **New GitHub App**, under the org that owns
the dbt repositories. Name it `starfield-<stage>` and fill in, replacing `<zone>` with the stage's
domain (for example `dev.example.com`):

| Field | Value |
|---|---|
| Homepage URL | `https://<zone>` |
| Callback URL | `https://<zone>/api/github/setup` — GitHub returns here after an install with the installation id, the state and a one-time `code` |
| Request user authorization (OAuth) during installation | **on** — the `code` is how the callback proves the person may use that installation; sign-in to starfield stays with WorkOS |
| Enable Device Flow | off |
| Client secret | generate one; it goes into the stage's `GITHUB_APP_CLIENT_SECRET`, with the App's Client ID in `GITHUB_APP_CLIENT_ID` |
| Post installation → Setup URL | disabled by GitHub while user authorization is on; the Callback URL takes its place |
| Post installation → Redirect on update | **on** — without it an account that already has the App never returns to starfield |
| Webhook → Active | on |
| Webhook URL | `https://<zone>/api/webhooks/github` |
| Webhook secret | the stage's `GITHUB_WEBHOOK_SECRET` |
| Permissions | Checks: read & write · Contents: read · Metadata: read · Pull requests: read |
| Subscribe to events | Check suite · Pull request · Push |
| Where can this App be installed? | Only on this account (see Operational posture) |

Then, on the App's General page:

1. Note the **App ID** and the **slug** (the last part of the App's public URL) for
   `GITHUB_APP_ID` and `GITHUB_APP_SLUG`.
2. **Generate a private key.** Save the downloaded `.pem` under `secrets/` (gitignored), for
   example `secrets/github-app-<stage>.pem`, and point `GITHUB_APP_PRIVATE_KEY_FILE` at it in
   `.env` (local or dev) or `.env.<stage>`.
3. Sync the stage secret (`pnpm secrets:sync -- --stage <stage>`, `docs/OPERATIONS.md` §
   Secrets) and roll the API so it reads the new values.
4. In the console, open Get started for a workspace and press **Install**. The App installs on the
   repositories you choose and the workspace shows `Installed on <account>`.

Locally, without an App, the wizard says "Connect GitHub" and projects can still build a local
repository through `RUNNER_LOCAL_REPOS`.

## Key-rotation runbook

### Where the key lives and how it reaches the API

The App's private key travels through three forms, one per stage:

1. On the operator's machine, a gitignored PEM under `secrets/` (`*.pem`, `*.key` and `/secrets/`
   are all in `.gitignore`), named by `GITHUB_APP_PRIVATE_KEY_FILE` in `.env` (local or dev) or
   `.env.<stage>`. `.env.example` ships `GITHUB_APP_PRIVATE_KEY_FILE=secrets/github-app-dev.pem`.
2. `pnpm secrets:sync -- --stage <stage>` (`infra/cdk/scripts/sync-app-secret.mjs`) reads that
   file and base64-encodes it into `GITHUB_APP_PRIVATE_KEY_B64`, one of the `PER_STAGE` keys it
   writes into the stage's `starfield/<stage>/app` secret. The script never prints a value.
3. The `starfield-<stage>-api` ECS task maps `GITHUB_APP_PRIVATE_KEY_B64` from that secret with
   `Secret.fromSecretsManager` (`docs/OPERATIONS.md` § Secrets), so it lands as a container
   environment variable **at task start**.

`apps/api/src/lib/github.ts`'s `privateKey()` prefers `GITHUB_APP_PRIVATE_KEY_B64`, falling back
to reading `GITHUB_APP_PRIVATE_KEY_FILE` off disk (local development only). Either way it reads
`apps/api/src/env.ts`'s `env`, which is `Env.parse(process.env)` **once, at module load**, not per
request. Consequence: **a secret sync alone changes nothing on a running task.** `pnpm
secrets:sync` updates the secret's *next* version; the API keeps signing JWTs with the key it
booted with until the task is replaced — `aws ecs update-service --cluster <cluster> --service
<service> --force-new-deployment`, or a redeploy of `starfield-<stage>-api`.

Installation tokens (`installationToken()` in `lib/github.ts`) are cached in an in-memory `Map`
keyed by installation + scope, reused until a minute before GitHub's own expiry (**1 hour**), and
are otherwise unaffected by which App key signed the JWT that minted them. A task restart clears
that cache; the next call mints fresh.

### When to rotate

- **Suspected leak** — a `.pem` committed by mistake (check `git log -- secrets/` and any fork),
  pasted into a chat or ticket, or exposed in a CI log. Rotate immediately, on that stage only.
- **Scheduled** — yearly, so a stale key is never the oldest thing standing when one is
  compromised.
- **Someone leaves** who held a copy of the `.pem` (downloaded it from GitHub, or had it under
  `secrets/`).

**Blast radius is one App per stage**, each with its own private key in its own stage secret.
Rotate one stage at a time; dev's key cannot mint tokens for staging's or prod's installations.

### Steps, per stage

GitHub allows **two private keys on an App at once**, so this is zero-downtime: the old key keeps
signing valid JWTs until you delete it.

1. **Generate the new key.** On the App's settings page (`starfield-<stage>` → General), use
   **Private keys → Generate a private key**. GitHub downloads a new `.pem` and shows its
   `SHA256:` fingerprint next to the existing one; both are valid until you delete one.
2. **Place it under `secrets/`** (gitignored), e.g. `secrets/github-app-<stage>.pem`, replacing
   the old file. Do not commit it.
3. **Point the stage's env file at it** — `GITHUB_APP_PRIVATE_KEY_FILE` in `.env` or
   `.env.<stage>`. Key name only; never paste the value anywhere.
4. **Sync the secret:** `pnpm secrets:sync -- --stage <stage>`. Confirm the printed summary shows
   `GITHUB_APP_PRIVATE_KEY_B64=set` (it never prints the value).
5. **Roll the API so it picks up the new key** — required, because `env` is read once at task boot.
   With the stage's current digests:
   ```
   pnpm --filter @starfield/cdk exec cdk deploy starfield-<stage>-api --exclusively \
     -c stage=<stage> -c zone=<zone> -c imageDigest.api=sha256:… -c imageDigest.runner=sha256:…
   ```
   A plain `aws ecs update-service --force-new-deployment` on the same cluster and service also
   works and skips a CDK diff, since no stack input changed.
6. **Verify with a request that mints a fresh installation token** — the restart cleared the token
   cache, so this proves the *new* key signs a JWT GitHub accepts. Either open New project in a
   workspace with an installation on that stage and confirm the repository list loads (it calls
   `searchRepositories`, which mints a token via `appJwt()` → `installationToken()`), or start a run
   against a connected repository and confirm the clone succeeds (`cloneToken()`, same path). The
   repository count on Get started proves nothing here: it is read from the database. A 401/403 from GitHub here means the new key did not sync or the task did not restart —
   recheck steps 4–5 before touching GitHub.
7. **Delete the old key on GitHub** — same Private keys list, remove the old fingerprint. Only
   after step 6 passes: until then the old key still works, so a failed rotation is not an outage.
   The previous task keeps running until the new one passes its health check (the circuit breaker
   in `docs/OPERATIONS.md` § Deploying rolls back a deploy whose new task cannot start).

### If the new key fails

Do not delete the old key. Both keys are valid at once by design, so nothing is broken: GitHub
still accepts JWTs signed with the old key, and if the API redeploy in step 5 failed its health
check, the circuit breaker already rolled the task back to the values it had before. Check that the
`.pem` under `secrets/` is the file GitHub just generated, re-run `pnpm secrets:sync`, and
redeploy. Delete the old key only once step 6 verifies clean.
