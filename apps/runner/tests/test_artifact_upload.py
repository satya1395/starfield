"""The stored run_results.json must be the build's, not `dbt docs generate`'s.

Artifacts go up after every step, and `dbt docs generate` rewrites target/run_results.json with
its own results (no models, no tests). On a job with `generateDocs` the docs step therefore used
to overwrite the copy the user downloads, so the artifact disagreed with the run's own results.
"""
from __future__ import annotations

from pathlib import Path

from starfield_runner.config import Config
from starfield_runner.executor import RunContext


class _Api:
    """Records what was uploaded, last writer winning, the way the API's upsert does."""

    def __init__(self) -> None:
        self.uploads: list[tuple[str, bytes]] = []

    def artifact(self, run_id: str, name: str, body: bytes, content_type: str) -> dict:
        self.uploads.append((name, body))
        return {"ok": True}

    def logs(self, run_id: str, step: int, payload: list[dict]) -> dict:
        return {"ok": True}

    def heartbeat(self, run_id: str) -> dict:
        return {"cancelRequested": False}

    def stored(self, name: str) -> bytes | None:
        for uploaded, body in reversed(self.uploads):
            if uploaded == name:
                return body
        return None


def _context(tmp_path: Path) -> tuple[RunContext, _Api]:
    api = _Api()
    cfg = Config(api_base="http://api", token="t", runner_id="r", workdir=tmp_path, poll_seconds=1)
    spec = {
        "runId": "run-1",
        "number": 1,
        "repo": {"fullName": "acme/dbt", "branch": "main", "sha": None, "subdirectory": "/", "token": None},
        "environment": {"slug": "prod", "schema": "analytics", "threads": 4, "connectionType": "DuckDB", "profile": {}},
    }
    ctx = RunContext(api, cfg, spec)  # type: ignore[arg-type]
    target = ctx.project_dir / "target"
    target.mkdir(parents=True, exist_ok=True)
    return ctx, api


def test_docs_step_does_not_overwrite_the_builds_run_results(tmp_path: Path):
    ctx, api = _context(tmp_path)
    target = ctx.project_dir / "target"

    # The build step: real results, and the manifest it compiled.
    (target / "run_results.json").write_bytes(b'{"results": ["the build"]}')
    (target / "manifest.json").write_bytes(b'{"nodes": {}}')
    ctx.upload_artifacts(4, {"run_results.json", "manifest.json"})

    # `dbt docs generate` rewrites run_results.json and adds the catalog.
    (target / "run_results.json").write_bytes(b'{"results": []}')
    (target / "catalog.json").write_bytes(b'{"nodes": {}}')
    ctx.upload_artifacts(5, {"run_results.json", "catalog.json"}, with_run_results=False)

    assert api.stored("run_results.json") == b'{"results": ["the build"]}'
    # Everything the docs step does produce still goes up.
    assert api.stored("catalog.json") == b'{"nodes": {}}'
    assert [name for name, _ in api.uploads].count("run_results.json") == 1


def test_a_normal_step_still_uploads_run_results(tmp_path: Path):
    ctx, api = _context(tmp_path)
    (ctx.project_dir / "target" / "run_results.json").write_bytes(b'{"results": [1]}')
    ctx.upload_artifacts(3, {"run_results.json"})
    assert api.stored("run_results.json") == b'{"results": [1]}'
