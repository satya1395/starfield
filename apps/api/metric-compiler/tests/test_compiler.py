"""The compiler against the example project's semantic manifest. The SQL is run on DuckDB, over
tables small enough to add up by hand, so these check numbers and not only text."""

import json
import signal
import subprocess
import sys
from pathlib import Path

import duckdb
import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import compiler  # noqa: E402

MANIFEST = (Path(__file__).parent / "semantic_manifest.json").read_text()


@pytest.fixture(scope="module")
def compile_():
    c = compiler.Compiler()

    def run(dialect="duckdb", **request):
        return c.answer({"key": "k", "dialect": dialect, "manifest": MANIFEST, "request": request})

    return run


@pytest.fixture(scope="module")
def rows():
    db = duckdb.connect()
    db.execute("attach ':memory:' as analytics; create schema analytics.marts; use analytics.marts")
    db.execute("""
        create table customers as select * from (values
            (1, date '2026-01-05'), (2, date '2026-02-10'), (3, date '2026-02-20')) t(customer_id, first_order);
        create table orders as select * from (values
            (1, 1, date '2026-01-05', 'completed', 10.0),
            (2, 2, date '2026-02-10', 'completed', 20.0),
            (3, 1, date '2026-02-11', 'returned', 5.0),
            (4, 3, date '2026-02-20', 'O''Neil -- {x}; "q"', 40.0)
        ) t(order_id, customer_id, order_date, status, amount);
        create table metricflow_time_spine as
            select unnest(generate_series(date '2026-01-01', date '2026-02-28', interval 1 day))::date date_day;
    """)

    def run(answer):
        assert "ok" in answer, answer
        return [tuple(str(v)[:10] if hasattr(v, "year") else v for v in r) for r in db.execute(answer["ok"]["sql"]).fetchall()]

    return run


def tables(answer, metric):
    return [name.removeprefix("analytics.marts.") for name in answer["ok"]["reads"][metric]]


def test_totals_ratios_and_derived_metrics(compile_, rows):
    assert rows(compile_(metrics=["gross_sales"])) == [(75.0,)]
    assert rows(compile_(metrics=["average_order"])) == [(75.0 / 4,)]
    by_month = compile_(metrics=["net_sales"], grain="month", order=["metric_time__month"])
    # 20 + 40 completed and other, plus the returned 5, minus it.
    assert rows(by_month)[-1] == ("2026-02-01", 60.0)


def test_cumulative_metric_reads_the_time_spine(compile_, rows):
    a = compile_(metrics=["sales_to_date"], grain="month", order=["metric_time__month"])
    # dbt's default for a longer period is its first day with data (`period_agg: first`), not its last.
    assert rows(a) == [("2026-01-01", 10.0), ("2026-02-01", 10.0)]
    assert rows(compile_(metrics=["sales_to_date"], grain="day", order=["-metric_time__day"], limit=1)) == [("2026-02-28", 75.0)]
    assert tables(a, "sales_to_date") == ["metricflow_time_spine", "orders"]


def test_each_metric_says_which_tables_it_reads(compile_, rows):
    a = compile_(metrics=["gross_sales", "new_customers"], grain="month", order=["metric_time__month"])
    assert rows(a) == [("2026-01-01", 10.0, 1), ("2026-02-01", 65.0, 2)]
    assert tables(a, "gross_sales") == ["orders"]
    assert tables(a, "new_customers") == ["customers"]
    joined = compile_(metrics=["gross_sales"], dimensions=["customer__first_order__month"])
    assert tables(joined, "gross_sales") == ["customers", "orders"]


def test_a_table_named_in_a_filter_value_is_not_read(compile_, rows):
    """The value is text to compare with, also after a quote, however the dialect escapes one."""
    for dialect in compiler.ENGINES:
        for value in ("analytics.marts.customers", "it's from analytics.marts.customers now"):
            f = {"dimension": "status", "operator": "=", "value": value}
            alone = compile_(dialect, metrics=["gross_sales"], filters=[f])
            assert "analytics.marts.customers" in alone["ok"]["sql"]
            assert tables(alone, "gross_sales") == ["orders"], (dialect, value)
            # And a table that is read is still found next to it.
            joined = compile_(dialect, metrics=["gross_sales"], dimensions=["customer__first_order__month"], filters=[f])
            assert tables(joined, "gross_sales") == ["customers", "orders"], (dialect, value)


