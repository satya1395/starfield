# Roadmap

## What we are building

starfield is an **open-source, self-hosted dbt platform with a metric layer that any AI agent can
use**. A company installs it in its own cloud account. Its data teams run their dbt projects there,
define their metrics there, and connect the assistants people already use (Claude, ChatGPT,
Cursor, or their own) to those metrics through MCP.

An agent asking starfield for a number gets the number and whether it can be trusted right now.
starfield runs the dbt builds and tests behind every metric, so it knows when a figure is current,
when it is only true up to an earlier build, and when it is broken. It says so, and says why, so
the agent can pass that on instead of presenting a stale figure as today's.

Version 1.0 is the dbt platform that this rests on. Every data team gets a place to run their dbt
projects:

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
| 4 | Alerts, quality and GitHub | Get alerted on failures, track test history and source freshness, check pull requests | Shipped |
| 5 | Web console | Do all of the above from a browser instead of the API | Shipped |
| 6 | Deploy to AWS | Install starfield in your own AWS account and upgrade it without stopping runs | Shipped |
| 7 | Metric layer | See every metric in a project, what it is built on, and whether it can be trusted right now; get alerted when it cannot | Shipped |
| 8 | Connect any agent | Give Claude, ChatGPT, Cursor or your own agent the project's metrics, their health and then their values through MCP, with a token, limits and a log of every question | In progress |
| 9 | Ask, for engineers | Research a question in the console with the same tools, and turn an answer worth keeping into a metric, checked to return the same number | Planned |
| 10 | Grow the metric layer | When an agent asks for a metric nobody has defined, draft it as a tested pull request that a person merges | Planned |
| 11 | Easier to try and adopt | Try it with Docker alone; use it as a single team without workspaces | Planned |
| 12 | More choices of infrastructure | Use your own secret store, login provider and Postgres | Planned |
| 13 | Files and S3 | Define metrics on CSV, Parquet and JSON files with DuckDB, without a warehouse | Planned |

Milestones 1 to 6 make up version 1.0. They were built in this order, backend first, and each
one works on its own before the next starts.

After 1.0, work continues with milestones 7 to 10, in order. Milestones 11 and 12 are picked up
as installs need them.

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

### Metrics any agent can trust (milestones 7 to 10)

People now ask their assistants for numbers. An assistant that writes its own SQL against raw
tables gives a plausible answer that nobody can check. An assistant that reads a metric layer gives
the agreed definition, but not whether last night's build behind it failed. starfield already holds
both halves: the project's models, tests and lineage, and the result of every build.

Throughout:
- Metrics are defined in the project's dbt repository, in dbt's semantic layer YAML, and are
  changed through pull requests like any model.
- Every answer carries its health and the build it comes from. starfield never presents data as
  current when it is not.
- The warehouse runs every query. For an agent, starfield compiles the metric to SQL and the agent
  runs it with its own user's warehouse access; only Ask (milestone 9) runs queries itself, under a
  read-only login with a row limit and a timeout. starfield keeps the questions and the SQL, not
  copies of tables ([design](docs/design/query-metric.md)).
- A person merges. An agent may open a pull request, but never merges one or writes to a
  production schema.
- starfield does not call an LLM for an agent: the agent brings its own model. Only the console's
  Ask (milestone 9) calls one, with the provider and key the company chooses.

### 7. Metric layer

- **A Metrics page** for each project and environment: every metric, the model it is built on, and
  its health now and over the last 14 runs.
- **Health from the last build.** starfield reads each metric's models and their tests from the
  latest run:
  - *Healthy*: the models built and their tests passed.
  - *Test warning*: the models built, and a test warned.
  - *Failed test*: the models built, but an error-level test on them failed. The warehouse
    already holds the new rows, including the ones the test flagged, so the number is current but
    not trusted. starfield shows the test and how many rows failed it.
  - *Old data*: a model the metric needs failed or was skipped in the latest run (for example
    because a test before it failed), so the warehouse still holds the last good build and the
    metric is only true up to it. starfield shows that build, its time, and what stopped the
    latest one (for example "214 orders have no customer").
  - *Broken*: the metric does not compile, or it has never had a good build.
  - When more than one applies, the worst one counts, in the order Broken, Old data, Failed test,
    Test warning.
- **One metric's page**: its definition, time dimension, the dimensions it can be split by, its
  owner and file, the compiled SQL, and its lineage from source to metric with the state of each
  step.
- **Alert rules on metric health**: a rule fires when a run leaves a metric *Failed test*, *Old
  data* or *Broken* (or, if asked, *Test warning*), not only on a failed run. It can be limited to
  some metrics by name, and "once per issue" sends when a metric gets worse, not on every run that
  repeats it.

### 8. Connect any agent

- **API tokens** for a project or a workspace, with scopes (metrics; models and lineage; runs),
  an expiry, and a name such as "Release checker". They are checked on every request, and turning
  one off works at once.
- **An MCP server** at `/api/mcp` that authenticates with those tokens. Its tools:
  - `list_metrics`, `read_metric`: each metric's definition, its health, the build it is true up
    to and, when it is not healthy, why;
  - `metric_sql`: the SQL for a metric, with its health (below);
  - `search_models`, `read_model`, `lineage`;
  - `run_status`, `failing_tests`;
  - `open_pull_request`: proposes a change; a person merges.
