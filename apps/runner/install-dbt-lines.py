"""Image build step: one virtualenv per dbt line from packages/contracts/dbt-versions.json.

Run by the Dockerfile as `python install-dbt-lines.py <dbt-versions.json> /opt/dbt`. Each line
gets `/opt/dbt/<line>` with dbt-core and every adapter pinned to that line's numbers, and
`/opt/dbt/default` symlinks the default line so a spec without a line still runs. Pinning exact
versions keeps the image reproducible; changing a number in the JSON is the whole upgrade.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path


def main(spec_path: str, target: str) -> None:
    spec = json.loads(Path(spec_path).read_text())
    root = Path(target)
    root.mkdir(parents=True, exist_ok=True)
    for line, info in spec["lines"].items():
        venv = root / line
        print(f"[dbt-lines] {line}: dbt-core {info['dbt']}", flush=True)
        subprocess.run([sys.executable, "-m", "venv", venv], check=True)
        pins = [f"dbt-core=={info['dbt']}"] + [
            f"dbt-{adapter}=={version}" for adapter, version in info["adapters"].items()
        ]
        subprocess.run([str(venv / "bin" / "pip"), "install", "--no-cache-dir", "--quiet", *pins], check=True)
        # The runner's own venv is what `python -m starfield_runner` runs in; the line venvs only
        # need their own `dbt`. Drop pip's caches and bytecode so each line costs what dbt costs.
        subprocess.run([str(venv / "bin" / "pip"), "cache", "purge"], check=False, capture_output=True)
        subprocess.run(["find", str(venv), "-name", "__pycache__", "-type", "d", "-prune", "-exec", "rm", "-rf", "{}", "+"], check=False)
    default = root / "default"
    if default.is_symlink() or default.exists():
        default.unlink()
    os.symlink(spec["default"], default)
    # The runner reads this copy at start to advertise its adapters and lines to the API.
    (root / "versions.json").write_text(json.dumps(spec, indent=2) + "\n")
    print(f"[dbt-lines] default -> {spec['default']}", flush=True)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
