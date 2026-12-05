"""The worker's liveness (production layer step 5, docs/team/uzair.md): a watchdog that restarts a frozen worker, and
a database-free read of the worker's one heartbeat file.

- **One heartbeat.** `backend/worker.py` `run()` beats every `TICK_SECONDS` on the event loop the scheduler's jobs
  share: it writes the process state (backend/deployment.py `write_worker_state`, JSON with `updated_at`, atomically)
  and calls `tick()`. So a fresh file proves the loop turns, not only that the process exists. The container's
  readiness check (`python -m backend.scripts.check_ready --role worker`, Docker's health check) reads the same file
  with the deployment's identity; `python -m backend.scripts.worker_alive` reads only its age, with no database.
- **A stale file can't fake health.** start_worker.sh deletes it before the config check and the migration (a restart
  keeps the container's /tmp), and `run()` deletes it again before it starts and when it stops.
- **The watchdog.** A thread of its own: no tick for `WATCHDOG_SECONDS` and it logs an error and ends the process
  (`os._exit(1)`), so Docker's `restart: unless-stopped` starts a new one (start_worker.sh `exec`s, and so does
  start_runtime.py, so the worker is the container's PID 1). A health check alone only marks the container unhealthy;
  nothing restarts it.

Standard library only: the database-free check imports this, and must open no database and load no app.
"""
import json
import logging
import os
import threading
import time

# The one heartbeat file (backend/deployment.py WORKER_STATE is this path).
DEFAULT_FILE = "/tmp/benchq-worker-state.json"
# The worker's beat (backend/worker.py `run`).
TICK_SECONDS = 5
# Ten minutes without a tick: well past any job that could hold the loop by mistake (the backup's pg_dump runs on a
# thread and is cut at 5 minutes, backend/scheduler.py BACKUP_TIMEOUT_SECONDS), and still short enough that a stuck
# worker doesn't sit out a whole evening's inbox sync.
WATCHDOG_SECONDS = 600
WATCHDOG_CHECK_SECONDS = 30

logger = logging.getLogger("jobnavigator.worker")

# When the loop last ticked (time.monotonic); the watchdog's thread reads it. None until the worker starts.
_last_tick: float | None = None


def state(max_age: float, path: str | None = None, now: float | None = None) -> str:
    """"fresh", "stale" or "missing". A file whose `updated_at` can't be read as a time is stale."""
    path = path or DEFAULT_FILE
    try:
        with open(path, encoding="utf-8") as handle:
            stamp = float(json.load(handle)["updated_at"])
    except FileNotFoundError:
        return "missing"
    except (OSError, ValueError, KeyError, TypeError):
        return "stale"
    current = time.time() if now is None else now
    return "fresh" if 0 <= current - stamp <= max_age else "stale"


def tick(clock=time.monotonic) -> None:
    """The loop turned: tell the watchdog. (`run()` writes the file beside it.)"""
    global _last_tick
    _last_tick = clock()


def last_tick() -> float | None:
    return _last_tick


def _exit_process(silent_for: float) -> None:
    logger.error("Worker event loop silent for %d s (limit %d s); exiting so it is restarted",
                 int(silent_for), WATCHDOG_SECONDS)
    os._exit(1)


class Watchdog:
    """Ends the process when the loop stops ticking. `clock` and `on_stall` are for the tests."""

    def __init__(self, threshold: float = WATCHDOG_SECONDS, clock=time.monotonic, on_stall=_exit_process,
                 interval: float = WATCHDOG_CHECK_SECONDS):
        self.threshold, self.clock, self.on_stall, self.interval = threshold, clock, on_stall, interval
        self.started_at = clock()
        self._stop = threading.Event()

    def check(self) -> bool:
        """True (and `on_stall` called) when the last tick, or the watchdog's start if none, is past the threshold."""
        since = last_tick()
        silent_for = self.clock() - (since if since is not None else self.started_at)
        if silent_for > self.threshold:
            self.on_stall(silent_for)
            return True
        return False

    def _run(self) -> None:
        while not self._stop.wait(self.interval):
            if self.check():
                return

    def start(self):
        """Start the thread; returns the function that stops it."""
        threading.Thread(target=self._run, name="benchq-worker-watchdog", daemon=True).start()
        return self._stop.set
