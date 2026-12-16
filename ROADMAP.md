# Roadmap

## What we are building

starfield is an **open-source, self-hosted platform that turns questions into trusted data**. A
business user asks a question and gets an answer. An answer worth keeping becomes a dbt model, its
tests and a dashboard, in a pull request that the data team reviews.

That needs a dependable place to run dbt first, so version 1.0 is exactly that. A company installs
it in its own AWS account, and every data team gets a place to run their dbt projects:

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
| 3 | Running dbt | Run `dbt build` on demand or on a schedule and see the result of every model and test | Shipped |
| 4 | Alerts, quality and GitHub | Get alerted on failures, track test history and source freshness, check pull requests | In progress |
| 5 | Web console | Do all of the above from a browser instead of the API | Planned |
| 6 | Deploy to AWS | Install starfield in your own AWS account and upgrade it without stopping runs | Planned |
| 7 | Easier to try and adopt | Try it with Docker alone; use it as a single team without workspaces | Planned |
| 8 | More choices of infrastructure | Use your own secret store, login provider and Postgres | Planned |
| 9 | Ask a question | Ask in plain English and get an answer with its SQL, its sources, its assumptions and how far to trust it | Planned |
| 10 | Turn an answer into a model | Promote an answer to tested dbt models in a pull request, with proof that the model returns the same number | Planned |
| 11 | Dashboards as code | Keep answers as live dashboards, stored in the project's repository and reviewed like models | Planned |
| 12 | Metrics and memory | Define a metric once, correct it once, and have every later answer use it | Planned |
| 13 | Files and S3 | Ask questions of CSV, Parquet and JSON files with DuckDB, without a warehouse | Planned |
| 14 | Use it from your own assistant | Reach the same questions, lineage and failures from your own LLM client through MCP | Planned |

After 1.0, work starts at milestone 9; 7 and 8 are picked up as installs need them.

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

### From question to trusted data (milestones 9 to 14)

Today a new question waits for someone to build a model for it. Chat tools answer faster, but
nobody can check the number a month later. starfield already holds what a trustworthy answer
needs: the project's models and lineage, the health of their last build and tests, the runner that
executes dbt, and the pull request checks.

Throughout:
- Every answer shows its SQL, what it read, what it assumed and how fresh the data is.
- The warehouse runs every query and its grants apply. starfield keeps the questions, the SQL and
  the summaries, not copies of tables.
- A person merges. The assistant never merges a pull request or writes to a production schema.
- The company chooses the LLM provider and supplies its own key.

### 9. Ask a question

- **Chat in the console**: ask, get an answer with a chart, then follow up ("split by region").
- **Existing models first**: the assistant answers from the project's models with `ref()`, falls
  back to raw sources, and labels which it did: governed, derived or exploratory.
- **It asks when a term is ambiguous**, instead of guessing which "revenue" was meant.
- **Query sessions**: a container stays up for the length of a conversation, so follow-ups do not
  wait for a new one to start. It serves one person in one workspace and is then destroyed.
- **Read-only, with limits**: a separate least-privilege warehouse role, a row limit and a timeout.
- **An accuracy suite**: questions with known answers, run on every change to the assistant.
- It opens to project developers first. Business users follow once queries run under each person's
  own warehouse login, so nobody sees data through starfield that they could not see without it.

### 10. Turn an answer into a model

- **Promote** writes the models, tests and documentation for an answer, in the project's style.
- starfield builds them in a development schema and **compares the new model's number with the
  answer it came from**. A mismatch stops the promotion.
- It opens a pull request with the question, both numbers and the test results. The usual checks
  run, and a person reviews and merges.
- Promotion is a person's choice. Questions that keep coming back are suggested, never promoted
  automatically, so reviewers are not flooded.

### 11. Dashboards as code

- A dashboard is a file in the project's repository: its queries and its chart specifications.
- The console draws it and runs its queries with the viewer's own access.
- Each tile shows its lineage, from the chart to the models and sources behind it, and whether
  they are healthy.

### 12. Metrics and memory

- Metrics are defined in dbt's semantic layer, proposed from answers and reviewed in Git.
- A correction such as "exclude test accounts" becomes a proposed change to the metric, so it
  applies to every later answer.
- Past questions are kept per workspace. An answer is reused until a model it depends on is rebuilt.
- Cost per question and per team, with a budget.

### 13. Files and S3

- Query CSV, Parquet and JSON files in a company's own S3 bucket in place, through an IAM role it
  creates.
- The same chat, models, pull requests and dashboards, with DuckDB as the engine.

### 14. Use it from your own assistant

Needs API tokens (milestone 7), which the MCP server authenticates with.

- An MCP server exposes the same tools the console's assistant uses, with the caller's own project
  roles.
- From a failed run, an assistant gets the failing model or test, the error, the logs and what
  changed, and can propose a fix as a pull request.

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
- A drag-and-drop dashboard designer: dashboards are code, generated and then reviewed.
- Ingestion and connectors: other tools load the data.
- A query engine, a data catalog, or a SQL firewall: the warehouse (or DuckDB, for files) runs
  queries, and its grants decide what a person may read.
- Letting an assistant merge its own pull requests or write to production schemas.
