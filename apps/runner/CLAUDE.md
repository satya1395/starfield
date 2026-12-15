# apps/runner

Python dbt runner, launched as a one-shot Fargate task per run. It claims work from the API over the
runner protocol, runs dbt, and posts steps, logs, results and artifacts back.
Map: [docs/code-map/runs.md](../../docs/code-map/runs.md). Protocol table and runner auth:
[docs/SECURITY.md](../../docs/SECURITY.md).

## Commands

- Tests: `pnpm test:runner` (uses `apps/runner/.venv`).
- Try a change end to end with `pnpm dev:runner` against a local API (`pnpm dev`): it polls for
  queued runs and builds the example project in `examples/acme-analytics-dbt` (`RUNNER_LOCAL_REPOS`).
  Stop it before `pnpm test`; the protocol test claims its own run.
- Local Python is newer than the image, and dbt 1.9 breaks there. Validate dbt installs in
  `docker run --platform linux/amd64 python:3.12-slim-bookworm`.

## Protocol rules

- Changes are additive. A new `RunSpec` field gets a zod default. `PROTOCOL` in
  `starfield_runner/api.py` and `RUNNER_PROTOCOLS` in `packages/contracts/src/index.ts` move
  together. Old runners are refused only at claim (426), never mid-run.
- Only the claim uses the shared runner token. Every per-run endpoint lives under
  `/api/runner/runs/:id/*`, where `requireRunToken` checks the per-run token and opens the tenant
  transaction.
- In the API's `buildSpec`, the write that stores `runner_token_hash` stays last. Anything that can
  fail (secrets, GitHub, lookups) goes before it, so a run that cannot start never holds a valid token.
- Heartbeats are the lease. Only heartbeat, step PATCH and log POST refresh `heartbeat_at`; after
  2 minutes without one the sweep fails the run and never requeues it (dbt is not idempotent).
  Long work between those calls needs its own heartbeat.
- The client retries 5xx and network errors, but `logs` and `results` inserts have no unique key.
  A retry after a lost response duplicates rows, so don't add more non-idempotent POSTs without a key.

## Execution rules

- Never log spec contents. Pass git and subprocess output through `redact_secrets`.
- A failed step emits exactly one ERROR line and raises `StepError`; Run detail shows that step's
  last ERROR line as the banner.
- Job commands start with `dbt`. The executor adds `--log-format json`, `--target` and (only for
  node-running commands) `--threads`; they don't belong in a job's commands.
- dbt lines and adapter pins come only from `packages/contracts/dbt-versions.json`. The image copies
  it to `/opt/dbt/versions.json`, and the runner advertises its adapters from that copy.
- The sample project needs protocol 3. The runner picks the temporary DuckDB path itself and
  ignores any `spec.profile.path`.
