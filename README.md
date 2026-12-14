# starfield

**The open-source dbt platform you run in your own cloud.** Connect a Git repository and a
warehouse, schedule jobs, and follow runs, logs, test results, source freshness and alerts. One
install serves every data team in the company, each in its own workspace with its own projects,
credentials and members.

## Why

dbt gives a team a command-line tool. Running it in production still takes a scheduler, a place
for warehouse credentials, a record of what ran and what broke, checks on pull requests, and
alerts. Companies either assemble that from an orchestrator, a secrets manager and CI, or send
their credentials to a hosted service. starfield is that layer as one install inside your own
account, built so that one team's project can never reach another team's credentials or data.

How it is put together: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). The reasoning, the options
weighed and the running cost: [docs/DECISIONS.md](docs/DECISIONS.md).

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
