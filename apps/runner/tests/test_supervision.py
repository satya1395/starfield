"""What a run does around dbt: stopping it, masking its output, and counting what it reported.

A fake `dbt` executable stands in for the real one. It reads its behaviour for each command from
the FAKE_DBT variable: lines to print, files to write into target/, then sleep or exit.
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

import pytest

from starfield_runner import executor
from starfield_runner.api import ApiError
from starfield_runner.config import Config

FAKE_DBT = """\
import json, os, sys, time
from pathlib import Path
plan = json.loads(os.environ["FAKE_DBT"]).get(sys.argv[1], {})
pid = Path(os.environ["FAKE_PID_DIR"], sys.argv[1])
pid.with_suffix(".tmp").write_text(str(os.getpid()))
pid.with_suffix(".tmp").rename(pid)
for msg in plan.get("print", []):
    print(json.dumps({"info": {"level": "info", "msg": msg, "ts": "2026-12-14T06:00:00Z"}}), flush=True)
for name, body in plan.get("write", {}).items():
    Path("target").mkdir(exist_ok=True)
    Path("target", name).write_text(json.dumps(body))
if plan.get("print_forever"):
    while True:
        print(json.dumps({"info": {"level": "info", "msg": "still going", "ts": "2026-12-14T06:00:00Z"}}), flush=True)
        time.sleep(0.05)
