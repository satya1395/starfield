# starfield runner

Claims queued runs from the API, executes dbt, and streams logs, per-node results and artifacts
back. It only talks HTTP to `/api/runner/*`; it never touches the database, S3 or Secrets Manager
directly (the API resolves the dbt profile into the run spec, and the ECS task role has no AWS
permissions). The shared `RUNNER_TOKEN` buys exactly one call, the claim; every later call about
a run carries the per-run token the claim returned (`docs/SECURITY.md`, "Runner authentication").

Modes: `python -m starfield_runner` polls every `RUNNER_POLL_SECONDS`; `--once` claims a single
run and exits (the container entrypoint).

Environment (read from the repo-root `.env` when present; `starfield_runner/config.py`):

| var | purpose |
|---|---|
| `API_BASE` | API origin, default `http://localhost:8787` (`http://api.starfield-<stage>.local:8787` in ECS) |
| `RUNNER_TOKEN` | must match the API's `RUNNER_TOKEN`; used for the claim only |
| `RUNNER_ID` | label shown on runs (default host-pid) |
| `RUNNER_WORKDIR` | scratch dir per run (default `.artifacts/runner`; `/work` in ECS) |
| `RUNNER_POLL_SECONDS` | poll interval in polling mode (default `2`) |
| `RUNNER_LOCAL_REPOS` | `acme/analytics=/abs/path,other/repo=/path` to skip git clone in dev |
| `RUNNER_KEEP_WORKDIR` | `true` keeps the checkout after a run |
| `RUNNER_SAMPLE_DIR` | code of the built-in sample project; default `/examples/acme-analytics-dbt` in the image, else the repo's `examples/` |
| `GITHUB_TOKEN` | used for private clones when no local map matches |

Local setup: `uv venv --python 3.12 apps/runner/.venv && uv pip install --python apps/runner/.venv/bin/python -e "apps/runner[dev]"`,
then `pnpm dev:runner`. Tests: `pnpm test:runner`.
