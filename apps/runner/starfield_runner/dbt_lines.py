"""Which dbt the runner executes: one virtualenv per supported line in the image.

The image installs every line in `packages/contracts/dbt-versions.json` under
`/opt/dbt/<line>` (see the Dockerfile); a run names its line in `spec["dbt"]["line"]` and the
executor runs that line's `bin/dbt`. Outside the image (local dev, tests) there is no
`/opt/dbt`, and whatever `dbt` is on PATH or in the runner's own `.venv` is used for every line.
"""
from __future__ import annotations

import importlib.metadata
import json
import os
import shutil
from pathlib import Path

LINES_DIR = Path(os.environ.get("DBT_LINES_DIR", "/opt/dbt"))

_NOT_ADAPTERS = {"dbt-core", "dbt-adapters", "dbt-common", "dbt-extractor", "dbt-semantic-interfaces", "dbt-protos"}


def installed_lines(lines_dir: Path | None = None) -> dict:
    """The versions file the image was built from (`/opt/dbt/versions.json`), or {} outside the image."""
    path = (lines_dir or LINES_DIR) / "versions.json"
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return {}


def adapters(lines_dir: Path | None = None) -> list[str]:
    """Warehouse adapters this runner can serve: the union over every installed line, or, outside
    the image, whatever dbt adapters the runner's own environment has (local dev)."""
    spec = installed_lines(lines_dir)
    if spec:
        found = {a for info in spec.get("lines", {}).values() for a in info.get("adapters", {})}
        return sorted(found)
    found = set()
    for dist in importlib.metadata.distributions():
        name = dist.metadata["Name"] or ""
        if name.startswith("dbt-") and name not in _NOT_ADAPTERS:
            found.add(name.removeprefix("dbt-"))
    return sorted(found)


def dbt_binary(spec: dict | None = None, lines_dir: Path | None = None) -> str:
    """Path to the dbt executable for this spec's line, or the fallback dbt when no line is installed."""
    lines_dir = lines_dir or LINES_DIR
    line = str((spec or {}).get("dbt", {}).get("line") or "")
    if line:
        candidate = lines_dir / line / "bin" / "dbt"
        if candidate.exists():
            return str(candidate)
    default = lines_dir / "default" / "bin" / "dbt"
    if default.exists():
        return str(default)
    return shutil.which("dbt") or str(Path(__file__).resolve().parents[1] / ".venv" / "bin" / "dbt")


def dbt_environ() -> dict[str, str]:
    """The environment dbt starts from: the runner's, without the token that claims work. A
    project's Jinja reads the environment, and that token is not the project's: a claim answers
    with another run's warehouse credentials."""
    return {k: v for k, v in os.environ.items() if k != "RUNNER_TOKEN"}


def describe(spec: dict | None = None) -> str:
    """One line for the run log: which dbt this run uses and where it came from."""
    dbt = (spec or {}).get("dbt") or {}
    line, version = dbt.get("line"), dbt.get("version")
    binary = dbt_binary(spec, LINES_DIR)
    where = "runner image" if binary.startswith(str(LINES_DIR)) else "local install"
    if line and version:
        return f"dbt {version} (line {line}, {where})"
    return f"dbt from {where}"
