"""Compiles metric requests to SQL with MetricFlow, for the API (docs/design/query-metric.md).

The API starts this as a child process and keeps it. It reads one JSON request a line on stdin and
answers with one JSON line on stdout, in order. It never connects to a warehouse, and it is given
no environment, so it holds no secret. `src/lib/metricCompiler.ts` is the other side.

    → {"key": "…", "dialect": "snowflake", "request": {…}, "manifest": "…"}   manifest: when asked
    ← {"need": "manifest"}                    it does not hold the manifest of this key
    ← {"ok": {"sql": "…", "reads": {…}, "dates": {…}, "dimensions": […], "splits": […]}}
    ← {"refused": "…"}                        a sentence for whoever asked
    ← {"failed": "…"}                         our fault, or MetricFlow's: for the log
"""

from __future__ import annotations

import datetime
import json
import math
import os
import re
import resource
import signal
import sys
from collections import OrderedDict

from metricflow.engine.metricflow_engine import MetricFlowEngine, MetricFlowQueryRequest
from metricflow.protocols.sql_client import SqlEngine
from metricflow.sql.render.big_query import BigQuerySqlPlanRenderer
from metricflow.sql.render.databricks import DatabricksSqlPlanRenderer
from metricflow.sql.render.duckdb_renderer import DuckDbSqlPlanRenderer
from metricflow.sql.render.postgres import PostgresSQLSqlPlanRenderer
from metricflow.sql.render.redshift import RedshiftSqlPlanRenderer
from metricflow.sql.render.snowflake import SnowflakeSqlPlanRenderer
from metricflow_semantics.errors.error_classes import InformativeUserError
from metricflow_semantics.model.dbt_manifest_parser import parse_manifest_from_dbt_generated_manifest
from metricflow_semantics.model.semantic_manifest_lookup import SemanticManifestLookup
from sqlglot import exp, tokenize

ENGINES = {
    "snowflake": (SqlEngine.SNOWFLAKE, SnowflakeSqlPlanRenderer),
    "bigquery": (SqlEngine.BIGQUERY, BigQuerySqlPlanRenderer),
    "databricks": (SqlEngine.DATABRICKS, DatabricksSqlPlanRenderer),
    "redshift": (SqlEngine.REDSHIFT, RedshiftSqlPlanRenderer),
    "postgres": (SqlEngine.POSTGRES, PostgresSQLSqlPlanRenderer),
    "duckdb": (SqlEngine.DUCKDB, DuckDbSqlPlanRenderer),
}
GRAINS = {"hour", "day", "week", "month", "quarter", "year"}
COMPARE = {"=", "!=", "<", "<=", ">", ">="}

# Seconds one request may take; parsing a manifest it does not hold yet takes longer than compiling.
COMPILE_SECONDS = 5
LOAD_SECONDS = 15
# Parsed manifests are kept, the least recently used dropped first, up to this much JSON in all.
KEEP_BYTES = 10 * 1024 * 1024
MEMORY_BYTES = 768 * 1024 * 1024


class Refused(Exception):
    """The request cannot be compiled, in a sentence the asker can act on."""


class NoWarehouse:
    """The client MetricFlow asks for. It knows the dialect and refuses every query."""

    def __init__(self, dialect: str) -> None:
        self.sql_engine_type, renderer = ENGINES[dialect]
        self.sql_plan_renderer = renderer()

    def query(self, *_args: object, **_kwargs: object) -> None:
        raise RuntimeError("the metric compiler does not query a warehouse")

    execute = dry_run = query

    def close(self) -> None:
        """There is no connection to close."""

    def render_bind_parameter_key(self, key: str) -> str:
        return f":{key}"


class Project:
    """One manifest, parsed, with what is asked of it."""

    def __init__(self, text: str) -> None:
        self.size = len(text)
        self.lookup = SemanticManifestLookup(parse_manifest_from_dbt_generated_manifest(text))
        raw = json.loads(text)
        self.metrics = {m["name"] for m in raw.get("metrics") or []}
        spines = (raw.get("project_configuration") or {}).get("time_spines") or []
        self.grains = GRAINS | {g["name"] for s in spines for g in s.get("custom_granularities") or []}
        # Every table MetricFlow can read: one per semantic model, and the time spines.
        nodes = [x["node_relation"] for x in [*(raw.get("semantic_models") or []), *spines] if x.get("node_relation")]
        self.relations = sorted({n["relation_name"] for n in nodes if n.get("relation_name")})
        self.table_of = {s["name"]: s["node_relation"]["relation_name"] for s in raw.get("semantic_models") or []}
        self.engines: dict[str, MetricFlowEngine] = {}

    def engine(self, dialect: str) -> MetricFlowEngine:
        if dialect not in self.engines:
            self.engines[dialect] = MetricFlowEngine(self.lookup, NoWarehouse(dialect))
        return self.engines[dialect]

    def read_by(self, sql: str, dialect: str) -> list[str]:
        """The tables the SQL reads. Taken from the SQL, because MetricFlow's plan leaves out the
        time spine of a cumulative metric, and without its strings: a filter's value can be the
        name of a table."""
        for token in reversed(tokenize(sql, read=dialect)):
            if token.token_type.name.endswith("STRING"):
                sql = f"{sql[: token.start]}''{sql[token.end + 1 :]}"
        read = [n for n in self.relations if re.search(rf"(?<![\w\"`.]){re.escape(n)}(?![\w\"`.])", sql)]
        # Every metric reads a table. None found means we misread the SQL, and its health would be a guess.
        if not read:
            raise RuntimeError("no table of the manifest found in the SQL")
        return read


