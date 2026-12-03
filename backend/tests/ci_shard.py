"""Partition CI's pytest collection, record what each job ran, and verify that every selected case ran exactly once.

Each job writes backend-shard.json. The `backend` job reads them all (`python3 backend/tests/ci_shard.py DIR SHARDS`),
writes the run's Summary page (totals, each job's time, failures and skips by name) and fails on anything missing,
doubled or failed."""

from collections import Counter
from hashlib import sha256
import json
import os
from pathlib import Path
import sys
import time

OUTCOMES = ("passed", "failed", "skipped", "xfailed", "xpassed", "error")
OUTCOME_PRIORITY = {name: index for index, name in enumerate(
    ("passed", "xfailed", "skipped", "xpassed", "failed", "error")
)}
# How many failures, skip reasons and unaccounted tests the Summary page lists before it says how many more there are.
LISTED = 30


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


def reason(report):
    """The one line pytest's short summary gives for a failure or a skip."""
    longrepr = report.longrepr
    if isinstance(longrepr, tuple):                     # a skip: (path, line, "Skipped: why")
        text = str(longrepr[2]).removeprefix("Skipped: ")
    elif getattr(longrepr, "reprcrash", None) is not None:
        text = longrepr.reprcrash.message
    else:
        text = str(longrepr or "")
    return next((line.strip() for line in text.splitlines() if line.strip()), "")[:200]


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
        self.started = time.monotonic()
        self.eligible = []
        self.assigned = []
        self.finished = []
        self.pending = {}
        self.outcomes = Counter()
        self.failures = []
        self.skips = []

    # Run after pytest's marker deselection.
    def pytest_collection_modifyitems(self, config, items):
        self.eligible = [item.nodeid for item in items]
        if len(self.eligible) != len(set(self.eligible)) or any(
            item.get_closest_marker("live") for item in items
        ):
            raise ValueError("Backend CI requires unique non-live test IDs")
        selected = partition(items, self.shard, self.count)
        selected_ids = {item.nodeid for item in selected}
        config.hook.pytest_deselected(items=[item for item in items if item.nodeid not in selected_ids])
        items[:] = selected
        self.assigned = [item.nodeid for item in selected]

    def pytest_runtest_logreport(self, report):
        category, _, _ = self.config.hook.pytest_report_teststatus(report=report, config=self.config)
        if category in OUTCOME_PRIORITY:
            previous = self.pending.get(report.nodeid, "passed")
            self.pending[report.nodeid] = max(previous, category, key=OUTCOME_PRIORITY.__getitem__)
            if category in ("failed", "error"):
                self.failures.append({"id": report.nodeid, "when": report.when, "message": reason(report)})
            elif category == "skipped":
                self.skips.append({"id": report.nodeid, "reason": reason(report)})
        # Pytest also emits teardown reports for setup skips and xfails.
        if report.when == "teardown":
            self.finished.append(report.nodeid)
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
            "eligible": self.eligible,
            "finished": self.finished,
            "outcomes": dict(self.outcomes),
            "seconds": round(time.monotonic() - self.started, 1),
            "failures": self.failures,
            "skips": self.skips,
        }), encoding="utf-8")


def job(shard):
    """The job's name as GitHub shows it."""
    return "backend-pure" if shard == "pure" else f"backend ({shard})"


def clock(seconds):
    return f"{int(seconds) // 60}:{int(seconds) % 60:02d}"


def code(text):
    return f"`{text.replace('`', chr(39))}`" if text else "(no message)"


def unaccounted(finished, eligible):
    """The tests the jobs' reports don't account for exactly once, by kind."""
    ran = Counter(finished)
    gaps = {"never ran": [], "ran twice or more": sorted(case for case, times in ran.items() if times > 1),
            "not in the collection": []}
    if eligible is not None:
        gaps["never ran"] = sorted(set(eligible) - ran.keys())
        gaps["not in the collection"] = sorted(ran.keys() - set(eligible))
    return gaps


