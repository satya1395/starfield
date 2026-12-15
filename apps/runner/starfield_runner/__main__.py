"""`python -m starfield_runner` polls for work; `--once` claims a single run and exits (container mode)."""
from __future__ import annotations

import argparse
import sys
import time

from .api import ApiClient, ApiError
from .config import Config
from .connection_test import run_connection_test
from .dbt_lines import adapters, installed_lines
from .executor import execute


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="starfield-runner")
    parser.add_argument("--once", action="store_true", help="claim at most one run, then exit")
    args = parser.parse_args(argv)
    cfg = Config.from_env()
    api = ApiClient(cfg.api_base, cfg.token)
    caps = adapters()
    lines = sorted(installed_lines().get("lines", {}))
    print(f"[runner] {cfg.runner_id} polling {cfg.api_base} · adapters {caps} · dbt lines {lines or 'local'} · repos {list(cfg.local_repos)}")
    while True:
        try:
            spec = api.claim(cfg.runner_id, caps)
        except ApiError as e:
            print(f"[runner] claim failed: {e}")
            spec = None
            if args.once:
                return 1
        if spec:
            work = api.for_work(spec)
            if spec.get("kind") == "connection_test":
                run_connection_test(work, cfg, spec)
            else:
                execute(work, cfg, spec)
            if args.once:
                return 0
        elif args.once:
            print("[runner] nothing queued")
            return 0
        time.sleep(cfg.poll_seconds)


if __name__ == "__main__":
    sys.exit(main())