class Names:
    """What the metrics can be grouped and filtered by, under MetricFlow's names."""

    def __init__(self, engine: MetricFlowEngine, metrics: list[str], grains: set[str]) -> None:
        self.metrics, self.grains = metrics, grains
        self.kinds: dict[str, str] = {}
        self.models: dict[str, str] = {}
        for item in engine.list_group_bys(metrics):
            dunder = getattr(item, "granularity_free_dunder_name", None)
            if dunder is None:
                self.kinds[item.name] = "entity"
            else:
                self.kinds[dunder] = "time" if item.type.value == "time" else "dimension"
                if item.semantic_model_reference:
                    self.models[dunder] = item.semantic_model_reference.semantic_model_name

    def resolve(self, asked: str) -> tuple[str, str | None]:
        """The full name and the grain. `status` is enough when only one dimension ends in it."""
        base, _, last = asked.rpartition("__")
        for name, grain in ((asked, None), (base, last)):
            if not name:
                continue
            full = [name] if name in self.kinds else [k for k in self.kinds if k.endswith(f"__{name}")]
            if len(full) == 1 and (grain is None or self.kinds[full[0]] == "time"):
                if grain is not None and grain not in self.grains:
                    raise Refused(f'"{grain}" is not a time grain. Use one of: {", ".join(sorted(self.grains))}.')
                return full[0], grain
        raise Refused(
            f'{" and ".join(self.metrics)} cannot be grouped or filtered by "{asked}". '
            f"Use one of: {', '.join(sorted(self.kinds))}. "
            "A time dimension takes a grain, as in metric_time__month."
        )

    def group(self, asked: str, by: str | None = None) -> str:
        """The name to group by. `by` is the grain of a time dimension that was asked for without one."""
        name, grain = self.resolve(asked)
        grain = grain or (by if self.kinds[name] == "time" else None)
        return f"{name}__{grain}" if grain else name

    def splits(self, table_of: dict[str, str]) -> list[dict]:
        """The columns to choose from, and the table each is in. Not the entities: those are keys."""
        return [
            {"name": name, "time": self.kinds[name] == "time", "table": table_of.get(model)}
            for name, model in sorted(self.models.items())
            if name != "metric_time"
        ]

    def reference(self, asked: str) -> str:
        """The name as MetricFlow's filter templates write it."""
        name, grain = self.resolve(asked)
        if self.kinds[name] == "time":
            return f"{{{{ TimeDimension('{name}', '{grain}') }}}}" if grain else f"{{{{ TimeDimension('{name}') }}}}"
        return f"{{{{ {'Entity' if self.kinds[name] == 'entity' else 'Dimension'}('{name}') }}}}"


def literal(value: object, dialect: str) -> str:
    """A value as SQL. The text of a filter is only ever written here, never taken from a request:
    MetricFlow puts a filter in the SQL as it is, and the agent is told to run that SQL."""
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, (int, float)) and math.isfinite(value):
        return repr(value)
    if not isinstance(value, str):
        raise Refused("A filter value is text, a number, true or false, or a list of them.")
    # A backslash escapes in some warehouses and not in others, and MetricFlow renders {{ }}, {% %}
    # and {# #} in a filter as a template.
    if re.search(r"\\|\{[{%#]|[\x00-\x1f\x7f]", value):
        raise Refused("A filter value cannot contain a backslash, a line break, {{, {% or {#.")
    return exp.Literal.string(value).sql(dialect=dialect)


def condition(names: Names, f: dict, dialect: str) -> str:
    left, op, value = names.reference(f["dimension"]), f["operator"], f.get("value")
    if op in ("is null", "is not null"):
        return f"{left} {op.upper()}"
    if op in ("in", "not in"):
        if not isinstance(value, list) or not value:
            raise Refused(f'The operator "{op}" takes a list of values.')
        return f"{left} {op.upper()} ({', '.join(literal(v, dialect) for v in value)})"
    if op not in COMPARE:
        raise Refused(f'"{op}" is not an operator. Use =, !=, <, <=, >, >=, in, not in, is null or is not null.')
    if value is None or isinstance(value, list):
        raise Refused(f'The operator "{op}" takes one value.')
    return f"{left} {op} {literal(value, dialect)}"