def markdown(manifests, expected, totals, missing_jobs, gaps):
    """The Summary page: totals, each job's time, failures and skips by name, and what didn't run exactly once."""
    lines = ["## Backend pytest summary", "", f"{len(manifests)}/{len(expected)} job reports received."
             + (f" Missing: {', '.join(job(shard) for shard in missing_jobs)}." if missing_jobs else ""), "",
             "| Outcome | Cases |", "| --- | ---: |"]
    lines += [f"| {name} | {totals[name]} |" for name in OUTCOMES]
    lines.append(f"| **Total reported** | **{totals.total()}** |")

    timed = [row for row in manifests if isinstance(row.get("seconds"), (int, float))]
    if timed:
        slowest = max(row["seconds"] for row in timed)
        lines += ["", "### Time per job", "", "| Job | Cases | Time |", "| --- | ---: | ---: |"]
        for row in sorted(timed, key=lambda row: (row["shard"].isdigit(), int(row["shard"]) if row["shard"].isdigit() else 0)):
            time_taken = clock(row["seconds"])
            lines.append(f"| {job(row['shard'])} | {len(row['finished'])} | "
                         f"{f'**{time_taken}**' if row['seconds'] == slowest else time_taken} |")

    failures = [(row["shard"], failure) for row in manifests for failure in row.get("failures", [])]
    if failures:
        lines += ["", f"### Failures and errors ({len(failures)})", ""]
        lines += [f"- {code(failure['id'])} in {job(shard)}, {failure['when']}: {code(failure['message'])}"
                  for shard, failure in failures[:LISTED]]
        if len(failures) > LISTED:
            lines.append(f"- …and {len(failures) - LISTED} more")

    reasons = Counter(skip["reason"] for row in manifests for skip in row.get("skips", []))
    if reasons:
        lines += ["", f"### Skipped ({reasons.total()})", ""]
        lines += [f"- {cases} × {code(text)}" for text, cases in reasons.most_common(LISTED)]
        if len(reasons) > LISTED:
            lines.append(f"- …and {len(reasons) - LISTED} more reasons")

    if any(gaps.values()):
        lines += ["", "### Not run exactly once", ""]
        for label, cases in gaps.items():
            lines += [f"- {label}: {code(case)}" for case in cases[:LISTED]]
            if len(cases) > LISTED:
                lines.append(f"- {label}: …and {len(cases) - LISTED} more")
    return "\n".join(lines) + "\n"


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
    received = Counter(row["shard"] for row in manifests)
    missing_jobs = [shard for shard in expected if shard not in received]
    extra_jobs = sorted(shard for shard, times in received.items() if shard not in expected or times > 1)
    finished = [case for row in manifests for case in row["finished"]]
    gaps = unaccounted(finished, next((row["eligible"] for row in manifests if row.get("eligible")), None))
    if summary_path := os.environ.get("GITHUB_STEP_SUMMARY"):
        with Path(summary_path).open("a", encoding="utf-8") as handle:
            handle.write(markdown(manifests, expected, totals, missing_jobs, gaps))
    if missing_jobs or extra_jobs:
        raise ValueError(f"Missing, duplicate or unexpected backend shard (missing: {', '.join(missing_jobs) or 'none'}; "
                         f"unexpected or repeated: {', '.join(extra_jobs) or 'none'})")
    count = len(finished)
    digest = collection_digest(finished)
    if len(set(finished)) != count or any(
        not row["finished"] or row["count"] != count or row["universe"] != digest
        for row in manifests
    ):
        named = "; ".join(f"{label}: {', '.join(cases[:5])}" for label, cases in gaps.items() if cases)
        raise ValueError("Backend execution does not exactly match the eligible collection"
                         + (f" ({named})" if named else ""))
    print(f"Verified {count} backend cases across {len(manifests)} jobs")
    if totals["failed"] or totals["error"]:
        raise ValueError("Backend test failures or errors reported")


if __name__ == "__main__":
    verify(sys.argv[1], ["pure", *(str(i) for i in json.loads(sys.argv[2]))])