time.sleep(plan.get("sleep", 0))
sys.exit(plan.get("exit", 0))
"""


class Api:
    def __init__(self) -> None:
        self.steps: list[dict] = []
        self.logged: list[str] = []
        self.reported: list[tuple[int, list[dict]]] = []
        self.finished: tuple[str, str] | None = None
        self.cancel = False

    def logs(self, run_id: str, step: int, payload: list[dict]) -> dict:
        self.logged += [p["msg"] for p in payload]
        return {"ok": True}

    def heartbeat(self, run_id: str) -> dict:
        return {"cancelRequested": self.cancel}

    def step(self, run_id: str, index: int, **kw) -> dict:  # noqa: ANN003
        self.steps.append({"index": index, **kw})
        return {"ok": True}

    def results(self, run_id: str, step: int, nodes: list[dict]) -> dict:
        self.reported.append((step, nodes))
        return {"ok": True}

    def artifact(self, *a, **kw) -> dict:  # noqa: ANN002, ANN003
        return {"ok": True}

    def finish(self, run_id: str, status: str, summary: str) -> dict:
        self.finished = (status, summary)
        return {"ok": True}


def _result(uid: str, status: str) -> dict:
    return {"unique_id": uid, "status": status, "execution_time": 0.1, "adapter_response": {}, "failures": 0 if status == "pass" else 1, "message": ""}


def _run(monkeypatch, tmp_path: Path, commands: list[str], plan: dict, api: Api | None = None, **spec) -> tuple[Api, Path]:  # noqa: ANN003
    monkeypatch.setattr(executor, "HEARTBEAT_SECONDS", 0.05)
    fake = tmp_path / "fake-dbt"
    fake.write_text(f"#!{sys.executable}\n{FAKE_DBT}")
    fake.chmod(0o755)
    monkeypatch.setattr(executor, "dbt_binary", lambda spec=None: str(fake))
    pids = tmp_path / "pids"
    pids.mkdir()
    work = tmp_path / "work"
    (work / "run-7" / "project").mkdir(parents=True)
    # The workspace step is skipped here, so the checkout is prepared by hand.
    monkeypatch.setattr(executor.RunContext, "prepare_workspace", lambda self, step: None)
    api = api or Api()
    cfg = Config(api_base="http://api", token="t", runner_id="r", workdir=work, poll_seconds=1, keep_workdir=True)
    full = {
        "runId": "run-7",
        "number": 7,
        "repo": {"fullName": "acme/dbt", "branch": "main", "sha": None, "subdirectory": "/", "token": None},
        "environment": {"slug": "prod", "schema": "analytics", "threads": 4, "connectionType": "Postgres", "profile": {}},
        "steps": [{"index": i, "name": c, "command": c} for i, c in enumerate(commands, 1)],
        "envVars": {"FAKE_DBT": json.dumps(plan), "FAKE_PID_DIR": str(pids)},
        "timeoutSeconds": None,
        **spec,
    }
    executor.execute(api, cfg, full)  # type: ignore[arg-type]
    return api, pids


def _alive(pids: Path, command: str) -> bool:
    pid = int((pids / command).read_text())
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    # A zombie still answers kill(0); it has exited all the same.
    try:
        return os.waitpid(pid, os.WNOHANG) == (0, 0)
    except ChildProcessError:
        return False


def test_a_cancel_stops_dbt_while_it_prints_nothing(monkeypatch, tmp_path: Path) -> None:
    class CancelOnceRunning(Api):
        def heartbeat(self, run_id: str) -> dict:
            return {"cancelRequested": (tmp_path / "pids" / "build").exists()}

    started = time.monotonic()
    api, pids = _run(monkeypatch, tmp_path, ["dbt build"], {"build": {"sleep": 60}}, api=CancelOnceRunning())
    assert api.finished == ("cancelled", "cancelled by user")
    assert time.monotonic() - started < 15
    assert not _alive(pids, "build")


def test_a_timeout_stops_dbt_while_it_prints_nothing(monkeypatch, tmp_path: Path) -> None:
    started = time.monotonic()
    api, pids = _run(monkeypatch, tmp_path, ["dbt build"], {"build": {"sleep": 60}}, timeoutSeconds=1)
    assert api.finished == ("failed", "timed out after 1 s")
    assert time.monotonic() - started < 15
    assert not _alive(pids, "build")


def test_a_cancel_stops_git_too(monkeypatch, tmp_path: Path) -> None:
    ctx = executor.RunContext(Api(), Config(api_base="http://api", token="t", runner_id="r", workdir=tmp_path, poll_seconds=1), {
        "runId": "run-7", "number": 7, "envVars": {}, "environment": {"profile": {}}, "repo": {}, "timeoutSeconds": None,
    })
    ctx.cancel.set()
    started = time.monotonic()
    with pytest.raises(executor.Cancelled):
        ctx._run_plain(1, ["sleep", "60"], cwd=tmp_path, label="Clone")
    assert time.monotonic() - started < 15


def test_dbt_is_stopped_when_its_logs_cannot_be_sent(monkeypatch, tmp_path: Path) -> None:
    api = Api()

    def logs(run_id: str, step: int, payload: list[dict]) -> dict:
        raise ApiError("POST /logs → 503 after retries")

    api.logs = logs  # type: ignore[method-assign]
    api, pids = _run(monkeypatch, tmp_path, ["dbt build"], {"build": {"print_forever": True}}, api=api)
    assert api.finished is not None and api.finished[0] == "failed"
    assert not _alive(pids, "build")


def test_secret_values_never_reach_the_logs(monkeypatch, tmp_path: Path) -> None:
    plan = {"build": {"print": [
        "macro says hello",
        "connecting to postgres://loader:db-pa55word@db.internal:5432/raw",
        "profile password hunter2-long",
    ]}}
    api, _ = _run(
        monkeypatch, tmp_path, ["dbt build"], plan,
        environment={"slug": "prod", "schema": "analytics", "threads": 4, "connectionType": "Postgres", "profile": {"password": "hunter2-long"}},
    )
    text = "\n".join(api.logged)
    assert "macro says hello" in text
    assert "db-pa55word" not in text and "hunter2-long" not in text


def test_secret_variables_are_masked(monkeypatch, tmp_path: Path) -> None:
    # A placeholder that reads as one, so the repository's secret scanner has nothing to flag.
    spec_env = {"MASKED_VAR": "placeholder-for-a-masked-value"}
    plan = {"build": {"print": ["macro says the value is placeholder-for-a-masked-value"]}}

    original = executor.RunContext.__init__

    def init(self, api, cfg, spec):  # noqa: ANN001, ANN202
        spec = {**spec, "envVars": {**spec["envVars"], **spec_env}}
        original(self, api, cfg, spec)

    monkeypatch.setattr(executor.RunContext, "__init__", init)
    api, _ = _run(monkeypatch, tmp_path, ["dbt build"], plan, secretEnvKeys=["MASKED_VAR"])
    text = "\n".join(api.logged)
    assert "macro says the value is ***" in text and "placeholder-for-a-masked-value" not in text


def test_an_api_failure_between_steps_does_not_end_as_succeeded(monkeypatch, tmp_path: Path) -> None:
    api = Api()
    original = api.step

    def step(run_id: str, index: int, **kw) -> dict:  # noqa: ANN003
        if index == 2 and kw.get("state") == "run":
            raise ApiError("PATCH /steps/2 → 503 after retries")
        return original(run_id, index, **kw)

    api.step = step  # type: ignore[method-assign]
    api, _ = _run(monkeypatch, tmp_path, ["dbt seed", "dbt build"], {}, api=api)
    assert api.finished is not None
    assert api.finished[0] == "failed" and "503" in api.finished[1]


def test_stale_sources_make_the_run_a_warning(monkeypatch, tmp_path: Path) -> None:
    sources = {"results": [
        {"unique_id": "source.acme.stripe.payments", "status": "warn", "age": 9000, "execution_time": 0.1},
        {"unique_id": "source.acme.shop.orders", "status": "pass", "age": 60, "execution_time": 0.1},
    ]}
    api, _ = _run(monkeypatch, tmp_path, ["dbt source freshness"], {"source": {"write": {"sources.json": sources}}})
    assert api.finished == ("warning", "0 models · 0 tests · 2 sources · 1 warning")
    assert api.steps[-1]["warnings"] == 1 and api.steps[-1]["sub"] == "2 sources: 1 stale"


def test_a_command_that_writes_no_results_does_not_report_the_previous_ones(monkeypatch, tmp_path: Path) -> None:
    results = {"results": [_result("test.acme.not_null_orders_id.abc", "pass")]}
    api, _ = _run(monkeypatch, tmp_path, ["dbt build", "dbt debug"], {"build": {"write": {"run_results.json": results}}})
    assert [step for step, nodes in api.reported if nodes] == [1]
    assert api.finished == ("succeeded", "0 models · 1 tests")


def test_a_warning_test_run_twice_is_one_warning(monkeypatch, tmp_path: Path) -> None:
    results = {"results": [_result("test.acme.unique_orders_id.abc", "warn")]}
    plan = {"build": {"write": {"run_results.json": results}}, "test": {"write": {"run_results.json": results}}}
    api, _ = _run(monkeypatch, tmp_path, ["dbt build", "dbt test"], plan)
    assert api.finished == ("warning", "0 models · 1 tests · 1 warning")


def test_dbt_never_sees_the_claim_token(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("RUNNER_TOKEN", "placeholder-claim-token")
    fake = FAKE_DBT.replace("for msg in plan", 'plan["print"] = ["claim token: " + os.environ.get("RUNNER_TOKEN", "not set")]\nfor msg in plan', 1)
    monkeypatch.setattr(sys.modules[__name__], "FAKE_DBT", fake)
    api, _ = _run(monkeypatch, tmp_path, ["dbt build"], {})
    assert "claim token: not set" in api.logged
