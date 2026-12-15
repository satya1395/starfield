from __future__ import annotations

import http.client
import json
import time
import urllib.error
import urllib.request
from typing import Any

# Protocol this runner speaks; the API refuses unsupported versions at claim (426), never mid-run.
# 3: understands `spec.sample` (built-in sample code, temporary DuckDB file in the run's workdir).
PROTOCOL = 3

# Backoff between attempts on transient failures: long enough to ride out an API rollout
# (ALB target switch, task restart) without giving up on a run.
RETRY_DELAYS = (1, 2, 4, 8, 15, 30)


class ApiError(RuntimeError):
    pass


class ApiClient:
    """Thin HTTP client for /api/runner/* with retries. Never logs request bodies (they carry secrets)."""

    def __init__(self, base: str, token: str) -> None:
        self.base = base
        self.token = token

    def for_work(self, spec: dict) -> ApiClient:
        """Client for one claimed run or test: the shared token only buys the claim, and the API
        accepts nothing else about that work without the per-run token it handed back."""
        return ApiClient(self.base, spec["runToken"])

    def _headers(self, req: urllib.request.Request, content_type: str | None) -> None:
        req.add_header("Authorization", f"Bearer {self.token}")
        req.add_header("X-Runner-Protocol", str(PROTOCOL))
        if content_type:
            req.add_header("Content-Type", content_type)

    def _send(self, req: urllib.request.Request, timeout: int) -> tuple[int, bytes]:
        last: Exception | None = None
        for attempt, delay in enumerate((*RETRY_DELAYS, None)):
            try:
                with urllib.request.urlopen(req, timeout=timeout) as res:
                    return res.status, res.read()
            except urllib.error.HTTPError as e:
                if 400 <= e.code < 500:
                    raise ApiError(f"{req.get_method()} {req.selector} → {e.code}: {e.read().decode(errors='replace')[:200]}") from e
                last = e
            except (urllib.error.URLError, TimeoutError, ConnectionError, http.client.HTTPException, OSError) as e:
                # Includes RemoteDisconnected / connection refused while the API restarts.
                last = e
            if delay is None:
                break
            time.sleep(delay)
        raise ApiError(f"{req.get_method()} {req.selector} failed after {len(RETRY_DELAYS) + 1} attempts: {last}")

    def _request(self, method: str, path: str, body: bytes | None = None, content_type: str = "application/json") -> tuple[int, Any]:
        req = urllib.request.Request(f"{self.base}{path}", data=body, method=method)
        self._headers(req, content_type if body is not None else None)
        status, raw = self._send(req, timeout=30)
        return status, (json.loads(raw) if raw else None)

    def json(self, method: str, path: str, payload: dict | None = None) -> tuple[int, Any]:
        return self._request(method, path, json.dumps(payload).encode() if payload is not None else None)

    def claim(self, runner_id: str, adapters: list[str]) -> dict | None:
        status, data = self.json("POST", "/api/runner/claim", {"runnerId": runner_id, "adapters": adapters})
        return data if status == 200 else None

    def step(self, run_id: str, index: int, **update: Any) -> None:
        self.json("PATCH", f"/api/runner/runs/{run_id}/steps/{index}", update)

    def logs(self, run_id: str, step: int, lines: list[dict]) -> None:
        if lines:
            self.json("POST", f"/api/runner/runs/{run_id}/logs", {"step": step, "lines": lines})

    def results(self, run_id: str, step: int, nodes: list[dict]) -> None:
        if nodes:
            self.json("POST", f"/api/runner/runs/{run_id}/results", {"step": step, "nodes": nodes})

    def heartbeat(self, run_id: str) -> dict:
        _, data = self.json("POST", f"/api/runner/runs/{run_id}/heartbeat", {})
        return data or {}

    def artifact(self, run_id: str, name: str, content: bytes, content_type: str = "application/octet-stream") -> None:
        self._request("POST", f"/api/runner/runs/{run_id}/artifacts/{name}", content, content_type)

    def finish(self, run_id: str, status: str, summary: str) -> None:
        self.json("POST", f"/api/runner/runs/{run_id}/finish", {"status": status, "summary": summary})

    def finish_connection_test(self, test_id: str, ok: bool, message: str) -> None:
        self.json("POST", f"/api/runner/connection-tests/{test_id}/finish", {"ok": ok, "message": message})

    def download(self, path: str) -> bytes:
        """Raw GET (artifacts); retries like the JSON calls."""
        req = urllib.request.Request(f"{self.base}{path}", method="GET")
        self._headers(req, None)
        _, raw = self._send(req, timeout=60)
        return raw
