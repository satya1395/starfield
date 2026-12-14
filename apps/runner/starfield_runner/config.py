from __future__ import annotations

import os
import socket
from dataclasses import dataclass, field
from pathlib import Path


def _load_dotenv() -> None:
    """Best-effort: read the repo-root .env so `python -m starfield_runner` works without exports."""
    here = Path(__file__).resolve()
    for candidate in [Path.cwd() / ".env", here.parents[2] / ".env", here.parents[3] / ".env"]:
        if candidate.is_file():
            for line in candidate.read_text().splitlines():
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, value = line.split("=", 1)
                os.environ.setdefault(key.strip(), value.strip())
            return


SAMPLE_PROJECT = "acme-analytics-dbt"


def _default_sample_dir() -> Path:
    override = os.environ.get("RUNNER_SAMPLE_DIR")
    if override:
        return Path(override).expanduser().resolve()
    baked = Path("/examples") / SAMPLE_PROJECT
    if baked.is_dir():
        return baked
    return Path(__file__).resolve().parents[3] / "examples" / SAMPLE_PROJECT


@dataclass
class Config:
    api_base: str
    token: str
    runner_id: str
    workdir: Path
    poll_seconds: float
    local_repos: dict[str, Path] = field(default_factory=dict)
    keep_workdir: bool = False
    # Code of the built-in sample project: baked into the image at /examples, the repo's
    # examples/ folder when running from a checkout.
    sample_dir: Path = field(default_factory=lambda: _default_sample_dir())

    @classmethod
    def from_env(cls) -> "Config":
        _load_dotenv()
        token = os.environ.get("RUNNER_TOKEN", "")
        if not token:
            raise SystemExit("RUNNER_TOKEN is not set (the API prints one at boot in dev; put it in .env)")
        repos: dict[str, Path] = {}
        for pair in filter(None, os.environ.get("RUNNER_LOCAL_REPOS", "").split(",")):
            name, _, path = pair.partition("=")
            if name and path:
                repos[name.strip()] = Path(path.strip()).expanduser().resolve()
        return cls(
            api_base=os.environ.get("API_BASE", "http://localhost:8787").rstrip("/"),
            token=token,
            runner_id=os.environ.get("RUNNER_ID", f"{socket.gethostname()}-{os.getpid()}"),
            workdir=Path(os.environ.get("RUNNER_WORKDIR", ".artifacts/runner")).expanduser().resolve(),
            poll_seconds=float(os.environ.get("RUNNER_POLL_SECONDS", "2")),
            local_repos=repos,
            keep_workdir=os.environ.get("RUNNER_KEEP_WORKDIR", "false") == "true",
        )
