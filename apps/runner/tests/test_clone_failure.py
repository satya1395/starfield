"""A failed clone says why, in one ERROR line, without leaking the token."""
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from starfield_runner.config import Config
from starfield_runner.executor import RunContext, StepError, git_failure_reason, redact_secrets

TOKEN = "ghs_clone_failure_token_cccccccccc"


class _Api:
    def __init__(self) -> None:
        self.lines: list[dict] = []

    def logs(self, run_id: str, step: int, payload: list[dict]) -> dict:
        self.lines.extend(payload)
        return {"ok": True}

    def heartbeat(self, run_id: str) -> dict:
        return {"cancelRequested": False}


def _context(tmp_path: Path, branch: str = "main") -> tuple[RunContext, _Api]:
    api = _Api()
    cfg = Config(api_base="http://api", token="t", runner_id="r", workdir=tmp_path, poll_seconds=1)
    spec = {
        "runId": "run-1",
        "number": 1,
        "repo": {"fullName": "acme/private-dbt", "branch": branch, "sha": None, "subdirectory": "/", "token": TOKEN},
        "environment": {"slug": "prod", "schema": "analytics", "threads": 4, "connectionType": "Postgres", "profile": {}},
    }
    ctx = RunContext(api, cfg, spec)  # type: ignore[arg-type]
    ctx._write_profile = lambda: None  # type: ignore[method-assign]
    ctx._fetch_defer_state = lambda step: None  # type: ignore[method-assign]
    return ctx, api


def _failing_git(monkeypatch, stderr: str, code: int = 128) -> None:
    def run(args, cwd=None, capture_output=False, text=False):  # noqa: ANN001, ANN202
        return subprocess.CompletedProcess(args, code, stdout="", stderr=stderr)

    monkeypatch.setattr(subprocess, "run", run)


def _errors(api: _Api) -> list[str]:
    return [l["msg"] for l in api.lines if l["level"] == "ERROR"]


@pytest.mark.parametrize(
    ("stderr", "expected"),
    [
        (
            "remote: Repository not found.\nfatal: repository 'https://github.com/acme/private-dbt.git/' not found\n",
            "Clone failed: repository not found or the App has no access",
        ),
        (
            "fatal: Remote branch nope not found in upstream origin\n",
            "Clone failed: branch `nope` not found",
        ),
        (
            "remote: Invalid username or password.\nfatal: Authentication failed for 'https://github.com/acme/private-dbt.git/'\n",
            "Clone failed: authentication failed",
        ),
        (
            "fatal: unable to access 'https://github.com/acme/private-dbt.git/': Could not resolve host: github.com\n",
            "Clone failed: unable to access 'https://github.com/acme/private-dbt.git/': Could not resolve host: github.com",
        ),
    ],
)
def test_the_reason_is_the_last_error_line(monkeypatch, tmp_path: Path, stderr: str, expected: str) -> None:
    _failing_git(monkeypatch, stderr)
    ctx, api = _context(tmp_path, branch="nope")
    with pytest.raises(StepError) as raised:
        ctx.prepare_workspace(1)
    assert str(raised.value) == expected
    assert _errors(api)[-1] == expected


def test_a_failing_clone_never_logs_the_token(monkeypatch, tmp_path: Path) -> None:
    _failing_git(
        monkeypatch,
        f"fatal: unable to access 'https://x-access-token:{TOKEN}@github.com/acme/private-dbt.git/': "
        "The requested URL returned error: 403\n",
    )
    ctx, api = _context(tmp_path)
    with pytest.raises(StepError):
        ctx.prepare_workspace(1)
    assert api.lines, "the clone step emitted nothing"
    assert not any(TOKEN in l["msg"] for l in api.lines)
    assert _errors(api)[-1] == "Clone failed: authentication failed"


def test_redact_masks_credentials_we_did_not_plant() -> None:
    assert redact_secrets("https://x-access-token:ghs_other@github.com/a/b.git", None) == "https://***@github.com/a/b.git"
    assert redact_secrets("nothing to hide", None) == "nothing to hide"


def test_an_empty_stderr_still_names_the_exit_code() -> None:
    assert git_failure_reason("", 128) == "exited with code 128"
