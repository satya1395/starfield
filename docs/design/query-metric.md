# Querying a metric

Status: agreed 2026-12-17; being built in the order under [Pull requests, in order](#pull-requests-in-order).

This decides how starfield runs a query against a project's warehouse. The first user is
`query_metric`, the MCP tool that returns a metric's value (milestone 8). The same path then serves
`run_query` (milestone 8) and Ask's Draft as metric (milestone 9). So the choice here is made once.

## What has to stay true

From the [roadmap](../../ROADMAP.md):

- The warehouse runs every query, under a read-only role, with a row limit and a timeout.
- Every answer carries the metric's health and the build it is true up to. A metric the project
  holds back from agents (by default, *Broken*) is not queried at all.
- The definition is dbt's semantic layer. starfield must return the number dbt's own engine
  would return for the same metric.
- starfield keeps the questions, the SQL and the results' metadata, not copies of tables.
  (Caching, below, asks to relax this a little.)

## What exists today

- **The API reads warehouse secrets but never connects to a warehouse.**
  - It resolves a connection's secret (Secrets Manager, cached five minutes, `lib/secrets.ts`)
    only to put the profile into a runner's claim.
  - Connection tests already go through a runner. They are queued as `connection_tests` rows, the
    runner claims one, runs `dbt debug` against a throwaway project, and reports back.
- **Runners are one-shot Fargate tasks** with no AWS permissions. Each costs about $0.0008 a
  minute, takes tens of seconds to start, and carries every adapter for every supported dbt line.
- **Each environment has one connection and one role, and builds use it**, so that role can
  write. There is no read-only login yet.
- **Runs keep part of dbt's output.** They upload `manifest.json`, `run_results.json`,
  `sources.json` and `catalog.json`, but not `semantic_manifest.json`, which a metric query
  needs.
- **The `metrics` table holds each metric's definition in summary**: its formula, filter,
  dimensions and models. It doesn't hold compiled SQL.

## Question 1: who turns a metric request into SQL

A request names metrics, dimensions to split by, a time grain, a filter and a date range. Turning
it into SQL means joining semantic models, applying the metric's own filter, and handling ratio,
derived, cumulative and conversion metrics, for each warehouse's SQL dialect.

| Option | For | Against |
|---|---|---|
| **MetricFlow**, dbt's own engine (Apache 2.0 since 0.209.0, October 2025) | The same SQL dbt Cloud's semantic layer runs, so the number matches by construction. Every metric type, join and dialect. | Python, so it runs where Python runs. Its version has to track the semantic manifest format of the project's dbt line. |
| **Our own compiler** in TypeScript | Runs in the API, with no new process. | Simple, ratio and derived metrics are a few hundred lines. Cumulative windows, conversion metrics, multi-hop joins, offsets and filling nulls are where a hand-written compiler drifts from dbt. A number that differs from dbt's breaks the one promise this feature makes. |

**Recommendation: MetricFlow.** It is a library starfield uses, not a product it builds on: the
definitions stay in the project's own YAML.

- Compiling only needs the dialect and `semantic_manifest.json`, so it runs in its own virtualenv
  in the runner image, without dbt-core. That avoids pinning a single dbt version across lines
  1.9 to 1.12.
- Runs start uploading `semantic_manifest.json` (one line in the runner's `ARTIFACT_NAMES`). A
  query compiles against the semantic manifest of the latest run in its environment that updates
  lineage.

## Question 2: who sends the SQL to the warehouse

| | A. A runner task per query | B. The API connects itself | C. A query worker (recommended) |
|---|---|---|---|
| How | Queue the query like a connection test; a fresh Fargate task claims it. | Node drivers for each warehouse, called from the API process. | The runner image started in a long-lived mode. It claims queries from a queue the way runners claim runs. |
| First answer | 30–90 s, every time | Warehouse time only | 30–90 s after idle, then warehouse time plus about 1–3 s |
| Compute cost | About $0.001–0.002 a query | None added | One small Fargate task: about $18–36 a month always on, close to $0 when idle if it stops itself |
| Credentials | In a claim, to a task with no AWS permissions (as today) | Held in the API's memory and connection pools, for every workspace | In a claim, to a task with no AWS permissions (as today) |
| Network | Runner egress (as today) | The API connects to hosts that workspace admins type in, over six database protocols. That's the server-side request forgery problem `lib/outbound.ts` solves for webhooks, but much wider. | Runner egress, in its own security group |
| A runaway query | Its own task | Shares the API's process and connection limits | Its own task |
| New code | Least | Six drivers, plus a Python sidecar for MetricFlow anyway | A serve loop in the runner, a claim endpoint, one CDK service |
| Fits an agent mid-conversation | No | Yes | Yes, once warm |

**Recommendation: C, a query worker that stops itself when idle.**

- A is too slow for an agent that is in the middle of answering someone.
- B is fastest, but it moves warehouse credentials and connections into the API and gives the API
  a new class of outbound connections to defend. And because of question 1, it still needs a
  Python process next to it.
- C keeps the security model the runners already have, and reuses their adapters, dbt lines,
  claim flow and per-run token model. It adds one process that can be warm.

How the worker runs:

- **Starting and stopping.** The API launches it when a query is queued and no worker is
  running, the same way `launchRunners` starts runners. The worker exits after
  `QUERY_WORKER_IDLE_MINUTES` (default 15) without a query. Setting `0` keeps one always on, for
  teams that would rather pay about $20 a month than wait for a cold start.
- **Waiting for the result.** The MCP call waits up to 45 seconds. If the worker is still
  starting, the tool answers "Starting the query worker; call again in a minute" with a query id.
  The id is the same for the same request, so calling again picks up the result.
- **Executing.** Version 1 runs the SQL with `dbt show --inline … --limit 1001 --output json`
  against a throwaway project, like the connection test. That is one code path for every adapter,
  with an overhead of a few seconds. Keeping warehouse sessions open inside the worker can come
  later, if that overhead matters.

## Limits

- **A separate read-only login per environment.** Each environment gets an optional query
  connection, an expand-only migration. `query_metric` refuses until one is set ("Set a read-only
  connection for production in Settings"). It never falls back to the build login, which can
  write.
- **A timeout**: 30 s by default, at most 120 s, set per project. It is enforced in the warehouse
  where the warehouse allows it (Snowflake `STATEMENT_TIMEOUT_IN_SECONDS`, Postgres and Redshift
  `statement_timeout`, BigQuery's job timeout) and always by the worker. The connection smoke
  tests check each one.
- **Bytes scanned**: on BigQuery, `maximum_bytes_billed`, 10 GB by default. Elsewhere the timeout
  and the environment's warehouse size bound the cost.
- **Rows**: at most 1,000. The worker asks for 1,001, so the answer can say it was cut.
- **Rate**: per project, two queries running at once and a queue of at most 20. Per token, 30 a
  minute. A project's daily total shows on the Agents page.
- **Health first.** The project's rule for unhealthy metrics is applied before compiling. A
  held-back metric returns its state and the reason, and no query runs. A metric with a warning is
  queried, and the warning goes with the number.

## Caching

The same question within a build should not cost a second warehouse query.

- **Key**: the environment; the normalised request (metrics and dimensions sorted, filter, grain,
  range, order, limit); the MetricFlow version; the hash of the semantic manifest; and, for each
  model the metric reads, the run that last built it in that environment.
- **A new build changes the key**, so a cached number is never older than the build the answer
  says it is true up to.
- **Data that changes without a build**: a metric that reads a view, or a model over sources that
  load continuously, also changes between builds. Its entries expire after one hour; others after
  24 hours. `fresh: true` skips the cache.
- **Where**: the query row in Postgres keeps the result, at most 1,000 aggregated rows, until the
  entry expires. A sweep then clears it. The question, SQL, row count, bytes and duration stay
  for the audit.

This is the one change to the roadmap's promise: aggregated answers, not tables, kept for at most
a day. A project setting turns result caching off.

## What it shares with `run_query` and Draft as metric

- **`run_query`** uses the same worker, read-only connection, limits and audit, but skips the
  compile step and is never cached. It stays off until a project allows it.
- **Draft as metric** compiles against the semantic manifest of its own test build, not the
  environment's latest. It runs in that build's schema, then compares the number with the answer
  it came from. So the worker takes "which run's manifest" as an input from the start.

## Pull requests, in order

1. **A read-only connection per environment**, plus `semantic_manifest.json` uploads. This is a
   schema change (expand only) and a Settings change, so a screenshot goes in the PR.
2. **The query worker**: a `metric_queries` tenant table with row-level security, the claim and
   result endpoints, the runner's serve mode, the launcher, and the CDK service with its own
   security group.
3. **`query_metric`** in the API and over MCP, with the limits, the cache, the audit row, and the
   count on the Agents page.
4. **`run_query`**, off by default, with the project setting to allow it.

## Decisions

1. **Aggregated results are cached in Postgres for up to a day**, with a project setting to turn it
   off. The roadmap's line on what starfield keeps says so.
2. **The worker stops itself after 15 idle minutes by default.** `QUERY_WORKER_IDLE_MINUTES=0`
   keeps one always on.
3. **`query_metric` requires a read-only connection** for the environment, with no fallback to the
   build login.
