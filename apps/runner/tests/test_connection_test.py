from starfield_runner.connection_test import redact, summarize


def test_summarize_ok_picks_adapter_lines():
    out = "Running with dbt=1.9.11\nadapter type: postgres\nadapter version: 1.9.0\nConnection test: [OK connection ok]\nAll checks passed!"
    assert summarize(out, True) == "Connected · adapter type: postgres · adapter version: 1.9.0"


def test_summarize_fail_keeps_error_detail():
    out = "Connection:\n  host: db\nConnection test: [ERROR]\n  dbt was unable to connect\n  FATAL: password authentication failed for user \"dbt\"\n1 check failed:"
    msg = summarize(out, False)
    assert "password authentication failed" in msg


MOTHERDUCK = (
    "03:14:39  Running with dbt=1.9.11\n"
    "03:14:39  Connection test: [ERROR]\n"
    "03:14:39  1 check failed:\n"
    "03:14:39  dbt was unable to connect to the specified database.\n"
    "03:14:39  The database returned the following error:\n"
    "03:14:39  >Runtime Error\n"
    '03:14:39    Invalid Input Error: Initialization function "motherduck_duckdb_cpp_init" from file '
    '"/root/.duckdb/extensions/v1.5.5/linux_amd64/motherduck.duckdb_extension" threw an exception: '
    '"Invalid Error: Request failed: Your request is not authenticated. Please check your MotherDuck token. '
    "(Jwt signature is an invalid Base64url encoded, request id: '81a0939c-255a-4471-a626-2975a4ee0ac8')\"\n"
)


def test_summarize_motherduck_token_reads_as_a_sentence():
    # Without this the row shows dbt's whole stack text, timestamps and extension path.
    msg = summarize(MOTHERDUCK, False)
    assert msg.startswith("MotherDuck rejected the token: replace the MotherDuck token on this connection.")
    assert "Jwt signature is an invalid Base64url encoded" in msg
    assert "motherduck_duckdb_cpp_init" not in msg
    assert "request id" not in msg
    assert "03:14:39" not in msg
    assert len(msg) <= 400


def test_summarize_unknown_error_keeps_the_last_specific_line():
    out = "Connection test: [ERROR]\n  Could not open the database file\n1 check failed:"
    assert summarize(out, False) == "Could not open the database file"


def test_summarize_bare_check_failed_has_a_fallback():
    assert summarize("1 check failed:", False) == "dbt debug failed"


def test_redact_hides_secrets():
    profile = {"password": "s3cret!", "path": "md:db?motherduck_token=abc.def"}
    assert "s3cret!" not in redact("bad password s3cret!", profile)
    assert "abc.def" not in redact("could not open md:db?motherduck_token=abc.def", profile)
