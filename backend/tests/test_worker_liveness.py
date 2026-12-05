"""The worker's liveness (backend/worker_liveness.py; production layer step 5, docs/team/uzair.md).

One heartbeat: backend/worker.py `run()` writes the worker's state file (backend/deployment.py) from the event loop
and tells the watchdog; `python -m backend.scripts.worker_alive` reads the file's age with no database (Docker's check
is the fuller `check_ready --role worker`, test_deployment_controls.py); a watchdog ends a worker whose loop stopped.
And the jobs that used to block the loop (the backup's pg_dump, the two legacy clean-ups' ORM work) run on a thread.
"""
import ast
import asyncio
import json
import os
import pathlib
import subprocess
import sys
import threading
import time

import pytest

from backend import deployment
from backend import worker_liveness as liveness
from backend.scripts import worker_alive

BACKEND = pathlib.Path(__file__).resolve().parents[1]


@pytest.fixture
def alive_file(monkeypatch):
    """The test's own heartbeat file (conftest.py points both modules at it)."""
    monkeypatch.setattr(liveness, "_last_tick", None)
    return deployment.WORKER_STATE


def _write(path, updated_at):
    path.write_text(json.dumps({"pid": os.getpid(), "updated_at": updated_at, "commit": "unknown",
                                "mode": "serving"}))


# ── One heartbeat ────────────────────────────────────────────────────────────

def test_the_scheduler_has_no_second_liveness_job():
    """The worker's beat is run()'s loop (it runs in validation mode too, with no scheduler); the scheduler adds no
    liveness job of its own, so there is one heartbeat."""
    import backend.scheduler as sched
    assert not hasattr(sched, "worker_alive") and not hasattr(sched, "WORKER_ALIVE_JOB_ID")


def test_both_readers_read_the_same_file():
    assert str(deployment.WORKER_STATE) == liveness.DEFAULT_FILE


def test_the_heartbeat_is_written_atomically(alive_file, monkeypatch):
    _write(alive_file, 1.0)
    replaced = []
    real_replace = os.replace

    def record(src, dst):
        replaced.append((str(src), str(dst)))
        real_replace(src, dst)

    monkeypatch.setattr(deployment.os, "replace", record)
    deployment.write_worker_state()
    assert liveness.state(60) == "fresh"
    [(temporary, final)] = replaced
    assert final == str(alive_file) and temporary != final
    assert sorted(p.name for p in alive_file.parent.iterdir()) == [alive_file.name], "a temporary file was left"


@pytest.mark.parametrize("case, written, expected", [
    ("fresh", 1000.0 - 119, "fresh"),
    ("stale", 1000.0 - 121, "stale"),
    ("missing", None, "missing"),
    ("garbage", "not json", "stale"),
    ("no time", "{}", "stale"),
])
def test_the_check_reads_fresh_stale_and_missing(alive_file, case, written, expected):
    if isinstance(written, float):
        _write(alive_file, written)
    elif written is not None:
        alive_file.write_text(written)
    assert liveness.state(120, now=1000.0) == expected


@pytest.mark.parametrize("case, age, code, word", [("fresh", 5, 0, "fresh"), ("stale", 500, 1, "stale"),
                                                    ("missing", None, 1, "missing")])
def test_the_database_free_check_exits_0_only_when_fresh(alive_file, capsys, case, age, code, word):
    if age is not None:
        _write(alive_file, time.time() - age)
    assert worker_alive.main(["--max-age", "120"]) == code
    assert capsys.readouterr().out == f"{word}\n"


def test_the_database_free_check_runs_in_its_own_process(alive_file):
    """`python -m backend.scripts.worker_alive --max-age 120 --file ...`, in its own process: the exit code a caller
    reads."""
    env = {**os.environ, "PYTHONPATH": str(BACKEND.parent)}
    command = [sys.executable, "-m", "backend.scripts.worker_alive", "--max-age", "120", "--file", str(alive_file)]
    missing = subprocess.run(command, env=env, cwd=BACKEND.parent, capture_output=True, text=True, timeout=30)
    assert (missing.returncode, missing.stdout) == (1, "missing\n")
    _write(alive_file, time.time())
    fresh = subprocess.run(command, env=env, cwd=BACKEND.parent, capture_output=True, text=True, timeout=30)
    assert (fresh.returncode, fresh.stdout) == (0, "fresh\n")


