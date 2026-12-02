"""The backend CI gate must fail closed when shard evidence is incomplete."""

import json
from types import SimpleNamespace

import pytest

from backend.tests.ci_shard import collection_digest, partition, verify

pytestmark = pytest.mark.no_db


def test_partition_runs_every_case_once():
    items = [SimpleNamespace(nodeid=str(i), get_closest_marker=lambda _, pure=i < 2: pure)
             for i in range(29)]
    groups = [partition(items, "pure", 12)] + [partition(items, str(i), 12) for i in range(12)]
    assert [item.nodeid for item in groups[0]] == ["0", "1"]
    assert all(groups)
    assert sorted(item.nodeid for group in groups for item in group) == sorted(item.nodeid for item in items)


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
        (folder / "backend-shard.json").write_text(
            json.dumps(dict(shard=shard, universe=sha, count=2, finished=finished,
                            outcomes={"failed" if variant == "failed" and shard == "0" else
                                      "passed" if shard == "pure" else "skipped": 1})),
            encoding="utf-8",
        )
    if variant == "valid":
        verify(tmp_path, ["pure", "0"])
        assert "1 passed, 0 failed, 1 skipped" in capsys.readouterr().out
        assert "| **Total reported** | **2** |" in summary.read_text(encoding="utf-8")
    else:
        with pytest.raises(ValueError):
            verify(tmp_path, ["pure", "0"])
        if variant == "failed":
            assert "| failed | 1 |" in summary.read_text(encoding="utf-8")