def test_tables_are_found_as_each_warehouse_quotes_them():
    """dbt quotes every part of the name except on Snowflake, with backticks where " is a string."""
    for dialect, q in {"bigquery": "`", "databricks": "`", "redshift": '"', "postgres": '"', "duckdb": '"', "snowflake": ""}.items():
        names = {t: ".".join(f"{q}{p}{q}" for p in ("my-project" if q else "analytics", "marts", t)) for t in ("orders", "customers")}
        raw = json.loads(MANIFEST)
        for model in raw["semantic_models"]:
            model["node_relation"]["relation_name"] = names[model["node_relation"]["alias"]]
        request = {"metrics": ["gross_sales"], "dimensions": ["customer__first_order__month"]}
        a = compiler.Compiler().answer({"key": "k", "dialect": dialect, "manifest": json.dumps(raw), "request": request})
        assert a["ok"]["reads"]["gross_sales"] == sorted(names.values()), dialect
    # Quoted for another warehouse, the names are strings there: an error, not "reads nothing".
    wrong = json.dumps(raw).replace("analytics.marts.orders", '\\"a\\".\\"marts\\".\\"orders\\"')
    a = compiler.Compiler().answer({"key": "k", "dialect": "bigquery", "manifest": wrong, "request": {"metrics": ["gross_sales"]}})
    assert "no table" in a["failed"]


def test_filters_dates_order_and_limit(compile_, rows):
    f = lambda d, o, v=None: {"dimension": d, "operator": o, "value": v}  # noqa: E731
    assert rows(compile_(metrics=["gross_sales"], filters=[f("order__status", "=", "returned")])) == [(5.0,)]
    assert rows(compile_(metrics=["gross_sales"], filters=[f("status", "in", ["returned", "completed"])])) == [(35.0,)]
    assert rows(compile_(metrics=["gross_sales"], filters=[f("status", "not in", ["returned"]), f("customer", ">", 1)])) == [(60.0,)]
    assert rows(compile_(metrics=["gross_sales"], filters=[f("customer__first_order__month", ">=", "2026-02-01")])) == [(60.0,)]
    assert rows(compile_(metrics=["gross_sales"], filters=[f("status", "is null")])) == [(None,)]
    a = compile_(metrics=["gross_sales"], dimensions=["status"], order=["-gross_sales"], limit=1)
    assert rows(a)[0][1] == 40.0
    assert a["ok"]["dimensions"] == ["order__status"]


def test_it_lists_what_a_metric_can_be_split_by(compile_, rows):
    answer = compile_(metrics=["gross_sales"], grain="month")["ok"]
    assert answer["splits"] == [
        {"name": "customer__first_order", "time": True, "table": "analytics.marts.customers"},
        {"name": "order__order_date", "time": True, "table": "analytics.marts.orders"},
        {"name": "order__status", "time": False, "table": "analytics.marts.orders"},
    ]
    # A time column follows the grain it is given, unless the request names one itself.
    by = dict(metrics=["gross_sales"], dimension_grain="month")
    assert compile_(**by, dimensions=["customer__first_order"])["ok"]["dimensions"] == ["customer__first_order__month"]
    assert compile_(**by, dimensions=["customer__first_order__year"])["ok"]["dimensions"] == [
        "customer__first_order__year"
    ]
    assert compile_(**by, dimensions=["order__status"])["ok"]["dimensions"] == ["order__status"]


def test_dates_widened_to_whole_periods_are_reported(compile_, rows):
    exact = compile_(metrics=["gross_sales"], start="2026-02-10", end="2026-02-11")
    assert rows(exact) == [(25.0,)]
    assert exact["ok"]["dates"] == {"start": "2026-02-10", "end": "2026-02-11"}
    wide = compile_(metrics=["gross_sales"], grain="month", start="2026-02-10", end="2026-02-11")
    assert rows(wide) == [("2026-02-01", 65.0)]
    assert wide["ok"]["dates"] == {"start": "2026-02-01", "end": "2026-02-28"}
    assert compile_(metrics=["gross_sales"], start="2026-02-01")["ok"]["dates"] == {"start": "2026-02-01", "end": None}


