"""Partition CI's pytest collection and verify that every selected case ran."""

from collections import Counter
from hashlib import sha256
import json
import os
from pathlib import Path
import sys

OUTCOMES = ("passed", "failed", "skipped", "xfailed", "xpassed", "error")
OUTCOME_PRIORITY = {name: index for index, name in enumerate(
    ("passed", "xfailed", "skipped", "xpassed", "failed", "error")
)}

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
    config.pluginmanager.register(Shard(shard, count, config))


class Shard:
    def __init__(self, shard, count, config):
        self.shard = shard
        self.count = count
        self.config = config
        self.eligible = []
        self.assigned = []
        self.finished = []
        self.pending = {}
        self.outcomes = Counter()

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
        category, _, _ = self.config.hook.pytest_report_teststatus(report=report, config=self.config)
        if category in OUTCOME_PRIORITY:
            previous = self.pending.get(report.nodeid, "passed")
            self.pending[report.nodeid] = max(previous, category, key=OUTCOME_PRIORITY.__getitem__)
        # Pytest also emits teardown reports for setup skips and xfails.
        if report.when == "teardown":
            self.finished.append(fingerprint(report.nodeid))
            self.outcomes[self.pending.pop(report.nodeid)] += 1

    def pytest_sessionfinish(self, session, exitstatus):
        if session.config.option.collectonly or not self.eligible:
            return
        if exitstatus == 0 and sorted(self.finished) != sorted(self.assigned):
            session.exitstatus = 1
        Path("backend-shard.json").write_text(json.dumps({
            "shard": self.shard,
            "universe": collection_digest(self.eligible),
            "count": len(self.eligible),
            "finished": self.finished,
            "outcomes": dict(self.outcomes),
        }), encoding="utf-8")


def verify(directory, expected):
    manifests = [json.loads(path.read_text(encoding="utf-8"))
                 for path in Path(directory).glob("*/backend-shard.json")]
    totals = Counter()
    for row in manifests:
        outcomes = row["outcomes"]
        if any(name not in OUTCOMES or type(value) is not int or value < 0
               for name, value in outcomes.items()) or sum(outcomes.values()) != len(row["finished"]):
            raise ValueError("Invalid backend outcome counts")
        totals.update(outcomes)
    summary = ", ".join(f"{totals[name]} {name}" for name in OUTCOMES)
    print(f"Backend pytest summary ({len(manifests)}/{len(expected)} job reports): {summary}")
    if summary_path := os.environ.get("GITHUB_STEP_SUMMARY"):
        with Path(summary_path).open("a", encoding="utf-8") as handle:
            handle.write(f"## Backend pytest summary\n\n{len(manifests)}/{len(expected)} job reports received.\n\n")
            handle.write("| Outcome | Cases |\n| --- | ---: |\n")
            for name in OUTCOMES:
                handle.write(f"| {name} | {totals[name]} |\n")
            handle.write(f"| **Total reported** | **{totals.total()}** |\n")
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
    if totals["failed"] or totals["error"]:
        raise ValueError("Backend test failures or errors reported")


if __name__ == "__main__":
    verify(sys.argv[1], ["pure", *(str(i) for i in json.loads(sys.argv[2]))])
