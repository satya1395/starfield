"""Executes one claimed run: workspace → steps → results → artifacts → finish."""
from __future__ import annotations

import json
import os
import re
import shlex
import shutil
import signal
import subprocess
import threading
import time
from pathlib import Path

import yaml

from .api import ApiClient, ApiError
from .config import Config
from .dbt_lines import dbt_binary, describe as describe_dbt, dbt_environ
from .dbt_log import LogLine, parse_line, render_text
from .results import describe, load_run_results, load_sources, merge_steps, summarize

# semantic_manifest.json is what the API compiles metrics from (docs/design/query-metric.md);
# dbt writes it only for projects with a semantic layer, and a missing file is skipped.
ARTIFACT_NAMES = ["manifest.json", "run_results.json", "sources.json", "catalog.json", "semantic_manifest.json"]


class Cancelled(Exception):
    pass


class StepError(RuntimeError):
    """A step failure whose message is already a one-line reason a user can act on.

    The runner has already emitted it as the step's last ERROR line, so `execute` neither
    rewrites it nor logs it twice; the API's banner picks that line up.
    """


# git's own wording for the three things that actually go wrong on a clone. The remote ref
# variants differ between git versions, hence two patterns.
_BRANCH_MISSING = re.compile(
    r"Remote branch (\S+) not found in upstream|couldn't find remote ref (\S+)", re.I
)
_AUTH_FAILED = (
    "authentication failed",
    "could not read username",
    "could not read password",
    "invalid username or password",
    "terminal prompts disabled",
    "permission denied",
    "http basic: access denied",
    "the requested url returned error: 401",
    "the requested url returned error: 403",
)
_NO_REPO = (
    "repository not found",
    "could not read from remote repository",
    "does not appear to be a git repository",
    "the requested url returned error: 404",
)


def git_failure_reason(output: str, code: int, branch: str | None = None) -> str:
    """One user-facing line for a failed git command, read out of git's own stderr.

    `output` must already be redacted: it is quoted verbatim in the fallback.
    """
    lines = [l.strip() for l in output.splitlines() if l.strip()]
    joined = " ".join(lines)
    lowered = joined.lower()
    missing = _BRANCH_MISSING.search(joined)
    if missing:
        ref = missing.group(1) or missing.group(2) or branch or ""
        return f"branch `{ref}` not found"
    if any(s in lowered for s in _AUTH_FAILED):
        return "authentication failed"
    if any(s in lowered for s in _NO_REPO):
        return "repository not found or the App has no access"
    # Nothing recognised: git's last fatal line is still far better than an exit code.
    fatal = [l for l in lines if l.lower().startswith(("fatal:", "error:", "remote:"))]
    last = (fatal or lines or [""])[-1]
    last = re.sub(r"^(fatal|error|remote):\s*", "", last, flags=re.I).strip()
    return last or f"exited with code {code}"


def redact_secrets(text: str, token: str | None) -> str:
    """Never let a token — the spec's, or one baked into a remote URL — reach a log line."""
    if token:
        text = text.replace(token, "***")
    # A URL can carry credentials we did not put there: one git echoes back, or a warehouse
    # connection string in a dbt error (postgres://user:password@host/db).
    return re.sub(r"\b([a-z][a-z0-9+.-]*://)[^/\s@]+@", r"\1***@", text, flags=re.I)


# Profile fields that hold credentials (dbt's names across the supported adapters).
PROFILE_SECRET_KEYS = (
    "password", "token", "private_key", "private_key_passphrase", "motherduck_token",
    "client_secret", "access_token", "refresh_token", "keyfile_json",
)


def run_secrets(spec: dict) -> list[str]:
    """Every value of this run that must never reach a log line: secret variables, the profile's
    credentials and the clone token. Longest first, so a secret containing another is masked
    whole. Very short values are left alone: masking "1" would mangle every line."""
    values = [spec.get("envVars", {}).get(k) for k in spec.get("secretEnvKeys", [])]
    profile = spec.get("environment", {}).get("profile", {})
    for key in PROFILE_SECRET_KEYS:
        v = profile.get(key)
        values.append(json.dumps(v) if isinstance(v, dict) else v)
    values.append((spec.get("repo") or {}).get("token"))
    found = {v for v in values if isinstance(v, str) and len(v) >= 4}
    # A multi-line secret (a private key) also appears one line at a time.
    found |= {line.strip() for v in list(found) for line in v.splitlines() if len(line.strip()) >= 8}
    return sorted(found, key=len, reverse=True)