- **Compile a metric**, through the API and `metric_sql`: an agent names the metric, the dimensions,
  the dates and any filter, and starfield returns the SQL dbt's own engine (MetricFlow) writes for
  it, with the metric's health, the build it is true up to and, when it is not healthy, why. The
  agent runs the SQL in the warehouse. starfield does not run it, so it stores no login for agents.
- **A rule for unhealthy metrics**, set per project for each state on the Agents page. By default *Test warning*,
  *Failed test* and *Old data* are sent with a warning, and *Broken* is held back. A warning tells
  the agent what to tell its user ("do not present this as today's figure", or "this includes 214
  rows that failed a test") and where to look. A held-back metric is still listed, with its state and reason
  but no definition or SQL, so the agent can say why it cannot answer.
- **An Agents page**: connect an agent with the copy-paste setup for Claude Code, Claude, ChatGPT,
  Cursor or any MCP client, see that it connected, and see each agent's owner, scope, questions and
  last use. The Metrics page shows how often agents asked for each metric.
- **A limit on calls**: each agent may make 120 calls a minute, and one that goes over is told how
  long to wait. An operator can change the number for a workspace.
- **Every question is logged** in the audit log: which agent, which metric or query, and what
  health it was sent with.
- Each agent reads the warehouse with the access its user gave it, so the warehouse's grants decide
  what it may see. An agent with no warehouse access still gets a metric's meaning, health and
  SQL, but no number.

### 9. Ask, for engineers

- **A chat in the console** for project developers to research a question: it uses the same tools
  as the MCP server, shows the SQL it ran, what it read and the health of each metric and model it
  used, and takes follow-ups ("split by region").
- **Metrics first**: it answers from defined metrics when one fits, then from models with `ref()`,
  then from raw sources, and labels which it did.
- **It asks when a term is ambiguous**, instead of guessing which "revenue" was meant.
- **Draft as metric**: when an answer is worth keeping, the engineer turns it into a metric.
  starfield writes the model, the metric and its tests in the project's style, builds them in a
  test copy of the environment, and **checks that the new metric returns the same number as the
  answer it came from**. A mismatch stops the draft. Otherwise it opens a pull request with the
  question, both numbers and the test results; the usual checks run, and a person merges.
- **Investigate from a metric**: a metric that is *Failed test*, *Old data* or *Broken* has an
  Investigate button that opens Ask with the metric, its failed run and its lineage already in
  view.
- **Read-only, with limits**: Ask runs its queries through a read-only login for the environment,
  with a row limit and a timeout. It is the one place starfield queries a warehouse for a person.
- **An accuracy suite**: questions with known answers against the example project, run on every
  change to the assistant.
- It is a research tool, not a reporting tool: it does not save charts or build dashboards. What
  is worth keeping becomes a metric.

### 10. Grow the metric layer

Engineers grow the metric layer by hand with Ask (milestone 9). This milestone opens the same
drafting to agents.

- **"No such metric" is an answer, not a guess.** When an agent asks for a metric that does not
  exist, starfield says so, names the closest metrics, and says where the data seems to live (for
  example a column that has never been modelled).
- **Asked for but not defined**: the Metrics page lists what agents asked for and could not get,
  and how often.
- **Draft it**: from that list, or when the agent's user says yes, starfield drafts the metric
  through the same flow as Ask's Draft as metric: a test copy, its tests, and a pull request with
  the question that started it. Nothing changes for anyone until a person merges it.
- Drafting is always a person's choice. Questions that keep coming back are suggested, never
  drafted automatically, so reviewers are not flooded.

### 11. Easier to try and adopt

- **Docker-only start**: the whole stack in `docker compose`, so trying starfield needs nothing
  else installed.
- **Single-team mode**: one workspace created at install, for a company that does not need
  separation between teams.
- **Production promotion**: a test job and an approval step before a release reaches production.
- **Live logs**: logs streamed to the browser instead of polled.
- **Tighter runner security**: one-time tokens so runner containers never hold a shared secret.

### 12. More choices of infrastructure

- Secret stores other than AWS Secrets Manager, such as HashiCorp Vault.
- Login providers other than WorkOS, through plain OpenID Connect.
- The metadata database on Amazon RDS inside your own account instead of Neon.
- Compute-minute reports per team, for chargeback.

### 13. Files and S3

- Metrics on CSV, Parquet and JSON files in a company's own S3 bucket, queried in place with
  DuckDB through an IAM role the company creates.
- The same metric pages, health, agents and pull requests as a warehouse project.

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
- Dashboards and a BI tool. Agents, and the BI tools a company already has, read the metrics.
- An LLM of starfield's own for agents: each agent brings its own model.
- Ingestion and connectors: other tools load the data.
- A query engine, a data catalog, or a SQL firewall: the warehouse (or DuckDB, for files) runs
  queries, and its grants decide what a role may read.
- Letting an agent merge its own pull requests or write to production schemas.
