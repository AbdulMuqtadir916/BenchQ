"""Liveness and readiness (production layer step 5, docs/team/uzair.md): `GET /health` and `GET /ready`.

`GET /health` says the process answers: no database, no lock, no thread. It answers while the pool is drained, and
an outside uptime monitor polls it through the website's proxy. It also names the baked build commit and the
deployment mode (`validation` or `serving`, backend/deployment.py): the deployer (operations/deployer/deploy.py) and the
release's compatibility test confirm through it that the exact release is the one answering.

`GET /ready` says this copy can serve: the database answers and its schema is the one this code was built for, or the
one revision a deployer's compatibility record allows this exact image (backend/schema_compatibility.py, the same rule
as the start-up check). The container's readiness check (`python -m backend.scripts.check_ready --role api`, Docker's
health check) reads it on the server itself, in validation mode too; it is public, like every probe,
and is not proxied by the website (it is not under /api and not in next.config.ts). 503 `NOT_READY` with
`Retry-After: 5` when not ready; the body never says why. The reason goes to the log, once each time it changes
(ready to not ready, one reason to another, back to ready), never once per probe.

How the check stays cheap and bounded:
- One query, `SELECT version_num FROM alembic_version`, on its own engine (`db_schema.probe_engine()`: no pool, 2 s to
  connect, 1 s per statement, 0.5 s per lock), never the app's pool or `SessionLocal`, so a drained pool can't make
  it hang and a probe never takes a connection a user needs.
- On its own one-thread executor, not the default one: job search's scrapers fill that under load
  (`asyncio.to_thread`), and a probe queued behind them would read as a dead server.
- 3 s at most (`asyncio.wait_for`); a probe that took longer is "timeout".
- One probe at a time, and its answer reused for 2 s: twenty polls at once run one query.
- The head revision is read from the migration files once (`init()`, from the lifespan), never per probe.
"""
import asyncio
import logging
import threading
import time
import weakref
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

from fastapi import APIRouter, Request
from sqlalchemy import text

from backend import db_schema, schema_compatibility
from backend.build_info import build_commit
from backend.deployment import validation_mode
from backend.problem import NOT_READY, problem_response

logger = logging.getLogger("jobnavigator.health")

router = APIRouter(tags=["system"])

PROBE_TIMEOUT_SECONDS = 3.0
REUSE_SECONDS = 2.0
RETRY_AFTER_SECONDS = "5"
NOT_READY_DETAIL = "BenchQ isn't ready yet. Try again shortly."
VERSION_QUERY = "SELECT version_num FROM alembic_version"

# The probe's own thread: never the loop's default executor (see the module's docstring).
_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="benchq-ready")
_clock = time.monotonic


@dataclass(frozen=True)
class _Revisions:
    head: str
    known: frozenset[str]


@dataclass(frozen=True)
class _Result:
    at: float
    reason: str | None          # None: ready


_revisions: _Revisions | None = None
_revisions_lock = threading.Lock()
_engine = None
_engine_lock = threading.Lock()
_last: _Result | None = None
_UNKNOWN = object()
# The reason last logged (None: ready); `_UNKNOWN` until the first probe. A line is written only when it changes.
_logged = _UNKNOWN
# asyncio.Lock binds to the loop it first waits on; the tests run each client on its own loop, so one per loop.
_locks: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock]" = weakref.WeakKeyDictionary()


def init() -> None:
    """Read the head revision and the known ones from the migration files, once (the API's lifespan calls it)."""
    global _revisions
    with _revisions_lock:
        if _revisions is None:
            _revisions = _Revisions(db_schema.head_revision(), db_schema.known_revisions())


def reset() -> None:
    """Forget the last answer and the logged state (tests)."""
    global _last, _logged
    _last, _logged = None, _UNKNOWN


def _probe_engine():
    global _engine
    with _engine_lock:
        if _engine is None:
            _engine = db_schema.probe_engine()
        return _engine


def _versions() -> list[str]:
    """The database's `alembic_version` rows. Runs on the probe's thread."""
    with _probe_engine().connect() as conn:
        return [row[0] for row in conn.execute(text(VERSION_QUERY))]


def _check() -> str | None:
    """None when the schema is at this code's head; else why not, in words that carry no value (revision ids only)."""
    init()
    current = _versions()
    if current == [_revisions.head]:
        return None
    # A tested rollback: the deployer's record allows this exact image on this one revision (read only on this path).
    if len(current) == 1 and schema_compatibility.permits_schema(_revisions.head, current[0]):
        return None
    at = ", ".join(sorted(current)) or "no revision"
    if not current or set(current) <= _revisions.known:
        return f"schema behind (at {at}, head {_revisions.head})"
    return f"schema ahead (at {at}, head {_revisions.head})"


def _describe(exc: BaseException) -> str:
    """An error as its type and SQLSTATE: never `str(exc)`, whose connect errors name the host and the user."""
    orig = getattr(exc, "orig", None)
    pgcode = getattr(orig, "pgcode", None) or getattr(exc, "pgcode", None)
    return f"{type(exc).__name__} {pgcode}" if pgcode else type(exc).__name__


def _lock() -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    lock = _locks.get(loop)
    if lock is None:
        lock = _locks[loop] = asyncio.Lock()
    return lock


_STALE = object()


def _fresh():
    """The last answer's reason while it is young enough to reuse, or `_STALE`."""
    last = _last
    if last is not None and _clock() - last.at < REUSE_SECONDS:
        return last.reason
    return _STALE


async def _probe() -> str | None:
    loop = asyncio.get_running_loop()
    try:
        return await asyncio.wait_for(loop.run_in_executor(_executor, _check), PROBE_TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        return "timeout"
    except Exception as exc:  # noqa: BLE001 - any failure is "not ready"; only its type and SQLSTATE are kept
        return _describe(exc)


def _record(reason: str | None) -> None:
    """Keep the answer; log it only when it differs from the last one logged (a new reason is a new line)."""
    global _last, _logged
    _last = _Result(_clock(), reason)
    if reason == _logged:
        return
    if reason is not None:
        logger.warning("Not ready: %s", reason)
    elif _logged is not _UNKNOWN:
        logger.info("Ready again")
    _logged = reason


async def readiness() -> str | None:
    """None when this copy can serve, else the reason (for the log only)."""
    reused = _fresh()
    if reused is not _STALE:
        return reused
    async with _lock():
        reused = _fresh()                      # another poll probed while this one waited
        if reused is not _STALE:
            return reused
        reason = await _probe()
        _record(reason)
        return reason


@router.get("/health", summary="Liveness: the process answers")
async def health():
    """No database, no lock: the one answer that comes while everything else is stuck. `commit` and `mode` are for the
    deployer's identity check (see the module's docstring)."""
    return {"status": "ok", "commit": build_commit(), "mode": "validation" if validation_mode() else "serving"}


@router.get("/ready", summary="Readiness: this copy can serve")
async def ready(request: Request):
    """200 when the database answers at this code's schema; 503 `NOT_READY` otherwise, with no reason in the body."""
    if await readiness() is None:
        return {"status": "ready"}
    return problem_response(503, NOT_READY_DETAIL, NOT_READY, headers={"Retry-After": RETRY_AFTER_SECONDS},
                            request=request)
