# starfield

| Category | Badges |
|---|---|
| License | [![License](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE) |
| Build | [![CI](https://github.com/satya1395/starfield/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/satya1395/starfield/actions/workflows/ci.yml) [![CodeQL](https://github.com/satya1395/starfield/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/satya1395/starfield/actions/workflows/codeql.yml) |
| Stack | ![Node 22](https://img.shields.io/badge/node-22-339933?logo=node.js&logoColor=white) ![Python 3.12](https://img.shields.io/badge/python-3.12-3776AB?logo=python&logoColor=white) ![PostgreSQL 16](https://img.shields.io/badge/postgres-16-4169E1?logo=postgresql&logoColor=white) ![dbt 1.9–1.12](https://img.shields.io/badge/dbt-1.9%E2%80%931.12-FF694B?logo=dbt&logoColor=white) |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/starfield-logo-dark.png">
  <img src="docs/img/starfield-logo.png" alt="starfield" width="480">
</picture>

**starfield** is the open-source dbt platform you run in your own cloud.

Connect a Git repository and a warehouse, schedule jobs, and follow runs, logs, test results,
source freshness and alerts. One install serves every data team in the company, each in its own
workspace with its own projects, credentials and members.

dbt gives a team a command-line tool. Running it in production still takes a scheduler, a place
for warehouse credentials, a record of what ran and what broke, checks on pull requests, and
alerts. Companies either assemble that from an orchestrator, a secrets manager and CI, or send
their credentials to a hosted service. starfield is that layer as one install inside your own
account, built so that one team's project can never reach another team's credentials or data.

## What it looks like

<a href="docs/img/screens/home.png"><img src="docs/img/screens/home.png" alt="Project home: what needs attention, the last run, test and source health, and the schedule"></a>

<table>
  <tr>
    <td width="50%"><a href="docs/img/screens/run.png"><img src="docs/img/screens/run.png" alt="Run detail: the failing step, its timeline, and dbt's logs with the errors highlighted"></a></td>
    <td width="50%"><a href="docs/img/screens/issues.png"><img src="docs/img/screens/issues.png" alt="Issues: failures grouped by signature, with how often they occur and what they affect"></a></td>
  </tr>
  <tr>
    <td><b>Run detail.</b> Which step failed and why, the timeline, and dbt's own logs with errors and warnings picked out.</td>
    <td><b>Issues.</b> Every failure grouped by its signature, with how often it recurs, which models it affects, and whether it is new or regressed.</td>
  </tr>
</table>

Screens from the demo workspace. Each team sees only its own projects.

**Table of contents**

- [Project focus](#project-focus)
- [Principles](#principles)
- [Requirements](#requirements)
- [Getting started](#getting-started)
- [Status](#status)
- [FAQ](#faq)
- [What is in the repository](#what-is-in-the-repository)
- [Docs](#docs)
- [How this is built](#how-this-is-built)
- [Contributing](#contributing)
- [License](#license)

## Project focus

starfield is for a company where many data teams run dbt and someone has to keep it safe and
consistent: a platform team, or the first data engineer who will become one.

- **Many teams, one install.** Each team works in its own workspace; the database itself keeps
  workspaces apart.
- **Any common warehouse.** Snowflake, BigQuery, Databricks, Redshift, Postgres and DuckDB,
  side by side in one install.
- **Your cloud, your data.** It runs in your own AWS account. Credentials, code and results
  never leave it.

**What a team sees day to day**

<table>
  <tr>
    <td width="33%"><a href="docs/img/screens/tests.png"><img src="docs/img/screens/tests.png" alt="Tests: pass rate, failing and flaky tests, and two weeks of results per test"></a></td>
    <td width="33%"><a href="docs/img/screens/lineage.png"><img src="docs/img/screens/lineage.png" alt="Lineage: models coloured by their last result, with a model's build and neighbours"></a></td>
    <td width="33%"><a href="docs/img/screens/alerts.png"><img src="docs/img/screens/alerts.png" alt="Alert rules: which failures go to which Slack, PagerDuty or email channel, and what was sent"></a></td>
  </tr>
  <tr>
    <td><b>Tests</b> with their history, failing rows and flaky ones called out.</td>
    <td><b>Lineage</b> coloured by each model's last result.</td>
    <td><b>Alert rules</b> that route each kind of failure to the right channel.</td>
  </tr>
</table>

starfield runs dbt and nothing else. It is not a general workflow orchestrator; if a pipeline
needs steps beyond dbt, run starfield jobs from your orchestrator or trigger them from CI.

## Principles

- **Teams kept apart by the database, not by convention.** Every request runs in a transaction
  on a database role that row-level security applies to, with the workspace set for that
  transaction only. A forgotten `where` returns no rows instead of another team's. See
  [docs/SECURITY.md](docs/SECURITY.md) and `apps/api/src/db.ts`.
- **One container per run.** Each run gets a fresh task, pinned to its image and destroyed
  afterwards. Runner authentication is scoped to that one run, so a runner executing one team's
  project cannot report on another's. See [docs/code-map/runs.md](docs/code-map/runs.md).
- **Upgrades that do not interrupt work in flight.** Schema changes are expand then contract,
  the runner protocol is versioned and refused at claim rather than mid-run, and images are
  promoted by digest. See [docs/RELEASES.md](docs/RELEASES.md).
- **Credentials never reach the browser.** Connections store secret references; the API
  resolves a warehouse profile when a run is claimed and hands it to the one task that needs it.
- **A dbt version pinned per project.** Upgrading the platform never moves a project to a new
  dbt version; the owning team chooses when.
- **Screens that load what they show.** Live views poll responses under 500 bytes and summaries
  are SQL aggregates, so a screen's cost does not grow with run history.

## Requirements

starfield is tested with:

| | Version |
|---|---|
| Node.js (API and console) | 22 |
| Python (runner) | 3.12 |
| PostgreSQL (metadata database) | 16 |
| dbt Core | 1.9, 1.10, 1.11, 1.12 (each project pins its line; 1.12 is the default) |
| Warehouses | Snowflake, BigQuery, Databricks, Redshift, Postgres, DuckDB / MotherDuck |
| Cloud for production installs | AWS (ECS Fargate, CloudFront, Secrets Manager), deployed with CDK |

Sign-in uses WorkOS, and GitHub access uses a GitHub App you create. Other secret stores, login
providers and databases are on the [roadmap](ROADMAP.md).

## Getting started

Run the whole stack on your machine. It needs Node 22, Docker, and Python 3.12 for the runner.

```bash
corepack enable            # provides pnpm
pnpm install
docker compose up -d       # Postgres 16 on :5433
cp .env.example .env
pnpm db:migrate && pnpm db:seed
pnpm dev                   # console on :5173, API on :8787
```

Open http://localhost:5173 and use the dev login. The seed creates a workspace with a sample
project. To execute a run, start a runner in a second terminal; it uses the DuckDB example
project in `examples/`, so no warehouse account is needed:

```bash
python3 -m venv apps/runner/.venv && apps/runner/.venv/bin/pip install -e "apps/runner[dev]"
pnpm dev:runner
```

Then press **Run now** on the `local_build` job.

To let the API write a metric's SQL for agents, install its compiler once with
[uv](https://docs.astral.sh/uv/) (the API image already has it):

```bash
uv sync --directory apps/api/metric-compiler
```

Other commands: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm storybook`,
`pnpm verify` (all four checks).

Notes:

- API tests run only against `TEST_DATABASE_URL` and skip without it. Stop any local runner before
  `pnpm test`: the protocol test claims its own run.
- Seeded historical runs show sample content; runs executed by a runner show real models, tests,
  sources and artifacts.
- For one team only, create a single workspace. A mode that hides workspaces altogether is on the
  [roadmap](ROADMAP.md).
- Deploying to AWS needs your own account, domain, WorkOS application and GitHub App. The
  hostnames in the docs are placeholders (`example.com`). See [docs/OPERATIONS.md](docs/OPERATIONS.md).

## Status

| # | Milestone | What you can do when it ships | Status |
|---|---|---|---|
| 1 | Foundation | Read the design; build and test the repository | Shipped |
| 2 | Workspaces and the core API | Sign in, create a workspace, add a project, a warehouse connection and environments | Shipped |
| 3 | Running dbt | Run `dbt build` on demand or on a schedule and see the result of every model and test | Shipped |
| 4 | Alerts, quality and GitHub | Get alerted on failures, track test history and source freshness, check pull requests | Shipped |
| 5 | Web console | Do all of the above from a browser instead of the API | Shipped |
| 6 | Deploy to AWS | Install starfield in your own AWS account and upgrade it without stopping runs | Shipped |
| 7 | Metric layer | See every metric in a project, what it is built on, and whether it can be trusted right now | Planned |
| 8 | Connect any agent | Give Claude, ChatGPT, Cursor or your own agent the project's metrics through MCP, with a token, limits and a log of every question | Planned |
| 9 | Ask, for engineers | Research a question in the console with the same tools, and turn an answer worth keeping into a metric, checked to return the same number | Planned |
| 10 | Grow the metric layer | When an agent asks for a metric nobody has defined, draft it as a tested pull request that a person merges | Planned |
| 11 | Easier to try and adopt | Try it with Docker alone; use it as a single team without workspaces | Planned |
| 12 | More choices of infrastructure | Use your own secret store, login provider and Postgres | Planned |
| 13 | Files and S3 | Define metrics on CSV, Parquet and JSON files with DuckDB, without a warehouse | Planned |

What each milestone contains, and what comes after: [ROADMAP.md](ROADMAP.md).

## FAQ

### Why not use dbt Core on Snowflake?

They run dbt well. They do not give you a dbt platform. dbt Projects on Snowflake offers building
blocks: Tasks for scheduling, event tables for logs, roles for access, and a CLI for CI. Turning
those into something many teams can use safely is a platform team's full-time job:

- onboarding each team;
- permissions per project;
- a build and a check on every pull request;
- alerts that reach the right channel;
- an audit trail;
- dbt upgrades that never break a project.

That job is also tied to one warehouse.

starfield is that platform, self-hosted in your own cloud account:

- every team gets a workspace;
- every project gets its own environments, roles and pinned dbt version;
- every pull request gets a build and a pass/fail check;
- every failure reaches the team that owns it.

It works the same whether a team is on Snowflake, BigQuery, Databricks, Redshift, Postgres or
DuckDB.

### Can my team use its own LLM with starfield?

Yes. starfield has an MCP server at `/api/mcp`, so the assistant a team already uses (Claude,
ChatGPT, Cursor or its own) can read a project's metrics, their definitions and whether each can
be trusted right now, and, if the token allows, its models, lineage, runs and failing tests. The
token is one the team controls (the project's Agents page, or Settings, then Tokens). For Claude
Code:

```bash
claude mcp add --transport http starfield https://<your-console>/api/mcp --header "Authorization: Bearer <token>"
```

For a number, the assistant asks for the metric (`metric_sql`), starfield returns the SQL and whether
the data behind it can be trusted, and the assistant runs it with its own warehouse access. starfield
does not run it and does not call an LLM for it.
The engineers' Ask in milestone 9 uses the LLM provider and key your company chooses.

starfield already holds the context an assistant needs to be right rather than plausible: each
project's manifest and lineage, run history, logs, the exact model or test that failed and why,
and who owns what. With the metric layer (milestone 7), every number it hands an agent also says
whether it can be trusted right now, and why not when it can't.

## What is in the repository

| Part | What it is |
|---|---|
| `apps/web` | Console: Vite + React 19, TanStack Router and Query, Tailwind v4 |
| `apps/api` | Hono on Node 22: HTTP API, sessions, runner protocol, scheduler, alert engine |
| `apps/runner` | Python runner that executes dbt in a one-shot container per run |
| `packages/db` | Drizzle schema and Postgres migrations, including row-level security |
| `packages/contracts` | zod schemas shared by the API and the console; OpenAPI is generated from them |
| `packages/ui` | Design tokens and components, with Storybook |
| `infra/cdk` | AWS CDK: network, ECS Fargate, CloudFront, WAF, alarms, GitHub OIDC deploys |

## Docs

- [docs/DECISIONS.md](docs/DECISIONS.md): the problem, the options weighed, what it costs to run.
- [ROADMAP.md](ROADMAP.md): milestones, status, and what comes after 1.0.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the pieces fit.
- [docs/SECURITY.md](docs/SECURITY.md): security posture, row-level security, runner authentication.
- [docs/RELEASES.md](docs/RELEASES.md): the release model.
- [docs/OPERATIONS.md](docs/OPERATIONS.md): stages, stacks, deploying, secrets, cost, observability.
- [docs/GITHUB-APP.md](docs/GITHUB-APP.md): reaching your GitHub organization through an App.
- [docs/code-map/](docs/code-map/): how each flow works in code, with links to the functions.
- [docs/generated/](docs/generated/): schema, API routes and module graph, generated from the code.

## How this is built

starfield is built with Claude Code as the implementer. I set the scope, choose the architecture
and make the calls that shape it: one container per run instead of a worker pool, row-level
security instead of filters in application code, a pinned dbt version per project, and
expand-then-contract releases. I review the work part by part and send back what does not hold
up. The documents in `docs/` record those decisions and the reasoning; the `CLAUDE.md` files at
the root and in each package are the working rules the agent follows.

## Contributing

Bug reports, fixes and roadmap items are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md);
report security problems privately as described in [SECURITY.md](SECURITY.md). Participation is
covered by the [code of conduct](CODE_OF_CONDUCT.md).

## License

Apache-2.0. See [LICENSE](LICENSE).
