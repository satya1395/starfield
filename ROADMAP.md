# Roadmap

## What we are building

starfield is an **open-source, self-hosted alternative to dbt Cloud**. A company installs it in
its own AWS account, and every data team gets a place to run their dbt projects:

1. Connect a dbt project's GitHub repository and a warehouse (Snowflake, BigQuery, Postgres,
   Redshift, Databricks, DuckDB/MotherDuck).
2. Create jobs, such as "`dbt build` every morning at 6" or "build every pull request".
3. starfield runs each job in its own container and shows which models and tests passed or failed,
   with logs and history.
4. When something breaks, the team gets an alert in Slack, PagerDuty, email or a webhook. A
   failing pull request gets a red check in GitHub before it is merged.

The company keeps its data, credentials and costs inside its own cloud account, with nothing
billed per seat. Each team gets its own **workspace** and cannot see another team's projects,
credentials or runs.

## Status

| # | Milestone | What you can do when it ships | Status |
|---|---|---|---|
| 1 | Foundation | Read the design; build and test the repository | Shipped |
| 2 | Workspaces and the core API | Sign in, create a workspace, add a project, a warehouse connection and environments | Shipped |
| 3 | Running dbt | Run `dbt build` on demand or on a schedule and see the result of every model and test | In progress |
| 4 | Alerts, quality and GitHub | Get alerted on failures, track test history and source freshness, check pull requests | Planned |
| 5 | Web console | Do all of the above from a browser instead of the API | Planned |
| 6 | Deploy to AWS | Install starfield in your own AWS account and upgrade it without stopping runs | Planned |
| 7 | Easier to try and adopt | Try it with Docker alone; use it as a single team without workspaces | Planned |
| 8 | More choices of infrastructure | Use your own secret store, login provider and Postgres | Planned |
| 9 | AI assistance through MCP | Point your own LLM at your projects' lineage, runs and failures to write models and fix failures | Planned |
| 10 | Ask questions no pipeline was built for | An assistant answers a new question by composing dbt SQL over your models in a sandbox, with a budget, and says how far to trust the answer | Planned |
| 11 | Remember what was asked | Answers are kept per team and reused until a model they depend on is rebuilt | Planned |
| 12 | Grow the project from real questions | An answer people keep using becomes a tested dbt model, proposed as a pull request for a human to review | Planned |
| 13 | Governed metrics and agent cost | Ask for metrics by name through dbt's semantic layer; see what assistants cost each team | Planned |

Milestones 1 to 6 make up version 1.0. They are built in this order, backend first, and each
one works on its own before the next starts.

## Milestones toward 1.0

### 1. Foundation

The design, and the groundwork every later milestone builds on.

- The architecture and the decisions behind it: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md),
  [docs/DECISIONS.md](docs/DECISIONS.md).
- One command that lints, type-checks, tests and builds the whole repository.
- Shared definitions of every API request and response, so the server and the browser cannot
  disagree about the data.

### 2. Workspaces and the core API

A team signs in and sets up a project.

- Sign-in, workspaces, members, and roles per workspace and per project (admin, developer, viewer).
- Projects, warehouse connections and environments (for example dev and production).
- Warehouse passwords and keys go to a secret store and are never saved in the database or shown
  again.
- The database itself stops one workspace reading another's rows (Postgres row-level security).

### 3. Running dbt

The core of the product: dbt runs, reliably and in isolation.

- Jobs with commands, a schedule, and an environment to run in.
- Every run gets a fresh container that is thrown away afterwards, so one team's run cannot touch
  another's.
- Live steps and logs, plus the result of every model and test, and the dbt artifacts.
- Cancel and re-run, including "re-run from the failed model".
- Each project chooses its dbt version; upgrading starfield never changes it.

### 4. Alerts, quality and GitHub

A team finds out what broke, ideally before it is merged.

- Test results over time, source freshness, and repeated failures grouped into issues.
- Alert rules that notify Slack, PagerDuty, email or a webhook.
- Model lineage and detail from the dbt manifest.
- A GitHub App: pick a repository, build every pull request, and report a pass/fail check on it.

### 5. Web console

Everything above in the browser.

- Onboarding that gets a new user to a first successful run with a sample project.
- Screens for runs, jobs, tests, sources, issues, lineage, connections, members and settings.
- Pages that stay fast as run history grows.

### 6. Deploy to AWS

From an empty AWS account to a running install, and safe upgrades afterwards.

- Infrastructure as code (AWS CDK): network, API, runners, web console, DNS, firewall, alarms.
- A release pipeline that builds once and deploys the same images to every stage.
- Upgrades that never interrupt a running dbt job, and automatic rollback when an alarm fires.
- Guides for operating, releasing and securing an install.

