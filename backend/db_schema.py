"""Schema management: the only way the database schema changes is an Alembic revision.

`upgrade_database()` is called once, before the API process starts (backend/scripts/db_upgrade.py).
`check_schema_at_head()` is called by the API's lifespan and the worker's start: an unknown schema is refused unless a
trusted deployer record authorizes this exact tested image/revision pair (backend/schema_compatibility.py). Local
startup still owns migrations by default. `probe_engine()` is the short-timeout engine it and the readiness probe
(backend/health.py) read the revision with.
"""
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, inspect, pool, text

from backend.config import DATABASE_URL

# Held for the whole upgrade, so two processes starting together cannot both migrate.
_ADVISORY_LOCK_KEY = 7_201_021_001

_ALEMBIC_INI = Path(__file__).resolve().parent / "alembic.ini"


def _config() -> Config:
    return Config(str(_ALEMBIC_INI))


# The probe engine's limits (production layer step 5, docs/team/uzair.md). What each bounds:
# - connect_timeout: opening a connection to an unreachable database (no answer to the SYN) fails in 2 s;
# - statement_timeout, lock_timeout: Postgres cancels a slow query after 1 s, a lock wait after 0.5 s;
# - TCP keepalives and tcp_user_timeout: a connection whose server went silent mid-query (a restart or dropped
#   packets with no reset) is dropped after about 3-4 s, instead of the operating system's 2-hour keepalive. Without
#   them a stalled probe would hold the probe's one thread, so /ready stayed 503 after the database came back and
#   uvicorn's shutdown waited on that thread.
# So a probe's thread is freed within seconds in every case found; the request itself is cut at 3 s (backend/health.py).
PROBE_CONNECT_TIMEOUT_SECONDS = 2
PROBE_STATEMENT_TIMEOUT_MS = 1000
PROBE_LOCK_TIMEOUT_MS = 500
PROBE_KEEPALIVES = {"keepalives": 1, "keepalives_idle": 2, "keepalives_interval": 1, "keepalives_count": 2,
                    "tcp_user_timeout": 3000}
# The migration's connection: only a connect timeout. A migration's statements and the advisory lock (another
# process migrating) may wait as long as they need.
UPGRADE_CONNECT_TIMEOUT_SECONDS = 5


def probe_engine():
    """An engine for one short schema read: no pool (each use opens and closes its own connection, never the app's
    pool), bound values kept out of error text, and the limits above. DATABASE_URL unset builds on a `.invalid` host,
    as backend/models/db.py does; the start-up check refuses to start first."""
    return create_engine(
        DATABASE_URL or "postgresql://database-url-unset.invalid/unset",
        poolclass=pool.NullPool,
        hide_parameters=True,
        connect_args={
            "connect_timeout": PROBE_CONNECT_TIMEOUT_SECONDS,
            "options": f"-c statement_timeout={PROBE_STATEMENT_TIMEOUT_MS} -c lock_timeout={PROBE_LOCK_TIMEOUT_MS}",
            **PROBE_KEEPALIVES,
        },
    )


def head_revision() -> str:
    return ScriptDirectory.from_config(_config()).get_current_head()


def known_revisions() -> frozenset[str]:
    """Every revision this code has: a database at one of them that isn't the head is behind; at any other, ahead."""
    return frozenset(rev.revision for rev in ScriptDirectory.from_config(_config()).walk_revisions())


def current_revision(engine) -> str | None:
    with engine.connect() as conn:
        return MigrationContext.configure(conn).get_current_revision()


def check_schema_at_head() -> None:
    """Require this image's head or a narrowly authorized, tested rollback revision, with the fix in the message. The
    probe engine's limits (above) mean an unreachable or silent database stops the start in seconds instead of hanging
    it."""
    engine = probe_engine()
    try:
        current = current_revision(engine)
    finally:
        engine.dispose()
    head = head_revision()
    from backend.schema_compatibility import permits_schema
    if current != head and not permits_schema(head, current):
        raise RuntimeError(
            f"Database schema is at {current or 'no revision'}, but this code needs {head}. "
            "Local development uses `python -m backend.scripts.db_upgrade`; production must use its reviewed "
            "deployment or recovery procedure."
        )


def upgrade_database() -> None:
    """Bring the database to head. A database with tables but no Alembic history is refused, with the fix. It runs
    first in the start scripts, so its connect timeout is what stops an unreachable database hanging the start.

    Everything runs on the one connection that holds the advisory lock, so there is exactly one connect and it carries
    the timeout: the schema read here and the migration itself (Alembic's "sharing a connection" recipe, through
    `cfg.attributes["connection"]`, read by backend/migrations/env.py)."""
    engine = create_engine(DATABASE_URL, poolclass=pool.NullPool,
                           connect_args={"connect_timeout": UPGRADE_CONNECT_TIMEOUT_SECONDS})
    try:
        with engine.connect() as lock_conn:
            # pg_advisory_lock is session-level: it outlives the commits below and is held until the unlock.
            lock_conn.execute(text("SELECT pg_advisory_lock(:k)"), {"k": _ADVISORY_LOCK_KEY})
            try:
                _upgrade_locked(lock_conn)
            finally:
                lock_conn.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": _ADVISORY_LOCK_KEY})
                lock_conn.commit()
    finally:
        engine.dispose()


# The last commit on main that still stamps a pre-Alembic database (before the legacy schema path was deleted, F6).
LAST_STAMPING_COMMIT = "14ba662"


class UnstampedDatabaseError(RuntimeError):
    """The database has tables but no `alembic_version`: the old startup path built it and it was never stamped."""


def _upgrade_locked(conn) -> None:
    tables = set(inspect(conn).get_table_names())
    # SQLAlchemy 2.x autobegan a transaction for the lock and this read. Alembic treats a connection that is already
    # in a transaction as the caller's and never commits it, so the migration's DDL would be rolled back when the
    # connection closes. Ending it here lets env.py's begin_transaction() open and commit its own.
    conn.commit()
    if "alembic_version" not in tables and tables:
        raise UnstampedDatabaseError(
            "This database has tables but no Alembic history: the old startup path built it and it was never "
            "stamped. The code that stamps it was deleted (docs/integration/07-auth-and-tenancy.md, F6). Either:\n"
            f"  1. keep the data: `git checkout {LAST_STAMPING_COMMIT}`, start the backend once "
            "(`docker compose up -d --build backend`), then come back to this branch; or\n"
            "  2. start empty: `docker compose down -v` (this deletes the database volume), then bring it up again."
        )
    cfg = _config()
    cfg.attributes["connection"] = conn
    command.upgrade(cfg, "head")
