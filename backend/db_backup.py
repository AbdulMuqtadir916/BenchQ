"""One database backup (pg_dump), shared by the worker's scheduled run (scheduler.py `run_db_backup`) and the API's
manual one (main.py `trigger_db_backup`).

pg_dump writes to a temporary `<name>.sql.<pid>.partial` beside the final file, and only a dump that exited 0 is
renamed (`os.replace`, atomic in one directory) to `jobnavigator_<timestamp>.sql`. A dump cut at its timeout, one
that failed and one that raised leave nothing behind, so retention, which counts only `jobnavigator_*.sql`, never
keeps a half-written file as a restore candidate. A `.partial` left by a crash is deleted by the next backup.

Synchronous: callers run it on a thread (`asyncio.to_thread`), since pg_dump runs for minutes. A failure raises
`BackupFailed` with a fixed reason only: pg_dump's own error and `TimeoutExpired`'s text name the database's host,
user and command line, and they never reach a log line or `job_runs.error`.
"""
import glob
import logging
import os
import subprocess
import time
from datetime import datetime
from urllib.parse import urlparse

logger = logging.getLogger("jobnavigator.backup")

BACKUP_DIR = "/app/backups"
KEEP = 5
PREFIX = "jobnavigator_"
PARTIAL_SUFFIX = ".partial"


class BackupFailed(RuntimeError):
    """A backup that produced no file. Its message is a fixed reason, safe to log and to store on the run."""


def final_backups(backup_dir: str) -> list[str]:
    """The finished backups, oldest first; a `.partial` is never one of them."""
    return sorted(path for path in glob.glob(os.path.join(backup_dir, f"{PREFIX}*.sql")) if path.endswith(".sql"))


def remove_stale_partials(backup_dir: str, older_than_seconds: float) -> int:
    """Delete the temporary files of dumps that died with their process. Only those older than a dump can run: the
    API and the worker are separate processes, so the other one's dump in progress is left alone."""
    removed = 0
    cutoff = time.time() - older_than_seconds
    for path in glob.glob(os.path.join(backup_dir, f"{PREFIX}*{PARTIAL_SUFFIX}")):
        try:
            if os.path.getmtime(path) < cutoff:
                os.remove(path)
                removed += 1
        except FileNotFoundError:
            pass
    return removed


def _discard(path: str) -> None:
    try:
        os.remove(path)
    except FileNotFoundError:
        pass


def create_backup(database_url: str, timeout_seconds: float, backup_dir: str | None = None) -> str:
    """Dump the database, keep the newest KEEP backups, and return the run's summary. Raises BackupFailed."""
    backup_dir = backup_dir or BACKUP_DIR
    os.makedirs(backup_dir, exist_ok=True)
    # Older than any dump still running (the timeout ends one), with a minute's margin.
    if leftovers := remove_stale_partials(backup_dir, timeout_seconds + 60):
        logger.info("Removed %d unfinished backup file(s) left by an earlier run", leftovers)

    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    final = os.path.join(backup_dir, f"{PREFIX}{timestamp}.sql")
    partial = f"{final}.{os.getpid()}{PARTIAL_SUFFIX}"

    parsed = urlparse(database_url)
    env = os.environ.copy()
    env["PGPASSWORD"] = parsed.password or ""
    command = ["pg_dump", "-h", parsed.hostname or "", "-p", str(parsed.port or 5432),
               "-U", parsed.username or "", "-d", parsed.path.lstrip("/"), "-f", partial]

    # `from None`: the original exception's text (the command line, the host, the user) must not be chained into a
    # traceback that a caller logs.
    try:
        result = subprocess.run(command, env=env, capture_output=True, text=True, timeout=timeout_seconds)
    except subprocess.TimeoutExpired:
        _discard(partial)
        raise BackupFailed("pg_dump timed out") from None
    except Exception:
        _discard(partial)
        raise BackupFailed("pg_dump could not run") from None
    if result.returncode != 0:
        _discard(partial)
        raise BackupFailed(f"pg_dump failed (exit {result.returncode})")
    try:
        os.replace(partial, final)
    except OSError:
        _discard(partial)
        raise BackupFailed("the backup file could not be saved") from None
    logger.info("Database backup created: %s", os.path.basename(final))

    backups = final_backups(backup_dir)
    pruned = 0
    while len(backups) > KEEP:
        oldest = backups.pop(0)
        _discard(oldest)
        pruned += 1
        logger.info("Removed old backup: %s", os.path.basename(oldest))

    size_mb = os.path.getsize(final) / (1024 * 1024)
    summary = f"Snapshot {size_mb:.0f} MB -> {os.path.basename(final)}"
    return summary + (f" - {pruned} old pruned" if pruned else "")
