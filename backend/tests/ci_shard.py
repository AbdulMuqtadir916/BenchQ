"""Partition CI's pytest collection and verify that every selected case ran."""

from hashlib import sha256
import json
import os
from pathlib import Path
import sys


def fingerprint(value):
    return sha256(value.encode()).hexdigest()


def collection_digest(ids):
    return fingerprint("\n".join(sorted(ids)))


def partition(items, shard, count):
    # Interleave sorted IDs so large parametrized files are spread over the matrix.
    integration = sorted(item.nodeid for item in items if not item.get_closest_marker("no_db"))
    if shard == "pure":
        return [item for item in items if item.get_closest_marker("no_db")]
    assigned = set(integration[int(shard)::count])
    return [item for item in items if item.nodeid in assigned]


def pytest_configure(config):
    import pytest

    shard = os.environ["BENCHQ_TEST_SHARD"]
    count = int(os.environ.get("BENCHQ_TEST_SHARD_COUNT", "0"))
    if shard != "pure" and not 0 <= int(shard) < count:
        raise ValueError("Invalid backend shard index")
    pytest.hookimpl(trylast=True)(Shard.pytest_collection_modifyitems)
    config.pluginmanager.register(Shard(shard, count))


class Shard:
    def __init__(self, shard, count):
        self.shard = shard
        self.count = count
        self.eligible = []
        self.assigned = []
        self.finished = []

    # Run after pytest's marker deselection.
    def pytest_collection_modifyitems(self, config, items):
        self.eligible = [fingerprint(item.nodeid) for item in items]
        if len(self.eligible) != len(set(self.eligible)) or any(
            item.get_closest_marker("live") for item in items
        ):
            raise ValueError("Backend CI requires unique non-live test IDs")
        selected = partition(items, self.shard, self.count)
        selected_ids = {item.nodeid for item in selected}
        config.hook.pytest_deselected(items=[item for item in items if item.nodeid not in selected_ids])
        items[:] = selected
        self.assigned = [fingerprint(item.nodeid) for item in selected]

    def pytest_runtest_logreport(self, report):
        # Pytest also emits teardown reports for setup skips and xfails.
        if report.when == "teardown":
            self.finished.append(fingerprint(report.nodeid))

    def pytest_sessionfinish(self, session, exitstatus):
        if exitstatus != 0 or session.config.option.collectonly:
            return
        if sorted(self.finished) != sorted(self.assigned):
            session.exitstatus = 1
            return
        Path("backend-shard.json").write_text(json.dumps({
            "shard": self.shard,
            "universe": collection_digest(self.eligible),
            "count": len(self.eligible),
            "finished": self.finished,
        }), encoding="utf-8")


def verify(directory, expected):
    manifests = [json.loads(path.read_text(encoding="utf-8"))
                 for path in Path(directory).glob("*/backend-shard.json")]
    if sorted(row["shard"] for row in manifests) != sorted(expected):
        raise ValueError("Missing, duplicate or unexpected backend shard")
    finished = [case for row in manifests for case in row["finished"]]
    count = len(finished)
    digest = collection_digest(finished)
    if len(set(finished)) != count or any(
        not row["finished"] or row["count"] != count or row["universe"] != digest
        for row in manifests
    ):
        raise ValueError("Backend execution does not exactly match the eligible collection")
    print(f"Verified {count} backend cases across {len(manifests)} jobs")


if __name__ == "__main__":
    verify(sys.argv[1], ["pure", *(str(i) for i in json.loads(sys.argv[2]))])
