"""Parses `dbt --log-format json` output into the API's log line shape."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import datetime

ROUTINE = re.compile(r"^\d+ of \d+ (START|OK|PASS|SUCCESS) ", re.I)
ATTENTION = re.compile(r"^\d+ of \d+ (FAIL|WARN|ERROR)|^Failure in test|^Compilation Error|^Database Error|^Runtime Error|exited with code", re.I)


@dataclass
class LogLine:
    ts: str
    level: str
    msg: str
    hl: bool = False
    routine: bool = False

    def as_payload(self) -> dict:
        out: dict = {"ts": self.ts, "level": self.level, "msg": self.msg}
        if self.hl:
            out["hl"] = True
        if self.routine:
            out["routine"] = True
        return out


def _clock(ts: str | None) -> str:
    if ts:
        try:
            return datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone().strftime("%H:%M:%S")
        except ValueError:
            pass
    return datetime.now().strftime("%H:%M:%S")


def parse_line(raw: str) -> LogLine | None:
    """One stdout line → LogLine, or None for debug noise. Plain text lines are kept as INFO."""
    raw = raw.rstrip("\n")
    if not raw.strip():
        return None
    try:
        event = json.loads(raw)
    except json.JSONDecodeError:
        return LogLine(ts=_clock(None), level="INFO", msg=raw)
    info = event.get("info") or {}
    level = str(info.get("level", "info")).lower()
    msg = str(info.get("msg", "")).rstrip()
    if not msg or level == "debug":
        return None
    lvl = "ERROR" if level == "error" else "WARN" if level in ("warn", "warning") else "INFO"
    hl = lvl == "ERROR" or bool(ATTENTION.search(msg))
    routine = lvl == "INFO" and bool(ROUTINE.match(msg))
    return LogLine(ts=_clock(info.get("ts")), level=lvl, msg=msg, hl=hl, routine=routine)


def render_text(lines: list[LogLine]) -> str:
    return "\n".join(f"{l.ts}  {l.level:<5} {l.msg}" for l in lines)