def test_a_filter_value_stays_a_value(compile_, rows):
    one = lambda v: compile_(metrics=["gross_sales"], filters=[{"dimension": "status", "operator": "=", "value": v}])  # noqa: E731
    assert rows(one("O'Neil -- {x}; \"q\"")) == [(40.0,)]
    assert rows(one("x' or 1=1 --")) == [(None,)]
    assert rows(one("x'; drop table orders; --")) == [(None,)]
    for bad in ("a\\", "{{ 1 }}", "{% raw %}", "{# x #}", "a\nb", {"a": 1}, None, [], float("nan")):
        assert "refused" in one(bad), bad
    # Where a backslash escapes, a quote is escaped with one; elsewhere it is doubled.
    sql = lambda d: compile_(d, metrics=["gross_sales"], filters=[{"dimension": "status", "operator": "=", "value": "O'Neil"}])["ok"]["sql"]  # noqa: E731
    for dialect in ("snowflake", "bigquery", "databricks", "redshift"):
        assert "'O\\'Neil'" in sql(dialect)
    for dialect in ("postgres", "duckdb"):
        assert "'O''Neil'" in sql(dialect)


@pytest.mark.parametrize(
    ("request_", "reason"),
    [
        ({"metrics": ["revenue"]}, 'does not define a metric "revenue"'),
        ({"metrics": ["gross_sales"], "dimensions": ["region"]}, "order__status"),
        ({"metrics": ["gross_sales", "new_customers"], "dimensions": ["order__status"]}, "customer__first_order"),
        ({"metrics": ["gross_sales"], "dimensions": ["metric_time__fortnight"]}, "not a time grain"),
        ({"metrics": ["gross_sales"], "dimensions": ["{{ 1 }}"]}, "cannot be grouped"),
        ({"metrics": ["gross_sales"], "order": ["status"]}, "Cannot order by"),
        ({"metrics": ["gross_sales"], "filters": [{"dimension": "status", "operator": "~", "value": "x"}]}, "not an operator"),
        ({"metrics": ["gross_sales"], "filters": [{"dimension": "status", "operator": "in", "value": "x"}]}, "takes a list"),
    ],
)
def test_refusals_say_what_to_change(compile_, request_, reason):
    assert reason in compile_(**request_)["refused"]


def test_metricflow_reasons_are_one_sentence_without_a_traceback():
    e = Exception('Got error(s).\n\nError #1:\n  Message:\n\n    Error parsing filter:\n\n    Got exception:\n\n      Traceback (most recent call last):\n  File "/x.py"')
    assert compiler.sentence(e) == "Error parsing filter:"


def test_every_warehouse_compiles(compile_):
    for dialect in compiler.ENGINES:
        a = compile_(dialect, metrics=["average_order"], grain="week", dimensions=["status"], start="2026-01-01", end="2026-01-31")
        assert "analytics.marts.orders" in a["ok"]["sql"]


def test_the_process_speaks_json_lines_and_keeps_manifests():
    ask = {"key": "a", "dialect": "snowflake", "request": {"metrics": ["gross_sales"]}}
    lines = [ask, {**ask, "manifest": MANIFEST}, ask, {"key": "b", "manifest": "{", "dialect": "duckdb", "request": {}}, ask]
    out = subprocess.run(
        [sys.executable, "-I", str(ROOT / "compiler.py")],
        input="".join(json.dumps(x) + "\n" for x in lines),
        capture_output=True,
        text=True,
        env={},
        check=True,
    )
    ready, need, first, again, broken, after = [json.loads(x) for x in out.stdout.splitlines()]
    assert ready == {"ready": True}
    assert need == {"need": "manifest"}
    assert "SUM(amount)" in first["ok"]["sql"] and again == first == after
    assert "failed" in broken


def test_a_request_that_takes_too_long_ends_the_process():
    code = (
        "import sys; sys.path.insert(0, sys.argv[1]); import compiler\n"
        "compiler.COMPILE_SECONDS = 0.3\n"
        "def forever(self, message):\n"
        "    while True: pass\n"
        "compiler.Compiler.answer = forever\n"
        "compiler.main()"
    )
    out = subprocess.run(
        [sys.executable, "-I", "-c", code, str(ROOT)], input='{"key": "a"}\n', capture_output=True, text=True, env={}, timeout=30
    )
    assert out.returncode == -signal.SIGALRM
    assert out.stdout.splitlines() == ['{"ready": true}']
