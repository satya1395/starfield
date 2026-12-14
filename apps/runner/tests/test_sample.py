"""The built-in sample project: the runner supplies its code and chooses its temporary database."""
from pathlib import Path

from starfield_runner.config import SAMPLE_PROJECT, _default_sample_dir
from starfield_runner.executor import sample_profile


def test_sample_database_lives_in_the_run_workdir(tmp_path: Path) -> None:
    workdir = tmp_path / "run-1"
    # Whatever path a spec carries is ignored: the file must go away with the workdir.
    profile = sample_profile({"type": "duckdb", "path": "/etc/elsewhere.duckdb", "schema": "analytics", "threads": 4}, workdir)
    assert profile["path"] == str(workdir / "sample.duckdb")
    assert profile["type"] == "duckdb"
    assert profile["schema"] == "analytics"
    assert profile["threads"] == 4


def test_sample_code_is_found_without_configuration(monkeypatch) -> None:
    monkeypatch.delenv("RUNNER_SAMPLE_DIR", raising=False)
    found = _default_sample_dir()
    assert found.name == SAMPLE_PROJECT
    assert (found / "dbt_project.yml").is_file()


def test_sample_dir_can_be_overridden(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("RUNNER_SAMPLE_DIR", str(tmp_path))
    assert _default_sample_dir() == tmp_path.resolve()
