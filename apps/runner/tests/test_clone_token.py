"""Cloning a private repository: the spec's per-run token is used and never reaches a log line."""
from __future__ import annotations

import subprocess
from pathlib import Path

from starfield_runner.config import Config
from starfield_runner.executor import RunContext

SPEC_TOKEN = "ghs_spec_token_aaaaaaaaaaaaaaaaaaaa"
ENV_TOKEN = "ghs_env_token_bbbbbbbbbbbbbbbbbbbbb"


class _Api:
    """Collects what the runner would have sent instead of talking to the API."""

    def __init__(self) -> None:
        self.lines: list[str] = []

    def logs(self, run_id: str, step: int, payload: list[dict]) -> dict:
        self.lines.extend(p["msg"] for p in payload)
        return {"ok": True}

    def heartbeat(self, run_id: str) -> dict:
        return {"cancelRequested": False}


def _context(tmp_path: Path, token: str | None) -> tuple[RunContext, _Api]:
    api = _Api()
    cfg = Config(api_base="http://api", token="t", runner_id="r", workdir=tmp_path, poll_seconds=1)
    spec = {
        "runId": "run-1",
        "number": 1,
        "repo": {"fullName": "acme/private-dbt", "branch": "main", "sha": None, "subdirectory": "/", "token": token},
        "environment": {"slug": "prod", "schema": "analytics", "threads": 4, "connectionType": "Postgres", "profile": {}},
    }
    ctx = RunContext(api, cfg, spec)  # type: ignore[arg-type]
    # Only the clone matters here; the profile and the defer state are exercised elsewhere.
    ctx._write_profile = lambda: None  # type: ignore[method-assign]
    ctx._fetch_defer_state = lambda step: None  # type: ignore[method-assign]
    ctx._git_sha = lambda: "abc1234"  # type: ignore[method-assign]
    return ctx, api


def _fake_git(monkeypatch, seen: list[list[str]]):
    def run(args, cwd=None, capture_output=False, text=False):  # noqa: ANN001, ANN202
        seen.append(list(args))
        Path(args[-1]).mkdir(parents=True, exist_ok=True)
        # git itself echoes the remote it was given, which is how a token leaks into a log.
        return subprocess.CompletedProcess(args, 0, stdout=f"Cloning into {args[-2]}\n", stderr="")

    monkeypatch.setattr(subprocess, "run", run)


def test_spec_token_wins_over_the_environment(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("GITHUB_TOKEN", ENV_TOKEN)
    seen: list[list[str]] = []
    _fake_git(monkeypatch, seen)
    ctx, _ = _context(tmp_path, SPEC_TOKEN)
    ctx.prepare_workspace(1)
    url = next(a for a in seen[0] if a.startswith("https://"))
    assert url == f"https://x-access-token:{SPEC_TOKEN}@github.com/acme/private-dbt.git"
    assert ENV_TOKEN not in url


def test_environment_token_is_the_fallback(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("GITHUB_TOKEN", ENV_TOKEN)
    seen: list[list[str]] = []
    _fake_git(monkeypatch, seen)
    ctx, _ = _context(tmp_path, None)
    ctx.prepare_workspace(1)
    url = next(a for a in seen[0] if a.startswith("https://"))
    assert url == f"https://x-access-token:{ENV_TOKEN}@github.com/acme/private-dbt.git"


def test_the_token_never_appears_in_an_emitted_line(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.delenv("GITHUB_TOKEN", raising=False)
    _fake_git(monkeypatch, [])
    ctx, api = _context(tmp_path, SPEC_TOKEN)
    ctx.prepare_workspace(1)
    assert api.lines, "the clone step emitted nothing"
    assert not any(SPEC_TOKEN in line for line in api.lines)
    assert any("***" in line for line in api.lines)