def _imports(path: pathlib.Path) -> set[str]:
    found = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            found |= {alias.name for alias in node.names}
        elif isinstance(node, ast.ImportFrom):
            found |= {f"{node.module}.{alias.name}" if node.module == "backend" else node.module
                      for alias in node.names}
    return found


def test_the_database_free_check_loads_no_app_and_no_database():
    """It must work with the database down: the standard library and the liveness module only.
    `backend/__init__.py` and `backend/scripts/__init__.py` stay empty, so importing the package loads nothing."""
    allowed = {"backend.worker_liveness"}
    for path in (BACKEND / "scripts" / "worker_alive.py", BACKEND / "worker_liveness.py"):
        outside = {name for name in _imports(path)
                   if name not in allowed and name.split(".")[0] not in sys.stdlib_module_names}
        assert not outside, f"{path.name} imports {sorted(outside)}"
    for init in (BACKEND / "__init__.py", BACKEND / "scripts" / "__init__.py"):
        assert init.read_text(encoding="utf-8").strip() == "", f"{init} must stay empty"


def test_the_worker_deletes_a_stale_file_before_anything_else(alive_file, monkeypatch):
    """A file from before a crash would read as healthy while the new start hangs on the database."""
    from backend import startup_checks, worker

    _write(alive_file, time.time())
    seen = []

    def config_check(_role):
        seen.append(alive_file.exists())
        raise RuntimeError("stop the start here")

    monkeypatch.setattr(startup_checks, "require_config", config_check)
    with pytest.raises(RuntimeError, match="stop the start here"):
        asyncio.run(worker.run(asyncio.Event()))
    assert seen == [False]


def test_the_start_script_deletes_the_heartbeat_file_first():
    """Under `set -e`, and before the config check and the migration, which run before the worker process
    (start_worker.sh)."""
    lines = [line for line in (BACKEND / "scripts" / "start_worker.sh").read_text(encoding="utf-8").splitlines()
             if line.strip() and not line.startswith("#")]
    # worker_liveness.DEFAULT_FILE (conftest redirects it)
    assert lines[:2] == ["set -e", "rm -f /tmp/benchq-worker-state.json"]
    assert lines[2].startswith("python -m backend.scripts.check_config")


# ── The watchdog ─────────────────────────────────────────────────────────────

class _Clock:
    def __init__(self, now=1000.0):
        self.now = now

    def __call__(self):
        return self.now


def test_the_watchdog_ends_a_worker_whose_loop_stopped(monkeypatch):
    clock, stalls = _Clock(), []
    dog = liveness.Watchdog(clock=clock, on_stall=stalls.append)
    monkeypatch.setattr(liveness, "_last_tick", clock.now)
    clock.now += liveness.WATCHDOG_SECONDS - 1
    assert dog.check() is False and stalls == []
    monkeypatch.setattr(liveness, "_last_tick", clock.now)          # a tick: the count starts again
    clock.now += liveness.WATCHDOG_SECONDS - 1
    assert dog.check() is False
    clock.now += 2
    assert dog.check() is True
    assert stalls and stalls[0] > liveness.WATCHDOG_SECONDS


def test_the_watchdog_counts_from_its_start_before_the_first_tick(monkeypatch):
    clock, stalls = _Clock(), []
    monkeypatch.setattr(liveness, "_last_tick", None)
    dog = liveness.Watchdog(clock=clock, on_stall=stalls.append)
    clock.now += liveness.WATCHDOG_SECONDS + 1
    assert dog.check() is True and stalls