## After 1.0

### 7. Easier to try and adopt

- **Docker-only start**: the whole stack in `docker compose`, so trying starfield needs nothing
  else installed.
- **Single-team mode**: one workspace created at install, for a company that does not need
  separation between teams.
- **Production promotion**: a test job and an approval step before a release reaches production.
- **Live logs**: logs streamed to the browser instead of polled.
- **API tokens**: project and workspace tokens for scripts and CI, checked on every request.
- **Tighter runner security**: one-time tokens so runner containers never hold a shared secret.

### 8. More choices of infrastructure

- Secret stores other than AWS Secrets Manager, such as HashiCorp Vault.
- Login providers other than WorkOS, through plain OpenID Connect.
- The metadata database on Amazon RDS inside your own account instead of Neon.
- Compute-minute reports per team, for chargeback.

### Toward an agentic data layer (milestones 9–13)

Today an AI assistant that works with data starts every session from nothing: it does not know
which models exist, what they mean, whether they are healthy, or what was already asked, and a
question nobody built a pipeline for has no safe way to be answered. starfield already holds most
of what an assistant needs: lineage, compiled SQL, run and test history, open issues, owners, and
a tenant boundary per team. Milestones 9 to 13 make that knowledge usable by assistants, one
step at a time. Each step is useful on its own.

Throughout:
- Teams bring their own LLM and client; starfield provides the tools and the guardrails.
- An assistant acts with the caller's own project roles, never more.
- The warehouse runs every query; starfield adds no query engine.
- An assistant never merges a pull request or writes to production schemas; a person does.

### 9. AI assistance through MCP

Needs API tokens (milestone 7), which the MCP server authenticates with.

- **Context over MCP (first, alone)**: a read-only MCP server on the API, behind the same guards
  as the console. Tools to search and describe models, follow lineage, and read runs, logs and
  open issues, with a trust status per model computed from its last build, tests, freshness and
  issues. No warehouse access, so no new risk.
- **Write models with context**: the assistant sees the project's existing models, sources,
  tests and conventions, so what it writes fits the project.
- **Investigate and fix failures**: from a failed run, the assistant gets the failing model or
  test, the error, the logs and what changed since the last good run, then proposes a fix as a
  pull request through the GitHub App.

### 10. Ask questions no pipeline was built for

- A **sandbox** environment kind: a least-privilege warehouse role, schemas that expire, and a
  budget per session; above it, a person approves.
- **Ad-hoc runs**: the assistant writes SQL with `ref()` over existing models, and the runner
  executes it with `dbt show --inline`. Because dbt compiles it, every answer knows which
  models it used.
- **Every answer says how far to trust it**: governed (an existing model or metric), derived
  (new SQL over healthy models) or exploratory, with the health and freshness of what it read.
- Every statement is tagged, so its warehouse cost is attributed to the team and the session.

### 11. Remember what was asked

- Questions and answers are stored per workspace, under the same row-level security.
- An answer is reused until a model it depends on is rebuilt, so there is nothing to expire by
  hand.
- Teams mark answers right or wrong, and see in the console what assistants have been asked.

### 12. Grow the project from real questions

- An answer that keeps being reused and accepted becomes a candidate model.
- starfield proposes it as a pull request with tests and documentation. The project's usual
  checks run, and a person reviews and merges it.

### 13. Governed metrics and agent cost

- Ingest dbt semantic models and metrics, so assistants ask for a metric by name and get the
  governed number through MetricFlow.
- Cost per answer and per team, for chargeback of assistant use.

## Good first contributions

- Paging for the Connections list and filtering for the audit log, done on the server.
- A connection smoke test for each warehouse type, using each vendor's free tier or emulator.
- Browser smoke and accessibility tests for the console.
- The infrastructure as Terraform, for teams that do not use CDK.

## Optional settings for running starfield for others

Off by default; a company using starfield internally does not need them.

- **Trial plan**: `NEW_WORKSPACE_PLAN=trial` gives new workspaces 30 days with limits on projects,
  environments and compute minutes. The default, `team`, has no limits.
- **Admin API** (`/api/staff/*`): lets an operator pause a workspace's runs or change its limits.
  Closed unless a token is configured.

## Not planned

- A hosted version of starfield.
- Running tools other than dbt.
- A chat interface or an agent runtime: teams bring their own.
- A query engine, a data catalog, or a SQL firewall: the warehouse runs queries and its grants
  decide what a sandbox may read.
- Letting an assistant merge its own pull requests or write to production schemas.
