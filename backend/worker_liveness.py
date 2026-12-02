"""The worker's liveness (production layer step 5, docs/team/uzair.md): a file its event loop keeps fresh, and a
watchdog that restarts a frozen worker.

- **The file.** The scheduler's `worker_alive` job (backend/scheduler.py, every 30 s) calls `tick()`, which writes the
  time to `WORKER_ALIVE_FILE` (default /tmp/benchq-worker-alive) atomically: a temporary file, then `os.replace`, so
  a reader never sees half a number. The job runs on the event loop, so a fresh file proves the loop turns, not only
  that the process exists. Docker's health check reads it with `python -m backend.scripts.worker_alive`.
- **A stale file can't fake health.** `backend/worker.py` deletes it before anything else at its start (a restart keeps
  the container's /tmp), and writes it once the scheduler runs.
- **The watchdog.** A thread of its own: no tick for `WATCHDOG_SECONDS` and it logs an error and ends the process
  (`os._exit(1)`), so Docker's `restart: unless-stopped` starts a new one (start_worker.sh `exec`s, so the worker is the
  container's PID 1). A health check alone only marks the container unhealthy; nothing restarts it.

Standard library only: the health check imports this, and must open no database and load no app.
"""
import logging
import os
import threading
import time

ENV_FILE = "WORKER_ALIVE_FILE"
DEFAULT_FILE = "/tmp/benchq-worker-alive"
TICK_SECONDS = 30
# Ten minutes without a tick: well past any job that could hold the loop by mistake (the backup's pg_dump runs on a
# thread and is cut at 5 minutes, backend/scheduler.py BACKUP_TIMEOUT_SECONDS), and still short enough that a stuck
# worker doesn't sit out a whole evening's inbox sync.
WATCHDOG_SECONDS = 600
WATCHDOG_CHECK_SECONDS = 30

logger = logging.getLogger("jobnavigator.worker")

# When the loop last ticked (time.monotonic); the watchdog's thread reads it. None until the worker starts.
_last_tick: float | None = None


def alive_file() -> str:
    return os.environ.get(ENV_FILE) or DEFAULT_FILE


def write_alive(path: str | None = None, now: float | None = None) -> None:
    """Write the time (seconds since the epoch) to the file, atomically."""
    path = path or alive_file()
    stamp = time.time() if now is None else now
    temporary = f"{path}.{os.getpid()}.tmp"
    with open(temporary, "w", encoding="ascii") as handle:
        handle.write(f"{stamp:.3f}\n")
    os.replace(temporary, path)


def remove_alive(path: str | None = None) -> None:
    try:
        os.remove(path or alive_file())
    except FileNotFoundError:
        pass


def state(max_age: float, path: str | None = None, now: float | None = None) -> str:
    """"fresh", "stale" or "missing". A file that can't be read as a time is stale."""
    path = path or alive_file()
    try:
        with open(path, encoding="ascii") as handle:
            stamp = float(handle.read().strip())
    except FileNotFoundError:
        return "missing"
    except (OSError, ValueError):
        return "stale"
    current = time.time() if now is None else now
    return "fresh" if current - stamp <= max_age else "stale"


def tick(clock=time.monotonic) -> None:
    """The loop turned: tell the watchdog and refresh the file."""
    global _last_tick
    _last_tick = clock()
    write_alive()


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