def sentence(error: Exception) -> str:
    """MetricFlow's reason without its query trace, and without a Python traceback when it has one."""
    text = str(error)
    reasons = re.findall(r"Message:\s*(.*?)(?=\s*(?:Got exception:|Query Input:|Issue Location:|Error #\d|\Z))", text, re.S)
    short = " ".join(" ".join(reasons or [text.split("Traceback")[0]]).split())
    return short[:800] or "MetricFlow could not compile this request."


def compile_request(project: Project, dialect: str, request: dict) -> dict:
    metrics = request["metrics"]
    for name in metrics:
        if name not in project.metrics:
            raise Refused(f'The environment\'s latest build does not define a metric "{name}".')
    engine = project.engine(dialect)
    names = Names(engine, metrics, project.grains)
    groups = [names.group(d, request.get("dimension_grain")) for d in request.get("dimensions") or []]
    if request.get("grain"):
        groups = [names.group(f"metric_time__{request['grain']}"), *groups]
    groups = list(dict.fromkeys(groups))
    order = []
    for asked in request.get("order") or []:
        sign, name = ("-", asked[1:]) if asked.startswith("-") else ("", asked)
        full = name if name in metrics else names.group(name)
        if full not in metrics and full not in groups:
            raise Refused(f'Cannot order by "{name}": order by a metric or a dimension the request asks for.')
        order.append(sign + full)
    start, end = (datetime.datetime.fromisoformat(request[k]) if request.get(k) else None for k in ("start", "end"))
    asked = dict(
        group_by_names=groups or None,
        where_constraints=[condition(names, f, dialect) for f in request.get("filters") or []] or None,
        time_constraint_start=start,
        time_constraint_end=end,
    )
    result = engine.explain(
        MetricFlowQueryRequest.create(
            metric_names=metrics, order_by_names=order or None, limit=request.get("limit"), **asked
        )
    )
    if result.sql_statement.bind_parameter_set.param_items:
        raise RuntimeError("the SQL needs bind parameters")
    sql = result.sql_statement.without_descriptions.sql
    # Which tables each metric reads, so one metric's health is not judged by another's tables.
    alone = {
        name: engine.explain(
            MetricFlowQueryRequest.create(metric_names=[name], **asked)
        ).sql_statement.without_descriptions.sql
        for name in (metrics if len(metrics) > 1 else [])
    } or {metrics[0]: sql}
    # MetricFlow widens a range to whole periods of the grain, so say which days it covers.
    used = result.query_spec.time_range_constraint
    return {
        "sql": sql,
        "reads": {name: project.read_by(text, dialect) for name, text in alone.items()},
        "dimensions": groups,
        "splits": names.splits(project.table_of),
        "dates": {
            "start": used.start_time.date().isoformat() if used and start else None,
            "end": used.end_time.date().isoformat() if used and end else None,
        },
    }


class Compiler:
    def __init__(self) -> None:
        self.projects: OrderedDict[str, Project] = OrderedDict()

    def project(self, key: str, text: str | None) -> Project | None:
        if key not in self.projects:
            if text is None:
                return None
            self.projects[key] = Project(text)
        self.projects.move_to_end(key)
        while len(self.projects) > 1 and sum(p.size for p in self.projects.values()) > KEEP_BYTES:
            self.projects.popitem(last=False)
        return self.projects[key]

    def answer(self, message: dict) -> dict:
        try:
            project = self.project(message["key"], message.get("manifest"))
            if project is None:
                return {"need": "manifest"}
            return {"ok": compile_request(project, message["dialect"], message["request"])}
        except Refused as e:
            return {"refused": str(e)}
        except InformativeUserError as e:
            return {"refused": sentence(e)}
        except Exception as e:  # noqa: BLE001 - one bad request must not end the process
            return {"failed": f"{type(e).__name__}: {' '.join(str(e).split())[:500]}"}


def restrict() -> None:
    """Limits for a process that parses other people's projects: memory, no new processes, no files."""
    for what, limit in (
        (resource.RLIMIT_AS, MEMORY_BYTES),
        (resource.RLIMIT_NPROC, 0),
        (resource.RLIMIT_FSIZE, 0),
        (resource.RLIMIT_CORE, 0),
    ):
        try:
            resource.setrlimit(what, (limit, limit))
        except (ValueError, OSError):
            pass  # macOS refuses some of these; the image is Linux.


def main() -> None:
    # Answers go to the real stdout; anything a library prints goes to stderr instead.
    answers = os.fdopen(os.dup(1), "w", encoding="utf-8")
    os.dup2(2, 1)
    restrict()
    compiler = Compiler()

    def send(value: dict) -> None:
        answers.write(json.dumps(value) + "\n")
        answers.flush()

    send({"ready": True})
    for line in sys.stdin:
        message = json.loads(line)
        # Nothing handles SIGALRM, so the kernel ends the process even inside a long computation.
        # The API cannot: in the image this runs as another user.
        signal.setitimer(signal.ITIMER_REAL, LOAD_SECONDS if message.get("manifest") else COMPILE_SECONDS)
        reply = compiler.answer(message)
        signal.setitimer(signal.ITIMER_REAL, 0)
        send(reply)


if __name__ == "__main__":
    main()
