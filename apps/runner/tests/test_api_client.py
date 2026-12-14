import urllib.error
import urllib.request

import pytest

from starfield_runner import api as api_mod
from starfield_runner.api import PROTOCOL, RETRY_DELAYS, ApiClient, ApiError


def test_retry_window_covers_an_api_rollout():
    # ~60 s of backoff: an ALB target switch or task restart must not fail a run.
    assert 55 <= sum(RETRY_DELAYS) <= 90


def test_every_request_states_its_protocol(monkeypatch):
    seen = {}

    class Res:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def read(self):
            return b"{}"

    def fake_urlopen(req, timeout):
        seen["protocol"] = req.get_header("X-runner-protocol")
        seen["auth"] = req.get_header("Authorization")
        return Res()

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    ApiClient("http://api", "tok").heartbeat("run_1")
    assert seen == {"protocol": str(PROTOCOL), "auth": "Bearer tok"}


def test_4xx_is_not_retried(monkeypatch):
    calls = {"n": 0}

    def fake_urlopen(req, timeout):
        calls["n"] += 1
        raise urllib.error.HTTPError(req.full_url, 426, "Upgrade Required", {}, None)

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(api_mod.time, "sleep", lambda s: None)
    with pytest.raises(ApiError, match="426"):
        ApiClient("http://api", "tok").claim("r", ["duckdb"])
    assert calls["n"] == 1


def test_transient_errors_retry_then_give_up(monkeypatch):
    calls = {"n": 0}
    slept = []

    def fake_urlopen(req, timeout):
        calls["n"] += 1
        raise ConnectionError("refused")

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(api_mod.time, "sleep", slept.append)
    with pytest.raises(ApiError, match="failed after"):
        ApiClient("http://api", "tok").heartbeat("run_1")
    assert calls["n"] == len(RETRY_DELAYS) + 1
    assert tuple(slept) == RETRY_DELAYS
