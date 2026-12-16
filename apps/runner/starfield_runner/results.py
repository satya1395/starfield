"""Reads dbt's run_results.json / sources.json into the API's result node shape."""
from __future__ import annotations

import json
from pathlib import Path

TYPES = {"model": "model", "test": "test", "seed": "seed", "snapshot": "snapshot", "source": "source", "operation": "operation"}


def _node_type(unique_id: str) -> str:
    return TYPES.get(unique_id.split(".", 1)[0], "operation")


def load_run_results(target: Path) -> list[dict]:
    path = target / "run_results.json"
    if not path.is_file():
        return []
    data = json.loads(path.read_text())
    nodes: list[dict] = []
    for r in data.get("results", []):
        uid = r.get("unique_id", "")
        adapter = r.get("adapter_response") or {}
        rows = adapter.get("rows_affected")
        nodes.append(
            {
                "uniqueId": uid,
                "type": _node_type(uid),
                "name": uid.split(".")[-1] if _node_type(uid) != "test" else uid.split(".")[2] if uid.count(".") >= 2 else uid,
                "status": str(r.get("status", "")).replace(" ", "_"),
                "executionMs": int(float(r.get("execution_time", 0)) * 1000),
                "rows": int(rows) if isinstance(rows, (int, float)) else None,
                "failures": int(r["failures"]) if r.get("failures") is not None else None,
                "message": (r.get("message") or "")[:2000],
            }
        )
    return nodes


_PERIODS = {"minute": "m", "hour": "h", "day": "d"}


def _threshold(rule: object) -> str | None:
    """dbt's `{count: 2, period: hour}` as the API stores it ("2h"); None when the rule is unset."""
    if not isinstance(rule, dict):
        return None
    count, unit = rule.get("count"), _PERIODS.get(str(rule.get("period")))
    if not isinstance(count, int) or isinstance(count, bool) or count <= 0 or unit is None:
        return None
    return f"{count}{unit}"


def load_sources(target: Path) -> list[dict]:
    path = target / "sources.json"
    if not path.is_file():
        return []
    data = json.loads(path.read_text())
    nodes: list[dict] = []
    for r in data.get("results", []):
        uid = r.get("unique_id", "")
        parts = uid.split(".")
        name = ".".join(parts[-2:]) if len(parts) >= 2 else uid
        age = r.get("age")
        max_loaded_at = r.get("max_loaded_at") or None
        criteria = r.get("criteria") or {}
        status = str(r.get("status", ""))
        # A source dbt could not read has no age, only an error; dbt calls that "runtime error".
        unread = status == "runtime error"
        nodes.append(
            {
                "uniqueId": uid,
                "type": "source",
                "name": name,
                "status": "error" if unread else status,
                "executionMs": int(float(r.get("execution_time", 0)) * 1000),
                "rows": None,
                "failures": None,
                # dbt's freshness age has its own field; `rows` means rows.
                "freshnessMinutes": int(age / 60) if isinstance(age, (int, float)) else None,
                "maxLoadedAt": max_loaded_at,
                # The source's own freshness rules, so starfield judges it as dbt did.
                "warnAfter": _threshold(criteria.get("warn_after")),
                "errorAfter": _threshold(criteria.get("error_after")),
                "message": str(r.get("error") or "dbt could not read this source")
                if unread
                else f"Loaded at {max_loaded_at}"
                if max_loaded_at
                else "",
            }
        )
    return nodes


def summarize(nodes: list[dict]) -> dict:
    models = [n for n in nodes if n["type"] in ("model", "seed", "snapshot")]
    tests = [n for n in nodes if n["type"] == "test"]
    sources = [n for n in nodes if n["type"] == "source"]
    errored = [n for n in models if n["status"] not in ("success", "pass", "skipped")]
    first = errored[0] if errored else None
    return {
        "models": len(models),
        "models_ok": sum(1 for n in models if n["status"] in ("success", "pass")),
        "models_skipped": sum(1 for n in models if n["status"] == "skipped"),
        "model_errors": len(errored),
        "skipped": sum(1 for n in nodes if n["status"] == "skipped"),
        "tests": len(tests),
        "tests_pass": sum(1 for n in tests if n["status"] == "pass"),
        "tests_skipped": sum(1 for n in tests if n["status"] == "skipped"),
        "test_fail": sum(1 for n in tests if n["status"] in ("fail", "error", "runtime_error")),
        "test_warn": sum(1 for n in tests if n["status"] == "warn"),
        # `dbt source freshness`: a stale source is a warning, an overdue one an error.
        "sources": len(sources),
        "source_warn": sum(1 for n in sources if n["status"] == "warn"),
        "source_error": sum(1 for n in sources if n["status"] in ("error", "runtime_error")),
        "warnings": sum(1 for n in tests + sources if n["status"] == "warn"),
        # First failing model and the first meaningful line of its message, for summaries.
        "first_error": (
            f"{first['name']}: {next((l.strip() for l in str(first.get('message') or '').splitlines() if l.strip() and not l.strip().startswith('Runtime Error')), 'error')}"
            if first
            else ""
        ),
    }


def merge_steps(steps: list[list[dict]]) -> list[dict]:
    """One node per unique_id across a run, keeping its last outcome — `dbt seed` followed by
    `dbt build` executes every seed twice, and a run total counts nodes, not executions."""
    latest: dict[str, dict] = {}
    for nodes in steps:
        for n in nodes:
            latest[n["uniqueId"]] = n
    return list(latest.values())


def describe(s: dict) -> str:
    """One line for a step: models first, then tests. e.g. "6 of 8 models built · 1 failed · 1 skipped · 15 tests: 13 skipped"."""
    parts: list[str] = []
    if s["models"]:
        if s["model_errors"] or s["models_skipped"]:
            parts.append(f"{s['models_ok']} of {s['models']} models built")
            if s["model_errors"]:
                parts.append(f"{s['model_errors']} failed")
            if s["models_skipped"]:
                parts.append(f"{s['models_skipped']} skipped")
        else:
            parts.append(f"{s['models']} model{'s' if s['models'] != 1 else ''} built")
    if s["tests"]:
        detail = []
        if s["test_fail"]:
            detail.append(f"{s['test_fail']} failed")
        if s["test_warn"]:
            detail.append(f"{s['test_warn']} warn")
        if s["tests_skipped"]:
            detail.append(f"{s['tests_skipped']} skipped")
        parts.append(f"{s['tests']} tests" + (f": {', '.join(detail)}" if detail else " passed"))
    if s["sources"]:
        late = []
        if s["source_warn"]:
            late.append(f"{s['source_warn']} stale")
        if s["source_error"]:
            late.append(f"{s['source_error']} error")
        parts.append(f"{s['sources']} sources" + (f": {', '.join(late)}" if late else " fresh"))
    return " · ".join(parts) or "Done"
