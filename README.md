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
- [Status](#status)
- [FAQ](#faq)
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

## Status

starfield is being published milestone by milestone, backend first, so each part can be
read and run on its own. The table shows what is in the repository today.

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

That is milestone 9 on the [roadmap](ROADMAP.md). starfield already holds the context an assistant
needs to be right rather than plausible: each project's manifest and lineage, run history, logs,
the exact model or test that failed and why, and who owns what. An MCP server will let a team point
the LLM it already uses at that context. It can then write models that fit the project, investigate
a failed run, and propose the fix.

The MCP server answers with the caller's own project roles, so a team's assistant sees only what
that team may see. Nothing leaves your infrastructure unless you send it to your own model.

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
