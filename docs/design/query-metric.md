# Giving an agent a metric's number

Status: agreed 2026-12-17. `metric_sql` and the SQL on a metric's page are built.

An agent asks for a metric, for example gross sales by month. This decides what starfield gives it.

**Decision: starfield compiles the metric to SQL and returns it with the metric's health. The agent
runs the SQL with its own user's warehouse access.** starfield does not run queries for agents.

## Why this fits the product

The goal is metrics any agent can trust. A correct number needs three things:

| Needed | Who has it |
|---|---|
| The agreed definition, as correct SQL | starfield, from the project's dbt semantic layer |
| Whether the data behind it is good right now: which build, which failed test, how many rows | starfield, from its own record of every build and test |
| A connection to the warehouse | the warehouse's own tools, which already handle logins, limits and cost |

Running the query adds nothing to the first two. It would make starfield a query engine, with
logins, connection pools, timeouts, cost limits and a result cache to build and defend, and the
[roadmap](../../ROADMAP.md) lists a query engine under Not planned.

## How others do it

| Who runs the query | Examples | What it means |
|---|---|---|
| The product, with a stored login | dbt's hosted Semantic Layer, Lightdash, Cube | Queries run as a login the product stores. The product runs a query service, and often a cache. |
| The warehouse | Snowflake semantic views with its MCP server, Databricks metric views | Queries run under the warehouse's own permissions. Each works on one warehouse only. |
| The agent, with SQL it was given | `get_metrics_compiled_sql` in dbt's MCP server | No stored login and no query service. The agent needs its own way to reach the warehouse. |

starfield takes the third, and adds the health of the data behind the number.

## What the agent gets

An MCP tool, `metric_sql`, and the same operation at `POST /api/metrics/sql`. Both take a project
token with the `metrics:read` scope.

- **Asks with**: one or more metrics; optionally dimensions to split by, a time grain, a date range,
  filters, an order and a limit; and an environment, production by default.
- **A filter is a dimension, an operator and a value**, never SQL text. MetricFlow copies a filter's
  text into the SQL as it is, so `'x'; drop table y` would have come back inside SQL that starfield
  tells the agent to run. The compiler writes the condition and quotes the value for the warehouse.
- **An argument it does not know is refused.** Ignoring a misspelt filter would give a wrong number
  that looks right.
- **Gets**:
  - the SQL, in the warehouse's dialect, with full table names for that environment;
  - each metric's health, the build it is true up to and, when it is not healthy, why. It covers
    every table the SQL reads for that metric: splitting sales by a customer's region also reads
    `customers`, so the answer is only as good as that table. A table no build reported on is named;
  - the days it covers. MetricFlow widens a range to whole periods, so 10 to 20 January by month
    counts all of January, and the answer says so;
  - the project's warning, if its rule for unhealthy metrics attaches one;
  - one instruction: run the SQL as it is, and give the health with the number.
- **A held-back metric gets no SQL**, only its state and the reason, as `read_metric` does today.
- **A request that does not compile** gets the reason. MetricFlow names the metrics and dimensions it
  does know, so the agent can correct itself.
- **Every request is logged** as a question: the agent, the metrics, the health it was sent with, and
  the SQL.

## How it compiles

With **MetricFlow**, dbt's own engine (Apache 2.0 since 0.209.0). Our own compiler would drift from
dbt on cumulative and conversion metrics, joins and offsets, and a number that differs from dbt's
breaks the promise.

- **It reads one file**, dbt's `semantic_manifest.json`, which runs upload. A request compiles
  against the one from the environment's newest finished run: while a run is going, its file can
  describe columns it has not built. An environment that builds branches (CI) gets no SQL.
- **It runs as a child process of the API**: a small Python program that reads a request and writes
  SQL. It has an empty environment and its own system user, so it holds no secret. It stays up
  between requests. A request that takes over five seconds (15 when it has a file to parse) ends it,
  and the next request starts another.
- **No new service, queue or login.** The API image gains Python and about 25 MB of packages. CI
  builds that image and compiles a metric in it on every pull request.

Tested on 2026-12-17 with MetricFlow 0.214.0, outside the API, with a client that refuses every
warehouse call:

| Question | Result |
|---|---|
| Does it need dbt or a warehouse? | Neither. It made no warehouse call. |
| Which warehouses? | Snowflake, BigQuery, Databricks, Redshift, Postgres and DuckDB each compiled all five test requests: a total, a ratio, a derived metric over a date range, a join with a filter, and two metrics together. |
| Which dbt lines? | Manifests written by 1.9, 1.10, 1.11 and 1.12 all compiled. |
| Is the number right? | On DuckDB, all five ran. The total and the ratio matched SQL written by hand, on the example project's small data. The other warehouses' SQL was compiled but not run. |
| How fast? | 0.8 s to start, then 1 to 7 ms a request, in about 60 MB of memory. |
| A large project? | 200 semantic models and 600 metrics: 0.6 s to load, 4 ms a request, 96 MB. |
| Two models that define the same dimension on the same entity? | MetricFlow calls the name ambiguous and refuses it. The agent is told which names do work. |
| A hostile filter? | Jinja in it is sandboxed, but its text reaches the SQL unchecked, so `metric_sql` takes no filter text. |

## What this gives up

- **An agent with no warehouse access gets no number.** It can still say what the metric means and
  whether it can be trusted, and hand over the SQL. This is the real cost, and it falls on chat
  assistants set up without a warehouse tool.
- **starfield does not see the result.** It logs the SQL it handed out, not the number, and cannot
  tell whether the agent changed the SQL before running it.
- **A build can land between the answer and the query.** The answer names its build, so the agent can
  ask again.

**What would change the decision:** teams adopting this whose agents mostly cannot reach the
warehouse. Running queries would then be an opt-in on top. The compile step and the answer's shape
stay the same.

## Ask is separate

Ask, in the console (milestone 9), does run queries, because a person is waiting in front of it and
has no other tool. It does so in a session that serves one person, accepts one `SELECT` at a time
through a login that can only read, and ends with the conversation. Agents do not use it. The
read-only login per environment ships with Ask, not with `metric_sql`.

Draft as metric compares two numbers, so it also runs inside an Ask session.

## Pull requests, in order

1. **`metric_sql`** over MCP and in the API: runs upload `semantic_manifest.json`, the compile
   process, the health and the rule, and the question log.
2. **The SQL on a metric's page** in the console, which milestone 7 lists. A person picks the period
   and one column to split by, and sees the SQL whatever the metric's health, with a note when agents
   do not get it. Looking at it is not logged as an agent's question.

## Considered and dropped

- **starfield runs the query**, in any of three places: a runner task per query (30 to 90 s each), the
  API itself (every workspace's warehouse login inside the API), or a long-lived query worker (the
  first version of this design). All three are a query engine.
- **`run_query`**, read-only SQL over MCP. An agent that can write SQL needs warehouse access, and
  then it does not need starfield to run it.
- **Compiling every combination during the build.** A filter or a second dimension multiplies the
  combinations, and compiling on request takes milliseconds.
