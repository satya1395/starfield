import json
from pathlib import Path

from starfield_runner.results import describe, load_run_results, load_sources, summarize


def test_run_results_mapping(tmp_path: Path):
    (tmp_path / "run_results.json").write_text(
        json.dumps(
            {
                "results": [
                    {"unique_id": "model.acme.orders", "status": "success", "execution_time": 1.5, "adapter_response": {"rows_affected": 12}, "failures": None, "message": "OK"},
                    {"unique_id": "test.acme.not_null_orders_customer_id.abc", "status": "warn", "execution_time": 0.2, "failures": 2, "message": "Got 2 results"},
                    {"unique_id": "seed.acme.raw_orders", "status": "success", "execution_time": 0.3, "adapter_response": {}},
                ]
            }
        )
    )
    nodes = load_run_results(tmp_path)
    assert [n["type"] for n in nodes] == ["model", "test", "seed"]
    assert nodes[0]["rows"] == 12 and nodes[0]["executionMs"] == 1500
    assert nodes[1]["name"] == "not_null_orders_customer_id" and nodes[1]["failures"] == 2
    s = summarize(nodes)
    assert {k: s[k] for k in ("models", "model_errors", "tests", "test_fail", "test_warn")} == {
        "models": 2,
        "model_errors": 0,
        "tests": 1,
        "test_fail": 0,
        "test_warn": 1,
    }


def test_sources_mapping(tmp_path: Path):
    (tmp_path / "sources.json").write_text(json.dumps({"results": [{"unique_id": "source.acme.stripe.payments", "status": "warn", "age": 7200, "max_loaded_at": "2026-09-05T07:31:00", "execution_time": 0.5}]}))
    nodes = load_sources(tmp_path)
    assert nodes[0]["name"] == "stripe.payments" and nodes[0]["status"] == "warn"
    assert nodes[0]["freshnessMinutes"] == 120 and nodes[0]["rows"] is None
    assert nodes[0]["maxLoadedAt"] == "2026-09-05T07:31:00"


def test_load_sources_reads_freshness_rules(tmp_path):
    results = [
        {"unique_id": "source.acme.stripe.payments", "status": "warn", "age": 2700,
         "criteria": {"warn_after": {"count": 30, "period": "minute"},
                      "error_after": {"count": 1, "period": "day"}}},
        {"unique_id": "source.acme.shop.orders", "status": "pass", "age": 60,
         "criteria": {"warn_after": {"count": None, "period": None},
                      "error_after": {"count": 12, "period": "hour"}}},
        {"unique_id": "source.acme.shop.refunds", "status": "pass", "age": 60},
    ]
    (tmp_path / "sources.json").write_text(json.dumps({"results": results}))
    payments, orders, refunds = load_sources(tmp_path)
    assert (payments["warnAfter"], payments["errorAfter"]) == ("30m", "1d")
    assert (orders["warnAfter"], orders["errorAfter"]) == (None, "12h")
    assert (refunds["warnAfter"], refunds["errorAfter"]) == (None, None)


def test_summarize_reports_model_errors_first():
    from starfield_runner.results import summarize

    nodes = [
        {"type": "model", "name": "stg_payments", "status": "error", "message": "Runtime Error in model stg_payments\n  Catalog Error: Table with name raw_payments does not exist!"},
        {"type": "model", "name": "orders", "status": "skipped", "message": ""},
        {"type": "test", "name": "unique_orders_id", "status": "skipped", "message": ""},
    ]
    s = summarize(nodes)
    assert s["model_errors"] == 1 and s["skipped"] == 2
    assert s["first_error"] == "stg_payments: Catalog Error: Table with name raw_payments does not exist!"


def test_describe_leads_with_models():
    failed = summarize([
        {"type": "model", "name": "a", "status": "success", "message": ""},
        {"type": "model", "name": "b", "status": "error", "message": "boom"},
        {"type": "model", "name": "c", "status": "skipped", "message": ""},
        {"type": "test", "name": "t1", "status": "pass", "message": ""},
        {"type": "test", "name": "t2", "status": "skipped", "message": ""},
    ])
    assert describe(failed) == "1 of 3 models built · 1 failed · 1 skipped · 2 tests: 1 skipped"
    ok = summarize([
        {"type": "seed", "name": "s", "status": "success", "message": ""},
        {"type": "model", "name": "a", "status": "success", "message": ""},
        {"type": "test", "name": "t1", "status": "pass", "message": ""},
        {"type": "test", "name": "t2", "status": "warn", "message": ""},
    ])
    assert describe(ok) == "2 models built · 2 tests: 1 warn"


def test_merge_steps_counts_each_node_once():
    from starfield_runner.results import merge_steps

    seed = {"uniqueId": "seed.acme.raw_orders", "type": "seed", "name": "raw_orders", "status": "success"}
    model = {"uniqueId": "model.acme.orders", "type": "model", "name": "orders", "status": "success"}
    test = {"uniqueId": "test.acme.not_null", "type": "test", "name": "not_null", "status": "warn"}
    # `dbt seed` then `dbt build` re-executes the seed; the run total must not count it twice.
    merged = merge_steps([[seed], [dict(seed, status="skipped"), model, test]])
    s = summarize(merged)
    assert s["models"] == 2 and s["models_skipped"] == 1 and s["tests"] == 1 and s["test_warn"] == 1


def test_a_source_dbt_could_not_read_is_an_error(tmp_path):
    """dbt writes "runtime error" and no age for it; it must not pass for a healthy check."""
    (tmp_path / "sources.json").write_text(
        json.dumps({"results": [{"unique_id": "source.acme.stripe.payments", "status": "runtime error", "error": "Table payments does not exist"}]})
    )
    nodes = load_sources(tmp_path)
    assert nodes[0]["status"] == "error"
    assert nodes[0]["freshnessMinutes"] is None
    assert nodes[0]["message"] == "Table payments does not exist"
    assert summarize(nodes)["source_error"] == 1
