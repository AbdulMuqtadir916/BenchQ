"""The worker's liveness (backend/worker_liveness.py; production layer step 5, docs/team/uzair.md).

The scheduler's `worker_alive` job keeps a file fresh from the event loop; `python -m backend.scripts.worker_alive` is
Docker's check of it; a watchdog ends a worker whose loop stopped. And the jobs that used to block the loop (the
backup's pg_dump, the two legacy clean-ups' ORM work) run on a thread.
"""
import ast
import asyncio
import inspect
import os
import pathlib
import subprocess
import sys
import threading
import time

import pytest
from apscheduler.schedulers.asyncio import AsyncIOScheduler

from backend import worker_liveness as liveness
from backend.models.db import Setting
from backend.scripts import worker_alive

BACKEND = pathlib.Path(__file__).resolve().parents[1]


@pytest.fixture
def alive_file(tmp_path, monkeypatch):
    path = tmp_path / "benchq-worker-alive"
    monkeypatch.setenv(liveness.ENV_FILE, str(path))
    monkeypatch.setattr(liveness, "_last_tick", None)
    return path


@pytest.fixture
def fresh_scheduler(monkeypatch):
    import backend.scheduler as sched
    fresh = AsyncIOScheduler()
    monkeypatch.setattr(sched, "scheduler", fresh)
    monkeypatch.setattr(sched, "_applied_schedule", None)
    return fresh


# ── The tick is always scheduled ────────────────────────────────────────────

def _alive_job(scheduler):
    import backend.scheduler as sched
    job = scheduler.get_job(sched.WORKER_ALIVE_JOB_ID)
    assert job is not None, "the worker_alive job is not scheduled"
    return job


def test_the_schedule_always_has_the_tick(test_db, fresh_scheduler):
    import backend.scheduler as sched
    sched.configure_scheduler()
    job = _alive_job(fresh_scheduler)
    assert inspect.iscoroutinefunction(job.func), "the tick must run on the event loop to prove it turns"
    assert job.trigger.interval.total_seconds() == liveness.TICK_SECONDS
    assert (job.max_instances, job.coalesce) == (1, True)
    assert job.misfire_grace_time >= 60


def test_a_reload_keeps_the_tick(test_db, fresh_scheduler):
    """reload_schedule_if_changed reconfigures with remove_all_jobs(): the tick is re-added with the rest."""
    import backend.scheduler as sched
    sched.configure_scheduler()
    test_db.add(Setting(key="backup_cron", value="0 4 * * *"))
    test_db.commit()
    assert sched.reload_schedule_if_changed() is True
    _alive_job(fresh_scheduler)


@pytest.mark.asyncio
async def test_the_tick_writes_the_file_and_tells_the_watchdog(alive_file):
    import backend.scheduler as sched
    await sched.worker_alive()
    assert liveness.state(60) == "fresh"
    assert liveness.last_tick() is not None


# ── The file ─────────────────────────────────────────────────────────────────

def test_the_file_is_written_atomically(alive_file, monkeypatch):
    alive_file.write_text("1.0\n")
    replaced = []
    real_replace = os.replace

    def record(src, dst):
        replaced.append((str(src), str(dst)))
        real_replace(src, dst)

    monkeypatch.setattr(liveness.os, "replace", record)
    liveness.write_alive(now=1234.5)
    assert alive_file.read_text() == "1234.500\n"
    [(temporary, final)] = replaced
    assert final == str(alive_file) and temporary != final
    assert sorted(p.name for p in alive_file.parent.iterdir()) == [alive_file.name], "a temporary file was left"


@pytest.mark.parametrize("case, written, expected", [
    ("fresh", 1000.0 - 119, "fresh"),
    ("stale", 1000.0 - 121, "stale"),
    ("missing", None, "missing"),
    ("garbage", "not a time", "stale"),
])
def test_the_check_reads_fresh_stale_and_missing(alive_file, case, written, expected):
    if isinstance(written, float):
        liveness.write_alive(now=written)
    elif written is not None:
        alive_file.write_text(written)
    assert liveness.state(120, now=1000.0) == expected


@pytest.mark.parametrize("case, age, code, word", [("fresh", 5, 0, "fresh"), ("stale", 500, 1, "stale"),
                                                    ("missing", None, 1, "missing")])
def test_the_health_check_exits_0_only_when_fresh(alive_file, capsys, case, age, code, word):
    if age is not None:
        liveness.write_alive(now=time.time() - age)
    assert worker_alive.main(["--max-age", "120"]) == code
    assert capsys.readouterr().out == f"{word}\n"


def test_the_health_check_runs_as_docker_runs_it(alive_file):
    """`python -m backend.scripts.worker_alive --max-age 120`, in its own process: the exit code Docker reads."""
    env = {**os.environ, liveness.ENV_FILE: str(alive_file), "PYTHONPATH": str(BACKEND.parent)}
    command = [sys.executable, "-m", "backend.scripts.worker_alive", "--max-age", "120"]
    missing = subprocess.run(command, env=env, cwd=BACKEND.parent, capture_output=True, text=True, timeout=30)
    assert (missing.returncode, missing.stdout) == (1, "missing\n")
    liveness.write_alive()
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


def test_the_health_check_loads_no_app_and_no_database():
    """It runs every 30 s and must work with the database down: the standard library and the liveness module only.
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

    liveness.write_alive()
    seen = []

    def config_check(_role):
        seen.append(alive_file.exists())
        raise RuntimeError("stop the start here")

    monkeypatch.setattr(startup_checks, "require_config", config_check)
    with pytest.raises(RuntimeError, match="stop the start here"):
        worker.start()
    assert seen == [False]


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
    caught by its timeout before the watchdog kills a healthy backup), and Docker's max age outlasts a tick."""
    from backend import scheduler
    assert liveness.WATCHDOG_SECONDS > scheduler.BACKUP_TIMEOUT_SECONDS
    assert 120 > 2 * liveness.TICK_SECONDS                       # docker-compose.yml --max-age 120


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
async def test_the_backup_does_not_block_the_loop(test_db, monkeypatch):
    import backend.scheduler as sched

    def slow_pg_dump(*_args, **kwargs):
        assert kwargs["timeout"] == sched.BACKUP_TIMEOUT_SECONDS
        time.sleep(0.5)
        return subprocess.CompletedProcess([], 1, "", "failed on purpose")

    monkeypatch.setattr(subprocess, "run", slow_pg_dump)
    monkeypatch.setattr(os, "makedirs", lambda *_a, **_k: None)
    ticks = await _ticks_while(sched.run_db_backup())
    assert ticks >= 10, f"the loop ticked {ticks} times in 0.5 s of pg_dump"


@pytest.mark.asyncio
async def test_the_apis_manual_backup_does_not_block_the_loop(monkeypatch):
    """POST /api/db/backup runs pg_dump in the API process: on the loop it froze every request for the backup's
    minutes (main.py `trigger_db_backup`)."""
    import backend.main as main_mod
    import backend.scheduler as sched

    def slow_pg_dump(*_args, **kwargs):
        assert kwargs["timeout"] == sched.BACKUP_TIMEOUT_SECONDS
        time.sleep(0.5)
        return subprocess.CompletedProcess([], 1, "", "failed on purpose")

    captured = []
    monkeypatch.setattr(main_mod, "launch_background", lambda _kind, work, **_kw: captured.append(work) or "run-1")
    monkeypatch.setattr(subprocess, "run", slow_pg_dump)
    monkeypatch.setattr(os, "makedirs", lambda *_a, **_k: None)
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
