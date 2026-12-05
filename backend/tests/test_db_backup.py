"""The database backup (backend/db_backup.py), shared by the worker's scheduled run and the API's manual one.

pg_dump writes a `.partial` file and only an exit 0 renames it to the final `jobnavigator_<timestamp>.sql`: a dump
cut at its timeout, a failed one and one that raised leave nothing for retention to keep as a restore candidate. A
failure is recorded with a fixed reason, never pg_dump's output or the command line (they name the host and user).
pg_dump itself is faked: it writes to its `-f` path, as the real one does before it finishes.
"""
import os
import subprocess
import time

import pytest

from backend import db_backup

# Neutral planted values (as in test_health.py), the URL built from pieces: none may reach a reason or a log line.
PLANTED_HOST = "planted-host-7d2e"
PLANTED_USER = "planted-user-3a5b"
PLANTED_IN_DSN = "planted-pw-91c4"
URL = "postgresql://" + PLANTED_USER + ":" + PLANTED_IN_DSN + "@" + PLANTED_HOST + ":5432/jobnavigator"
HOST_AND_USER = (PLANTED_HOST, PLANTED_USER, PLANTED_IN_DSN)


def _target(command) -> str:
    return command[command.index("-f") + 1]


def _fake_pg_dump(outcome):
    def run(command, **kwargs):
        assert kwargs["timeout"] == 300
        with open(_target(command), "w") as half_written:
            half_written.write("-- PostgreSQL database dump\n")
        if outcome == "timeout":
            raise subprocess.TimeoutExpired(command, kwargs["timeout"])
        if outcome == "raise":
            raise OSError(f"pg_dump: connection to {PLANTED_HOST} as {PLANTED_USER} failed")
        code = 0 if outcome == "ok" else 1
        return subprocess.CompletedProcess(command, code, "", f"pg_dump: error: {PLANTED_HOST} {PLANTED_USER}")
    return run


def _names(directory) -> list[str]:
    return sorted(p.name for p in directory.iterdir())


@pytest.mark.parametrize("outcome, reason", [("timeout", "pg_dump timed out"),
                                             ("fail", "pg_dump failed (exit 1)"),
                                             ("raise", "pg_dump could not run")])
def test_a_dump_that_did_not_finish_leaves_no_file(tmp_path, monkeypatch, outcome, reason):
    monkeypatch.setattr(subprocess, "run", _fake_pg_dump(outcome))
    with pytest.raises(db_backup.BackupFailed) as failure:
        db_backup.create_backup(URL, 300, str(tmp_path))
    assert str(failure.value) == reason
    assert failure.value.__suppress_context__ or failure.value.__context__ is None   # no chained pg_dump text
    assert _names(tmp_path) == [], "a half-written backup (or its .partial) was left"


def test_a_finished_dump_leaves_the_final_file_only(tmp_path, monkeypatch):
    monkeypatch.setattr(subprocess, "run", _fake_pg_dump("ok"))
    summary = db_backup.create_backup(URL, 300, str(tmp_path))
    [name] = _names(tmp_path)
    assert name.startswith("jobnavigator_") and name.endswith(".sql")
    assert summary == f"Snapshot 0 MB -> {name}"


def test_retention_counts_only_finished_backups(tmp_path, monkeypatch):
    """Six finished backups and another process's dump in progress: the newest five finished ones stay, the
    in-progress `.partial` is neither counted nor touched, and a `.partial` left by a crash is deleted."""
    finished = [f"jobnavigator_2026010{day}_000000.sql" for day in range(1, 7)]
    for name in finished:
        (tmp_path / name).write_text("dump")
    running = tmp_path / "jobnavigator_20250101_000000.sql.4242.partial"   # sorts first if it were counted
    running.write_text("half")
    crashed = tmp_path / "jobnavigator_20250101_000001.sql.99.partial"
    crashed.write_text("half")
    an_hour_ago = time.time() - 3600
    os.utime(crashed, (an_hour_ago, an_hour_ago))

    monkeypatch.setattr(subprocess, "run", _fake_pg_dump("ok"))
    summary = db_backup.create_backup(URL, 300, str(tmp_path))

    kept = [p for p in _names(tmp_path) if p.endswith(".sql")]
    assert len(kept) == db_backup.KEEP == 5
    assert finished[:2] == [n for n in finished if n not in kept], "the two oldest finished backups go"
    assert running.exists(), "another process's dump in progress was deleted"
    assert not crashed.exists(), "a crash's leftover .partial was kept"
    assert db_backup.final_backups(str(tmp_path)) == [str(tmp_path / n) for n in kept]
    assert summary.endswith(" - 2 old pruned")


# ── Both callers record the fixed reason ─────────────────────────────────────

@pytest.mark.asyncio
async def test_the_scheduled_backup_records_a_timeout_as_failed_without_the_host(test_db, tmp_path, monkeypatch,
                                                                                caplog):
    import backend.scheduler as sched
    from backend.models.db import JobRun

    monkeypatch.setattr(db_backup, "BACKUP_DIR", str(tmp_path))
    monkeypatch.setattr(subprocess, "run", _fake_pg_dump("timeout"))
    await sched.run_db_backup()

    test_db.expire_all()
    [row] = test_db.query(JobRun).filter(JobRun.job_type == "db_backup").all()
    assert (row.status, row.error) == ("failed", "pg_dump timed out")
    assert _names(tmp_path) == []
    assert not any(secret in caplog.text for secret in HOST_AND_USER)


@pytest.mark.asyncio
async def test_the_manual_backup_fails_with_the_fixed_reason(tmp_path, monkeypatch):
    import backend.main as main_mod

    captured = []
    monkeypatch.setattr(main_mod, "launch_background", lambda _kind, work, **_kw: captured.append(work) or "run-1")
    monkeypatch.setattr(db_backup, "BACKUP_DIR", str(tmp_path))
    monkeypatch.setattr(subprocess, "run", _fake_pg_dump("timeout"))
    await main_mod.trigger_db_backup()
    with pytest.raises(db_backup.BackupFailed, match="^pg_dump timed out$"):   # what launch_background stores
        await captured[0]()
    assert _names(tmp_path) == []
