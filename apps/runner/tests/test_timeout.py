"""A job's timeout stops dbt like a cancel, but the run ends as failed and says why."""
from __future__ import annotations

from pathlib import Path

from starfield_runner import executor
from starfield_runner.config import Config


class _Api:
    def __init__(self) -> None:
        self.steps: list[dict] = []
        self.finished: tuple[str, str] | None = None

    def logs(self, run_id: str, step: int, payload: list[dict]) -> dict:
        return {"ok": True}

    def heartbeat(self, run_id: str) -> dict:
        return {"cancelRequested": False}

    def step(self, run_id: str, index: int, **kw) -> dict:  # noqa: ANN003
        self.steps.append({"index": index, **kw})
        return {"ok": True}

    def artifact(self, *a, **kw) -> dict:  # noqa: ANN002, ANN003
        return {"ok": True}

    def finish(self, run_id: str, status: str, summary: str) -> dict:
        self.finished = (status, summary)
        return {"ok": True}


def _spec(timeout: int | None) -> dict:
    return {
        "runId": "run-1",
        "number": 7,
        "repo": {"fullName": "acme/dbt", "branch": "main", "sha": None, "subdirectory": "/", "token": None},
        "environment": {"slug": "prod", "schema": "analytics", "threads": 4, "connectionType": "Postgres", "profile": {}},
        "steps": [{"index": 1, "name": "dbt build", "command": "dbt build"}],
        "envVars": {},
        "timeoutSeconds": timeout,
    }


def _run(monkeypatch, tmp_path: Path, timeout: int | None, cancel_requested: bool = False) -> _Api:
    monkeypatch.setattr(executor, "HEARTBEAT_SECONDS", 0.02)
    api = _Api()
    if cancel_requested:
        api.heartbeat = lambda run_id: {"cancelRequested": True}  # type: ignore[method-assign]

    def slow_dbt(self, step, command):  # noqa: ANN001, ANN202
        # Stands in for a dbt process that never finishes on its own.
        if not self.cancel.wait(5):
            raise AssertionError("the run was never stopped")
        raise executor.Cancelled()

    monkeypatch.setattr(executor.RunContext, "run_dbt", slow_dbt)
    cfg = Config(api_base="http://api", token="t", runner_id="r", workdir=tmp_path, poll_seconds=1)
    executor.execute(api, cfg, _spec(timeout))  # type: ignore[arg-type]
    return api


def test_past_its_timeout_a_run_fails_with_a_reason(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setattr(executor.time, "monotonic", _clock())
    api = _run(monkeypatch, tmp_path, timeout=60)
    assert api.finished == ("failed", "timed out after 1 min")
    assert api.steps[-1]["state"] == "fail" and api.steps[-1]["sub"] == "Timed out"


def test_a_user_cancel_is_still_a_cancel(monkeypatch, tmp_path: Path) -> None:
    api = _run(monkeypatch, tmp_path, timeout=None, cancel_requested=True)
    assert api.finished == ("cancelled", "cancelled by user")
    assert api.steps[-1]["state"] == "cancel"


def _clock():  # noqa: ANN202
    """A monotonic clock that jumps two minutes after the run has started."""
    import time as real

    start = real.monotonic()
    calls = {"n": 0}

    def now() -> float:
        calls["n"] += 1
        return start + (120 if calls["n"] > 2 else 0)

    return now