def test_the_watchdog_thread_fires_and_stops(monkeypatch):
    monkeypatch.setattr(liveness, "_last_tick", None)
    fired = threading.Event()
    stop = liveness.Watchdog(threshold=0.05, interval=0.01, on_stall=lambda _s: fired.set()).start()
    try:
        assert fired.wait(2), "the watchdog never fired"
    finally:
        stop()


def test_the_default_stall_exits_the_process_with_1(monkeypatch, caplog):
    exits = []
    monkeypatch.setattr(liveness.os, "_exit", exits.append)
    liveness._exit_process(700)
    assert exits == [1]
    assert "silent for 700 s" in caplog.text


def test_the_numbers_fit_together():
    """The watchdog outlasts the backup's own limit (pg_dump is on a thread now, but a regression would still be
    caught by its timeout before the watchdog kills a healthy backup), and the readiness check's 30 s freshness
    (backend/deployment.py `check_worker_state`) outlasts several beats."""
    from backend import scheduler
    assert liveness.WATCHDOG_SECONDS > scheduler.BACKUP_TIMEOUT_SECONDS
    assert 30 > 2 * liveness.TICK_SECONDS


# ── Blocking work is off the loop ────────────────────────────────────────────

async def _ticks_while(coro, every=0.02) -> int:
    ticks, done = 0, asyncio.Event()

    async def count():
        nonlocal ticks
        while not done.is_set():
            ticks += 1
            await asyncio.sleep(every)

    counter = asyncio.create_task(count())
    try:
        await coro
    finally:
        done.set()
        await counter
    return ticks


@pytest.mark.asyncio
async def test_the_backup_does_not_block_the_loop(test_db, monkeypatch, tmp_path):
    import backend.scheduler as sched
    from backend import db_backup

    def slow_pg_dump(*_args, **kwargs):
        assert kwargs["timeout"] == sched.BACKUP_TIMEOUT_SECONDS
        time.sleep(0.5)
        return subprocess.CompletedProcess([], 1, "", "failed on purpose")

    monkeypatch.setattr(subprocess, "run", slow_pg_dump)
    monkeypatch.setattr(db_backup, "BACKUP_DIR", str(tmp_path))
    ticks = await _ticks_while(sched.run_db_backup())
    assert ticks >= 10, f"the loop ticked {ticks} times in 0.5 s of pg_dump"


@pytest.mark.asyncio
async def test_the_apis_manual_backup_does_not_block_the_loop(monkeypatch, tmp_path):
    """POST /api/db/backup runs pg_dump in the API process: on the loop it froze every request for the backup's
    minutes (main.py `trigger_db_backup`)."""
    import backend.main as main_mod
    import backend.scheduler as sched
    from backend import db_backup

    def slow_pg_dump(*_args, **kwargs):
        assert kwargs["timeout"] == sched.BACKUP_TIMEOUT_SECONDS
        time.sleep(0.5)
        return subprocess.CompletedProcess([], 1, "", "failed on purpose")

    captured = []
    monkeypatch.setattr(main_mod, "launch_background", lambda _kind, work, **_kw: captured.append(work) or "run-1")
    monkeypatch.setattr(subprocess, "run", slow_pg_dump)
    monkeypatch.setattr(db_backup, "BACKUP_DIR", str(tmp_path))
    await main_mod.trigger_db_backup()

    async def backup():
        with pytest.raises(RuntimeError, match="pg_dump failed"):
            await captured[0]()

    ticks = await _ticks_while(backup())
    assert ticks >= 10, f"the API's loop ticked {ticks} times in 0.5 s of pg_dump"


@pytest.mark.asyncio
@pytest.mark.parametrize("job, work", [("run_auto_reject", "_auto_reject_stale"),
                                       ("run_job_cleanup_auto", "_delete_old_skipped_jobs")])
async def test_the_legacy_clean_ups_run_their_database_work_on_a_thread(test_db, monkeypatch, job, work):
    import backend.scheduler as sched
    threads = []

    def recorded():
        threads.append(threading.current_thread())
        return "done"

    monkeypatch.setattr(sched, work, recorded)
    await getattr(sched, job)()
    assert threads and threads[0] is not threading.current_thread()
