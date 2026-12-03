"""The backend CI gate must fail closed when shard evidence is incomplete, and name what went wrong."""

import json
from types import SimpleNamespace

import pytest

from backend.tests.ci_shard import Shard, collection_digest, partition, verify

pytestmark = pytest.mark.no_db


def test_partition_runs_every_case_once():
    items = [SimpleNamespace(nodeid=str(i), get_closest_marker=lambda _, pure=i < 2: pure)
             for i in range(29)]
    groups = [partition(items, "pure", 12)] + [partition(items, str(i), 12) for i in range(12)]
    assert [item.nodeid for item in groups[0]] == ["0", "1"]
    assert all(groups)
    assert sorted(item.nodeid for group in groups for item in group) == sorted(item.nodeid for item in items)


def test_a_job_records_why_each_test_failed_or_skipped(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    shard = Shard("0", 1, SimpleNamespace(hook=SimpleNamespace(
        pytest_report_teststatus=lambda report, config: (report.category, "", ""))))
    shard.eligible = shard.assigned = ["t::ok", "t::bad", "t::skip"]
    crash = SimpleNamespace(reprcrash=SimpleNamespace(message="AssertionError: assert 1 == 2\n+  where 1 = f()"))
    for nodeid, when, category, longrepr in [
        ("t::ok", "call", "passed", None), ("t::ok", "teardown", "", None),
        ("t::bad", "call", "failed", crash), ("t::bad", "teardown", "", None),
        ("t::skip", "setup", "skipped", ("t.py", 3, "Skipped: no dump at /app/backups")), ("t::skip", "teardown", "", None),
    ]:
        shard.pytest_runtest_logreport(SimpleNamespace(nodeid=nodeid, when=when, category=category, longrepr=longrepr))
    shard.pytest_sessionfinish(SimpleNamespace(config=SimpleNamespace(option=SimpleNamespace(collectonly=False))), 1)

    report = json.loads((tmp_path / "backend-shard.json").read_text(encoding="utf-8"))
    assert report["failures"] == [{"id": "t::bad", "when": "call", "message": "AssertionError: assert 1 == 2"}]
    assert report["skips"] == [{"id": "t::skip", "reason": "no dump at /app/backups"}]
    assert report["outcomes"] == {"passed": 1, "failed": 1, "skipped": 1}
    assert report["finished"] == ["t::ok", "t::bad", "t::skip"]


@pytest.mark.parametrize("variant", ["valid", "missing", "duplicate", "wrong-universe", "failed"])
def test_verification_checks_complete_unique_execution(tmp_path, variant, monkeypatch, capsys):
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    sha = collection_digest(["a", "b"])
    rows = [("pure", ["a"]), ("0", ["b"])]
    if variant == "missing":
        rows.pop()
    if variant == "duplicate":
        rows[1] = ("0", ["a"])
    if variant == "wrong-universe":
        rows[1] = ("0", ["c"])
    for shard, finished in rows:
        folder = tmp_path / shard
        folder.mkdir()
        failed = variant == "failed" and shard == "0"
        (folder / "backend-shard.json").write_text(
            json.dumps(dict(shard=shard, universe=sha, count=2, eligible=["a", "b"], finished=finished,
                            seconds=9.0 if shard == "pure" else 61.0,
                            outcomes={"failed" if failed else "passed" if shard == "pure" else "skipped": 1},
                            failures=[{"id": "b", "when": "call", "message": "assert 1 == 2"}] if failed else [],
                            skips=[{"id": finished[0], "reason": "no dump"}] if shard == "0" and not failed else [])),
            encoding="utf-8",
        )
    if variant == "valid":
        verify(tmp_path, ["pure", "0"])
        assert "1 passed, 0 failed, 1 skipped" in capsys.readouterr().out
        text = summary.read_text(encoding="utf-8")
        assert "| **Total reported** | **2** |" in text
        assert "| backend-pure | 1 | 0:09 |\n| backend (0) | 1 | **1:01** |" in text
        assert "- 1 × `no dump`" in text
        return
    with pytest.raises(ValueError) as error:
        verify(tmp_path, ["pure", "0"])
    text = summary.read_text(encoding="utf-8")
    if variant == "missing":
        assert "missing: 0" in str(error.value) and "Missing: backend (0)." in text
    if variant == "duplicate":
        assert "never ran: b; ran twice or more: a" in str(error.value)
        assert "- ran twice or more: `a`" in text
    if variant == "wrong-universe":
        assert "never ran: b; not in the collection: c" in str(error.value)
    if variant == "failed":
        assert "| failed | 1 |" in text
        assert "- `b` in backend (0), call: `assert 1 == 2`" in text
