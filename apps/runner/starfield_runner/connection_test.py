"""Proves a warehouse connection with `dbt debug` against a throwaway project."""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

from .api import ApiClient
from .config import Config
from .dbt_lines import dbt_binary, dbt_environ

TIMEOUT_SECONDS = 90


def run_connection_test(api: ApiClient, cfg: Config, spec: dict) -> bool:
    """Writes profiles.yml + a minimal dbt_project.yml, runs `dbt debug`, reports the outcome."""
    test_id = spec["testId"]
    workdir = Path(tempfile.mkdtemp(prefix="starfield-test-", dir=str(cfg.workdir.parent) if cfg.workdir.parent.exists() else None))
    try:
        profile = dict(spec["profile"])
        (workdir / "dbt_project.yml").write_text(yaml.safe_dump({"name": "starfield_connection_test", "version": "1.0.0", "profile": "starfield_test"}))
        (workdir / ".dbt").mkdir()
        (workdir / ".dbt" / "profiles.yml").write_text(yaml.safe_dump({"starfield_test": {"target": "test", "outputs": {"test": profile}}}))
        env = {**dbt_environ(), "DBT_PROFILES_DIR": str(workdir / ".dbt"), "DBT_SEND_ANONYMOUS_USAGE_STATS": "false", "DBT_USE_COLORS": "false"}
        # A connection test proves the warehouse, not a project, so it runs on the default line.
        dbt = dbt_binary(spec)
        try:
            proc = subprocess.run([dbt, "debug", "--project-dir", str(workdir), "--profiles-dir", str(workdir / ".dbt")], cwd=workdir, env=env, capture_output=True, text=True, timeout=TIMEOUT_SECONDS)
            output = proc.stdout + proc.stderr
            ok = proc.returncode == 0 and "All checks passed" in output
            message = summarize(output, ok)
        except subprocess.TimeoutExpired:
            ok, message = False, f"Timed out after {TIMEOUT_SECONDS}s while connecting"
        except FileNotFoundError:
            ok, message = False, "dbt is not installed on this runner"
        message = redact(message, profile)
        api.finish_connection_test(test_id, ok, message)
        print(f"[runner] connection test {test_id}: {'ok' if ok else 'failed'} · {message[:120]}")
        return ok
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def summarize(output: str, ok: bool) -> str:
    lines = [_clean(l) for l in output.splitlines() if l.strip()]
    lines = [l for l in lines if l]
    if ok:
        adapter = next((l for l in lines if l.startswith("adapter type")), "")
        version = next((l for l in lines if l.startswith("adapter version")), "")
        return " · ".join(x for x in ["Connected", adapter, version] if x)
    text = "\n".join(lines)
    diagnosis = next((say for pattern, say in DIAGNOSES if re.search(pattern, text, re.I)), "")
    cause = _cause(lines)
    if diagnosis and cause and cause.lower() not in diagnosis.lower():
        return f"{diagnosis} {cause}"[:400]
    return (diagnosis or cause or "dbt debug failed")[:400]


# The person reading this is fixing a credential or a network path, not debugging dbt. One
# sentence naming what to change, then the warehouse's own words for the specifics.
DIAGNOSES: list[tuple[str, str]] = [
    (r"check your MotherDuck token|Jwt signature|not authenticated", "MotherDuck rejected the token: replace the MotherDuck token on this connection."),
    (r"password authentication failed", "The warehouse rejected the password: check the user and password."),
    (r"Incorrect username or password|Invalid credentials|Authentication failed", "The warehouse rejected the credentials: check the user and password."),
    (r"private key|JWT token is invalid", "The warehouse rejected the key pair: check the private key and its passphrase."),
    (r"could not translate host name|Name or service not known|nodename nor servname|getaddrinfo", "The host name does not resolve: check the host."),
    (r"Connection refused|timed out|timeout expired|Network is unreachable", "Nothing answered at the host and port: check the host, port and network allow-list."),
    (r"database \"[^\"]+\" does not exist|Unknown database|Database .* does not exist", "The database does not exist on this server: check the database name."),
    (r"permission denied|Insufficient privileges|not authorized", "The credentials work but lack access: grant the user access to this database."),
    (r"Could not find profile|Could not find adapter|Runtime Error: Credentials", "The profile could not be built from this connection's details."),
]

# Wrapper text dbt and the adapters add around the real cause.
_NOISE = re.compile(
    r"^(>?\s*Runtime Error\s*:?\s*|Invalid Input Error:\s*|Invalid Error:\s*|Request failed:\s*|Database Error\s*:?\s*|"
    r"Initialization function \"[^\"]*\" from file \"[^\"]*\" threw an exception:\s*|dbt was unable to connect to the specified database\.?\s*)+",
    re.I,
)
_TIMESTAMP = re.compile(r"^\d\d:\d\d:\d\d\s+")
_REQUEST_ID = re.compile(r",?\s*request id: '[^']*'", re.I)


def _clean(line: str) -> str:
    line = _TIMESTAMP.sub("", line.strip())
    line = _REQUEST_ID.sub("", line)
    return line.strip()


def _cause(lines: list[str]) -> str:
    """The most specific line: the innermost quoted message when there is one, else the last error line."""
    detail = [
        l
        for l in lines
        if ("ERROR" in l or "Error" in l or l.startswith("Could not") or "failed" in l.lower())
        and not re.fullmatch(r"\d+ checks? failed:?", l, re.I)
        and not re.fullmatch(r"Connection test: \[ERROR.*\]", l, re.I)
    ]
    if not detail:
        return ""
    line = detail[-1]
    # Nested adapter errors quote the real message: keep the deepest one.
    quoted = re.findall(r'"([^"]{12,})"', line)
    if quoted:
        line = quoted[-1]
    line = _NOISE.sub("", line).strip(' ":')
    return line[:300]


def redact(message: str, profile: dict) -> str:
    for key in ("password", "token", "private_key", "private_key_passphrase", "motherduck_token"):
        v = profile.get(key)
        if isinstance(v, str) and len(v) > 3:
            message = message.replace(v, "***")
    path = profile.get("path")
    if isinstance(path, str) and "motherduck_token=" in path:
        message = message.replace(path.split("motherduck_token=")[1], "***")
    return message