def mask(text: str, secrets: list[str]) -> str:
    for s in secrets:
        text = text.replace(s, "***")
    return redact_secrets(text, None)


def sample_profile(profile: dict, workdir: Path) -> dict:
    """The sample's DuckDB file lives inside this run's workdir, so it goes when the run ends.
    Whatever path the spec carried is ignored: the runner, not the API, picks it."""
    return {**profile, "type": "duckdb", "path": str(workdir / "sample.duckdb")}


# How often a running job reports in, picks up a cancel and checks its timeout.
HEARTBEAT_SECONDS = 5.0


class RunContext:
    def __init__(self, api: ApiClient, cfg: Config, spec: dict) -> None:
        self.api = api
        self.cfg = cfg
        self.spec = spec
        self.run_id: str = spec["runId"]
        self.workdir = cfg.workdir / f"run-{spec['number']}"
        self.project_dir = self.workdir / "project"
        self.all_lines: list[LogLine] = []
        # Nodes reported per dbt step, merged at the end for the run's own totals.
        self.step_nodes: list[list[dict]] = []
        self.cancel = threading.Event()
        # The job's timeout: past it the run is stopped like a cancel, but ends as failed.
        limit = spec.get("timeoutSeconds")
        self.deadline = time.monotonic() + limit if limit else None
        self.timed_out = threading.Event()
        self.secrets = run_secrets(spec)
        self._stop = threading.Event()
        self._hb = threading.Thread(target=self._heartbeat_loop, daemon=True)

    # --- lifecycle -----------------------------------------------------------
    def start(self) -> None:
        self._hb.start()

    def stop(self) -> None:
        self._stop.set()

    def _heartbeat_loop(self) -> None:
        while not self._stop.wait(HEARTBEAT_SECONDS):
            if self.deadline is not None and time.monotonic() > self.deadline and not self.timed_out.is_set():
                self.timed_out.set()
                self.cancel.set()
            try:
                if self.api.heartbeat(self.run_id).get("cancelRequested"):
                    self.cancel.set()
            except ApiError as e:  # keep running; the API's reaper handles lost runners
                print(f"[runner] heartbeat failed: {e}")

    # --- logging -------------------------------------------------------------
    def emit(self, step: int, lines: list[LogLine]) -> None:
        if not lines:
            return
        # One place for every line: dbt's, git's and the runner's own notes. dbt prints what a
        # macro logs, and an error can echo a connection URL, so nothing is stored unmasked.
        for line in lines:
            line.msg = mask(line.msg, self.secrets)
        self.all_lines.extend(lines)
        self.api.logs(self.run_id, step, [l.as_payload() for l in lines])

    def note(self, step: int, msg: str, level: str = "INFO") -> None:
        self.emit(step, [LogLine(ts=time.strftime("%H:%M:%S"), level=level, msg=msg, hl=level == "ERROR")])

    # --- workspace -----------------------------------------------------------
    def prepare_workspace(self, step: int) -> None:
        repo = self.spec["repo"]
        if self.workdir.exists():
            shutil.rmtree(self.workdir)
        self.workdir.mkdir(parents=True)
        local = self.cfg.local_repos.get(repo["fullName"])
        if self.spec.get("sample"):
            self.note(step, "Copying the built-in sample project (no GitHub access needed)")
            shutil.copytree(self.cfg.sample_dir, self.project_dir, ignore=shutil.ignore_patterns("target", "dbt_packages", "logs", "*.duckdb", ".venv"))
        elif local:
            self.note(step, f"Using local checkout of {repo['fullName']} at {local}")
            shutil.copytree(local, self.project_dir, ignore=shutil.ignore_patterns("target", "dbt_packages", "logs", "*.duckdb", ".venv"))
        else:
            url = f"https://github.com/{repo['fullName']}.git"
            # The spec's per-run installation token (docs/GITHUB-APP.md) wins over a GITHUB_TOKEN
            # left in the environment; it is read-only, scoped to this repository, and redacted
            # from every line this step emits.
            token = repo.get("token") or os.environ.get("GITHUB_TOKEN")
            if token:
                url = url.replace("https://", f"https://x-access-token:{token}@")
            self.note(step, f"Cloning github.com/{repo['fullName']} (branch {repo['branch']})")
            self._run_plain(step, ["git", "clone", "--depth", "1", "--branch", repo["branch"], url, str(self.project_dir)], cwd=self.workdir, token=token, label="Clone", branch=repo["branch"])
            if repo.get("sha"):
                self._run_plain(step, ["git", "fetch", "--depth", "1", "origin", repo["sha"]], cwd=self.project_dir, token=token, label="Checkout")
                self._run_plain(step, ["git", "checkout", repo["sha"]], cwd=self.project_dir, token=token, label="Checkout")
        sub = repo.get("subdirectory", "/").strip("/")
        if sub:
            self.project_dir = self.project_dir / sub
        sha = self._git_sha()
        self.note(step, f"Checked out {sha or 'working copy'} — ready in {self.project_dir.name}")
        self.note(step, f"Using {describe_dbt(self.spec)}")
        self._write_profile()
        self._fetch_defer_state(step)

    def _fetch_defer_state(self, step: int) -> None:
        """Slim CI: drop the latest production manifest into prod-artifacts/ for --defer --state."""
        path = self.spec.get("deferManifest")
        if not path:
            return
        state_dir = self.project_dir / "prod-artifacts"
        state_dir.mkdir(exist_ok=True)
        (state_dir / "manifest.json").write_bytes(self.api.download(path))
        self.note(step, "Fetched the production manifest for deferred builds (prod-artifacts/manifest.json)")

    def _without_state_flags(self, step: int, command: str) -> str:
        """No production manifest yet: run the full build instead of failing on --state."""
        if "--state" not in command or (self.project_dir / "prod-artifacts" / "manifest.json").is_file():
            return command
        args = shlex.split(command)
        out: list[str] = []
        skip = 0
        for i, a in enumerate(args):
            if skip:
                skip -= 1
                continue
            if a in ("--state", "--select", "-s", "--exclude") and i + 1 < len(args) and ("state:" in args[i + 1] or a == "--state"):
                skip = 1
                continue
            if a in ("--defer", "--favor-state"):
                continue
            out.append(a)
        rewritten = shlex.join(out)
        self.note(step, f"No production manifest yet · running without deferral: {rewritten}", "WARN")
        return rewritten

    def _git_sha(self) -> str | None:
        try:
            out = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=self.project_dir, capture_output=True, text=True, timeout=10)
            return out.stdout.strip() or None
        except Exception:
            return None

    def _write_profile(self) -> None:
        project_yml = self.project_dir / "dbt_project.yml"
        profile_name = "default"
        if project_yml.is_file():
            profile_name = str(yaml.safe_load(project_yml.read_text()).get("profile", profile_name))
        env = self.spec["environment"]
        profiles_dir = self.workdir / ".dbt"
        profiles_dir.mkdir(exist_ok=True)
        profile = sample_profile(env["profile"], self.workdir) if self.spec.get("sample") else dict(env["profile"])
        if profile.get("type") == "duckdb" and profile.get("path"):
            Path(str(profile["path"])).parent.mkdir(parents=True, exist_ok=True)
        (profiles_dir / "profiles.yml").write_text(yaml.safe_dump({profile_name: {"target": env["slug"], "outputs": {env["slug"]: profile}}}))

    # --- steps ---------------------------------------------------------------
    def _env(self) -> dict[str, str]:
        env = {**dbt_environ(), **self.spec.get("envVars", {})}
        env["DBT_PROFILES_DIR"] = str(self.workdir / ".dbt")
        env["DBT_SEND_ANONYMOUS_USAGE_STATS"] = "false"
        env["DBT_USE_COLORS"] = "false"
        return env

    # --- child processes -----------------------------------------------------
    def _stop_child(self, proc: subprocess.Popen) -> None:
        """Asks the child to stop (dbt cancels its warehouse queries on SIGINT), then kills it."""
        if proc.poll() is not None:
            return
        proc.send_signal(signal.SIGINT)
        try:
            proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()

    def _watch(self, proc: subprocess.Popen) -> threading.Thread:
        """Stops the child on cancel or timeout whether or not it is printing anything: a
        warehouse query can block for hours without a line of output."""

        def watch() -> None:
            while proc.poll() is None:
                if self.cancel.wait(0.5):
                    self._stop_child(proc)
                    return

        t = threading.Thread(target=watch, daemon=True)
        t.start()
        return t

    def _run_plain(
        self,
        step: int,
        args: list[str],
        cwd: Path,
        token: str | None = None,
        label: str = "Command",
        branch: str | None = None,
    ) -> None:
        """Runs git and streams its output. A failure ends in one ERROR line saying why:
        git writes the reason to stderr at INFO level, which the banner would never find."""
        proc = subprocess.Popen(args, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        self._watch(proc)
        try:
            out, _ = proc.communicate()
        finally:
            self._stop_child(proc)
        if self.cancel.is_set():
            raise Cancelled()
        output = redact_secrets(out or "", token)
        for line in output.splitlines():
            self.note(step, line)
        if proc.returncode != 0:
            msg = f"{label} failed: {git_failure_reason(output, proc.returncode, branch)}"
            self.note(step, msg, "ERROR")
            raise StepError(msg)

    def run_dbt(self, step: int, command: str) -> int:
        args = shlex.split(command)
        if not args or args[0] != "dbt":
            raise RuntimeError("Commands must start with dbt")
        dbt = dbt_binary(self.spec)
        args = [dbt, *args[1:], "--log-format", "json", "--target", self.spec["environment"]["slug"]]
        # `dbt deps`/`clean`/`debug` reject --threads; only node-executing commands take it.
        threaded = {"build", "run", "test", "seed", "snapshot", "compile", "source", "docs", "run-operation"}
        if "--threads" not in args and len(args) > 1 and args[1] in threaded:
            args += ["--threads", str(self.spec["environment"]["threads"])]
        proc = subprocess.Popen(args, cwd=self.project_dir, env=self._env(), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
        self._watch(proc)
        batch: list[LogLine] = []
        last_flush = time.monotonic()
        assert proc.stdout is not None
        try:
            for raw in proc.stdout:
                line = parse_line(raw)
                if line:
                    batch.append(line)
                if len(batch) >= 50 or time.monotonic() - last_flush > 0.3:
                    self.emit(step, batch)
                    batch = []
                    last_flush = time.monotonic()
            self.emit(step, batch)
            code = proc.wait()
        finally:
            # Whatever went wrong here (a log request out of retries included), dbt must not
            # outlive the step: it would keep writing to the warehouse after the run ended.
            self._stop_child(proc)
        if self.cancel.is_set():
            raise Cancelled()
        return code

    # --- outputs -------------------------------------------------------------
    def target_files(self) -> dict[str, tuple[int, int] | None]:
        """What `target/` holds before a command, to tell its own outputs from older ones."""
        target = self.project_dir / "target"
        out: dict[str, tuple[int, int] | None] = {}
        for name in ARTIFACT_NAMES:
            st = (target / name).stat() if (target / name).is_file() else None
            out[name] = (st.st_mtime_ns, st.st_size) if st else None
        return out

    def written_since(self, before: dict[str, tuple[int, int] | None]) -> set[str]:
        """The files the last command wrote. `dbt debug` or `deps` leave the previous command's
        run_results.json in place, and reporting it again would count those tests twice."""
        return {name for name, sig in self.target_files().items() if sig is not None and sig != before.get(name)}

    def upload_artifacts(self, step: int, written: set[str], with_run_results: bool = True) -> None:
        """Uploads this step's target/ files. `dbt docs generate` rewrites run_results.json with
        its own (empty) results, so a docs job used to store the docs step's copy instead of the
        build's — the artifact the user downloads has to be the one that matches the run's
        results. The catalog and manifest the docs step produces still go up."""
        target = self.project_dir / "target"
        for name in ARTIFACT_NAMES:
            if name not in written or (name == "run_results.json" and not with_run_results):
                continue
            path = target / name
            if path.is_file():
                try:
                    self.api.artifact(self.run_id, name, path.read_bytes(), "application/json")
                except ApiError as e:
                    self.note(step, f"Could not upload {name}: {e}", "WARN")

    def report_results(self, step: int, written: set[str]) -> dict:
        target = self.project_dir / "target"
        nodes = (load_run_results(target) if "run_results.json" in written else []) + (
            load_sources(target) if "sources.json" in written else []
        )
        self.api.results(self.run_id, step, nodes)
        self.step_nodes.append(nodes)
        return summarize(nodes)


def execute(api: ApiClient, cfg: Config, spec: dict) -> None:
    ctx = RunContext(api, cfg, spec)
    ctx.start()
    steps = spec["steps"]
    status = "succeeded"
    summary = ""
    failure_detail = ""
    started = time.monotonic()
    failed_at: int | None = None
    try:
        for s in steps:
            index, name, command = s["index"], s["name"], s.get("command")
            if failed_at is not None:
                api.step(ctx.run_id, index, state="skip", sub="Skipped · previous step failed")
                continue
            if ctx.cancel.is_set():
                raise Cancelled()
            api.step(ctx.run_id, index, state="run", sub="Running…")
            t0 = time.monotonic()
            try:
                if command is None:
                    ctx.prepare_workspace(index)
                    api.step(ctx.run_id, index, state="pass", sub=f"{spec['repo']['fullName']} @ {spec['repo']['branch']}", seconds=time.monotonic() - t0)
                    continue
                before = ctx.target_files()
                code = ctx.run_dbt(index, ctx._without_state_flags(index, command))
                written = ctx.written_since(before)
                # `docs generate` rewrites run_results.json with every node again; only its catalog matters.
                docs_step = command.startswith("dbt docs")
                step_summary = ctx.report_results(index, written) if not docs_step else summarize([])
                ctx.upload_artifacts(index, written, with_run_results=not docs_step)
                if code != 0:
                    failed_at = index
                    sub = describe(step_summary) if step_summary["models"] or step_summary["tests"] or step_summary["sources"] else f"exited with code {code}"
                    failure_detail = step_summary["first_error"] if step_summary["model_errors"] else ""
                    errors = step_summary["test_fail"] + step_summary["model_errors"] + step_summary["source_error"]
                    api.step(ctx.run_id, index, state="fail", sub=sub, errors=max(1, errors), warnings=step_summary["warnings"], seconds=time.monotonic() - t0)
                    ctx.note(index, f'Step "{name}" exited with code {code}', "ERROR")
                else:
                    sub = describe(step_summary)
                    api.step(ctx.run_id, index, state="pass", sub=sub, warnings=step_summary["warnings"], seconds=time.monotonic() - t0)
            except Cancelled:
                if ctx.timed_out.is_set():
                    api.step(ctx.run_id, index, state="fail", sub="Timed out", errors=1, seconds=time.monotonic() - t0)
                else:
                    api.step(ctx.run_id, index, state="cancel", sub="Cancelled", seconds=time.monotonic() - t0)
                raise
            except Exception as e:  # clone/profile errors
                failed_at = index
                reason = str(e) or f"{name} failed"
                # A StepError already logged itself as the step's last ERROR line.
                if not isinstance(e, StepError):
                    ctx.note(index, reason, "ERROR")
                # The sub line carries the same reason, and so does the run's result line, so
                # the banner has something to fall back on even if the log batch never landed.
                failure_detail = reason
                api.step(ctx.run_id, index, state="fail", sub=reason[:120], errors=1, seconds=time.monotonic() - t0)
        # Run totals count nodes, not executions (per-step lines above keep their own counts).
        totals = summarize(merge_steps(ctx.step_nodes))
        if failed_at is not None:
            status = "failed"
            summary = f"failed at step {failed_at} of {len(steps)}"
            if failure_detail:
                summary = failure_detail[:180]
            elif totals["test_fail"]:
                summary = f"{totals['models']} models · {totals['test_fail']} tests failed"
        else:
            # Counted from the merged nodes: a warning test run by two commands is one warning.
            warnings = totals["warnings"]
            status = "warning" if warnings else "succeeded"
            parts = [f"{totals['models']} models", f"{totals['tests']} tests"]
            if totals["sources"]:
                parts.append(f"{totals['sources']} sources")
            if warnings:
                parts.append(f"{warnings} warning{'s' if warnings != 1 else ''}")
            summary = " · ".join(parts)
    except Cancelled:
        if ctx.timed_out.is_set():
            status = "failed"
            limit = spec["timeoutSeconds"]
            summary = f"timed out after {round(limit / 60)} min" if limit >= 60 else f"timed out after {limit} s"
        else:
            status = "cancelled"
            summary = "cancelled by user"
    except Exception as e:  # noqa: BLE001
        # Anything that escaped a step (the API out of retries while reporting one, say) means
        # the remaining commands never ran: the run must not finish as succeeded.
        status = "failed"
        summary = f"runner error: {mask(str(e), ctx.secrets) or type(e).__name__}"[:180]
        print(f"[runner] run #{spec['number']} stopped by an error: {summary}")
    finally:
        ctx.stop()
        try:
            api.artifact(ctx.run_id, "logs.txt", render_text(ctx.all_lines).encode(), "text/plain")
        except ApiError:
            # The log file is a convenience copy: the lines already reached the API one by one,
            # and failing to store the copy must not stop the run from being finished.
            pass
        api.finish(ctx.run_id, status, summary)
        if not cfg.keep_workdir and ctx.workdir.exists():
            shutil.rmtree(ctx.workdir, ignore_errors=True)
        print(f"[runner] run #{spec['number']} {status} in {time.monotonic() - started:.1f}s · {summary}")
