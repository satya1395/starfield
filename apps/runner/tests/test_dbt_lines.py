import json
from pathlib import Path

from starfield_runner import dbt_lines
from starfield_runner.dbt_lines import dbt_binary, describe

VERSIONS = Path(__file__).resolve().parents[3] / "packages" / "contracts" / "dbt-versions.json"


def _image(tmp_path: Path, lines: list[str], default: str) -> Path:
    root = tmp_path / "opt-dbt"
    for line in lines:
        (root / line / "bin").mkdir(parents=True)
        (root / line / "bin" / "dbt").write_text("#!/bin/sh\n")
    (root / "default").symlink_to(default)
    return root


def test_picks_the_line_the_spec_names(tmp_path):
    root = _image(tmp_path, ["1.9", "1.12"], "1.12")
    assert dbt_binary({"dbt": {"line": "1.9", "version": "1.9.11"}}, root) == str(root / "1.9" / "bin" / "dbt")


def test_falls_back_to_the_default_line_when_the_spec_has_none(tmp_path):
    # A spec from an API that predates lines carries no `dbt` key at all.
    root = _image(tmp_path, ["1.12"], "1.12")
    assert dbt_binary({}, root) == str(root / "default" / "bin" / "dbt")


def test_falls_back_to_the_default_line_for_a_line_the_image_lacks(tmp_path):
    root = _image(tmp_path, ["1.12"], "1.12")
    assert dbt_binary({"dbt": {"line": "1.9", "version": "1.9.11"}}, root) == str(root / "default" / "bin" / "dbt")


def test_uses_a_local_dbt_outside_the_image(tmp_path):
    binary = dbt_binary({"dbt": {"line": "1.12", "version": "1.12.4"}}, tmp_path / "missing")
    assert binary.endswith("/dbt")
    assert "missing" not in binary


def test_describe_names_version_and_line(monkeypatch, tmp_path):
    root = _image(tmp_path, ["1.12"], "1.12")
    monkeypatch.setattr(dbt_lines, "LINES_DIR", root)
    text = describe({"dbt": {"line": "1.12", "version": "1.12.4"}})
    assert text == "dbt 1.12.4 (line 1.12, runner image)"


def test_versions_file_lists_every_line_the_contract_offers():
    # The image installs from this file and the UI reads it; a line must resolve to exact pins.
    spec = json.loads(VERSIONS.read_text())
    assert spec["default"] in spec["lines"]
    for line, info in spec["lines"].items():
        assert info["dbt"].startswith(line + "."), line
        assert set(info["adapters"]) == {"duckdb", "postgres", "redshift", "snowflake", "bigquery", "databricks"}
        for adapter, version in info["adapters"].items():
            assert version.count(".") == 2, f"{line} {adapter} must pin an exact version"


def test_adapters_come_from_the_image_versions_file(tmp_path):
    # In the image the adapters live in the line venvs, not the runner's own environment: the
    # claim would advertise `adapters []` and the API would hand the runner nothing.
    root = tmp_path / "opt-dbt"
    root.mkdir()
    (root / "versions.json").write_text(json.dumps({"default": "1.12", "lines": {
        "1.9": {"dbt": "1.9.11", "adapters": {"duckdb": "1.11.0", "snowflake": "1.9.4"}},
        "1.12": {"dbt": "1.12.3", "adapters": {"duckdb": "1.11.0", "postgres": "1.11.0"}},
    }}))
    assert dbt_lines.adapters(root) == ["duckdb", "postgres", "snowflake"]


def test_adapters_fall_back_to_the_local_environment(tmp_path):
    # No /opt/dbt: whatever dbt adapters the runner's own environment has (dbt-duckdb in local
    # dev; none on the CI runner job, which installs only pytest and pyyaml).
    found = dbt_lines.adapters(tmp_path / "missing")
    assert found == sorted(set(found))
    assert "core" not in found
    try:
        import dbt.adapters.duckdb  # noqa: F401
    except ImportError:
        return
    assert "duckdb" in found
