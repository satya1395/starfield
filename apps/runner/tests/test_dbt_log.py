import json

from starfield_runner.dbt_log import parse_line, render_text


def line(level, msg, ts="2026-09-05T10:00:01.000Z"):
    return json.dumps({"info": {"level": level, "msg": msg, "ts": ts, "name": "x"}, "data": {}})


def test_levels_and_highlights():
    assert parse_line(line("debug", "noise")) is None
    ok = parse_line(line("info", "1 of 5 OK created sql view model main.stg_orders ... [OK in 0.1s]"))
    assert ok and ok.level == "INFO" and ok.routine and not ok.hl
    fail = parse_line(line("error", "2 of 5 FAIL 3 not_null_orders_customer_id ... [FAIL 3 in 0.2s]"))
    assert fail and fail.level == "ERROR" and fail.hl and not fail.routine
    warn = parse_line(line("warn", "3 of 5 WARN 2 accepted_values_status ... [WARN 2 in 0.1s]"))
    assert warn and warn.level == "WARN" and warn.hl


def test_plain_text_is_kept():
    plain = parse_line("Running with dbt=1.9.11")
    assert plain and plain.msg == "Running with dbt=1.9.11" and plain.level == "INFO"
    assert parse_line("   ") is None


def test_render_text():
    l = parse_line(line("info", "hello"))
    assert l and render_text([l]).endswith("INFO  hello")
