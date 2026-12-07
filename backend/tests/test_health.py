"""Liveness and readiness (backend/health.py; production layer step 5, docs/team/uzair.md).

`GET /health`: the process answers, no database. `GET /ready`: the database answers at this code's schema, checked on
the probe's own engine and thread, bounded, single-flight, and never saying why in the body. /health with the pool
drained is test_r4_pool.py's `test_health_needs_no_database`.
"""
import asyncio
import inspect
import pathlib
import threading
import time

import pytest
from sqlalchemy.exc import OperationalError

from backend import db_schema, health, problem
from backend.tests.problem_support import MEMBERS, assert_problem

PLANTED_IN_DSN = "planted-pw-91c4"
PLANTED_HOST = "planted-host-7d2e"
COMPOSE = pathlib.Path(__file__).resolve().parents[2] / "docker-compose.yml"


@pytest.fixture(autouse=True)
def _fresh_probe():
    """Each test starts with no reused answer and no logged state, and leaves none behind."""
    health.reset()
    yield
    health.reset()


def _head() -> str:
    health.init()
    return health._revisions.head


def _not_ready(r, where="GET /ready") -> dict:
    assert r.status_code == 503, r.text
    body = assert_problem(r, where)
    assert (body["code"], body["detail"]) == (problem.NOT_READY, health.NOT_READY_DETAIL)
    assert body.keys() == MEMBERS, f"the body says more than not ready: {body}"
    assert r.headers["retry-after"] == "5"
    return body


# ── /health ──────────────────────────────────────────────────────────────────

def test_health_says_ok_with_the_deployments_identity_and_runs_on_the_loop(anonymous_client):
    """`commit` and `mode` are the deployer's identity check (backend/deployment.py); no service name, no version."""
    r = anonymous_client.get("/health")
    assert r.status_code == 200
    from backend.build_info import build_commit
    assert r.json() == {"status": "ok", "commit": build_commit(), "mode": "serving"}
    assert inspect.iscoroutinefunction(health.health), "a sync route waits for a thread; liveness must not"


def test_health_and_ready_answer_in_validation_mode(anonymous_client, monkeypatch):
    """The deployment gate refuses every other route while validating; the readiness check needs /ready too."""
    monkeypatch.setenv("BENCHQ_VALIDATION_MODE", "true")
    assert anonymous_client.get("/health").json()["mode"] == "validation"
    r = anonymous_client.get("/ready")
    assert r.status_code == 200, r.text
    assert anonymous_client.get("/api/auth/me").status_code == 503


def test_ready_accepts_the_one_revision_a_compatibility_record_allows(anonymous_client, monkeypatch):
    """A tested rollback: the start-up check lets this image run on the newer revision (backend/schema_compatibility.py)
    and /ready says so too, or the rolled-back copy never turns healthy."""
    from backend import schema_compatibility
    monkeypatch.setattr(health, "_versions", lambda: ["f" * 12])
    allowed = []
    monkeypatch.setattr(schema_compatibility, "permits_schema",
                        lambda head, current: allowed.append((head, current)) or True)
    assert anonymous_client.get("/ready").status_code == 200
    assert allowed == [(_head(), "f" * 12)]
    health.reset()
    monkeypatch.setattr(schema_compatibility, "permits_schema", lambda head, current: False)
    _not_ready(anonymous_client.get("/ready"))


# ── /ready ───────────────────────────────────────────────────────────────────

def test_ready_when_the_schema_is_at_head(anonymous_client):
    r = anonymous_client.get("/ready")
    assert r.status_code == 200, r.text
    assert r.json() == {"status": "ready"}


def test_not_ready_when_the_database_refuses(anonymous_client, monkeypatch):
    def refused():
        raise OperationalError(health.VERSION_QUERY, None, Exception("connection refused"))

    monkeypatch.setattr(health, "_versions", refused)
    _not_ready(anonymous_client.get("/ready"))


@pytest.mark.parametrize("where", ["behind", "ahead", "empty"])
def test_not_ready_when_the_schema_is_not_this_codes(anonymous_client, monkeypatch, log, where):
    head = _head()
    older = sorted(health._revisions.known - {head})[0]
    rows = {"behind": [older], "ahead": ["9999_from_a_newer_deploy"], "empty": []}[where]
    monkeypatch.setattr(health, "_versions", lambda: rows)
    _not_ready(anonymous_client.get("/ready"))
    expected = "schema ahead" if where == "ahead" else "schema behind"
    assert f"Not ready: {expected}" in log.getvalue()
    assert f"head {head}" in log.getvalue()


def test_ready_is_bounded_when_the_probe_hangs(anonymous_client, monkeypatch, log):
    release = threading.Event()
    monkeypatch.setattr(health, "_versions", lambda: release.wait(30) and [])
    try:
        started = time.monotonic()
        r = anonymous_client.get("/ready")
        took = time.monotonic() - started
    finally:
        release.set()
    _not_ready(r)
    assert took < health.PROBE_TIMEOUT_SECONDS + 0.5, f"/ready took {took:.1f} s"
    assert "Not ready: timeout" in log.getvalue()


@pytest.mark.asyncio
async def test_ready_answers_with_the_default_executor_full():
    """Job search's scrapers fill the loop's default executor under load; the probe has its own thread."""
    loop = asyncio.get_running_loop()
    release = threading.Event()
    blockers = [loop.run_in_executor(None, release.wait, 30) for _ in range(64)]
    try:
        with pytest.raises(asyncio.TimeoutError):        # measured, not assumed: the default executor is full
            await asyncio.wait_for(loop.run_in_executor(None, lambda: None), 0.3)
        assert await asyncio.wait_for(health.readiness(), health.PROBE_TIMEOUT_SECONDS + 0.5) is None
    finally:
        release.set()
        await asyncio.gather(*blockers)


def test_ready_never_uses_the_apps_pool(anonymous_client, monkeypatch):
    import backend.models.db as db_mod

    def app_pool(*_args, **_kwargs):
        raise AssertionError("the readiness probe used the app's pool")

    monkeypatch.setattr(db_mod, "SessionLocal", app_pool)
    monkeypatch.setattr(db_mod.engine, "connect", app_pool)
    monkeypatch.setattr(db_mod.engine, "raw_connection", app_pool)
    r = anonymous_client.get("/ready")
    assert r.status_code == 200, r.text


@pytest.mark.asyncio
async def test_twenty_polls_at_once_run_one_probe(monkeypatch):
    head, calls = _head(), []

    def slow():
        calls.append(1)
        time.sleep(0.2)
        return [head]

    monkeypatch.setattr(health, "_versions", slow)
    results = await asyncio.gather(*(health.readiness() for _ in range(20)))
    assert results == [None] * 20
    assert len(calls) == 1


@pytest.mark.asyncio
async def test_an_answer_is_reused_for_two_seconds_then_probed_again(monkeypatch):
    head, calls, now = _head(), [], [100.0]
    monkeypatch.setattr(health, "_clock", lambda: now[0])
    monkeypatch.setattr(health, "_versions", lambda: calls.append(1) or [head])
    await health.readiness()
    now[0] += health.REUSE_SECONDS - 0.1
    await health.readiness()
    assert len(calls) == 1
    now[0] += 0.2
    await health.readiness()
    assert len(calls) == 2


def test_a_connect_error_reaches_neither_the_body_nor_the_log(anonymous_client, monkeypatch, log):
    """psycopg2's connect errors name the host and the user; only the error's type and SQLSTATE are kept."""
    def leaky():
        raise OperationalError(health.VERSION_QUERY, None, Exception(
            f'connection to server at "{PLANTED_HOST}" failed: password={PLANTED_IN_DSN} for user "{PLANTED_HOST}"'))

    monkeypatch.setattr(health, "_versions", leaky)
    r = anonymous_client.get("/ready")
    _not_ready(r)
    for planted in (PLANTED_IN_DSN, PLANTED_HOST):
        assert planted not in r.text
        assert planted not in log.getvalue()
    assert "Not ready: OperationalError" in log.getvalue()
    assert "Traceback" not in log.getvalue()


def test_a_query_error_is_logged_with_its_sqlstate():
    class Orig(Exception):
        pgcode = "57014"

    assert health._describe(OperationalError(health.VERSION_QUERY, None, Orig("canceled"))) == "OperationalError 57014"


def test_the_log_says_when_the_state_changes_not_every_probe(anonymous_client, monkeypatch, log):
    head, down = _head(), [True]

    def versions():
        if down[0]:
            raise OperationalError(health.VERSION_QUERY, None, Exception("down"))
        return [head]

    monkeypatch.setattr(health, "_versions", versions)
    monkeypatch.setattr(health, "REUSE_SECONDS", 0)
    assert [anonymous_client.get("/ready").status_code for _ in range(2)] == [503, 503]
    down[0] = False
    assert [anonymous_client.get("/ready").status_code for _ in range(2)] == [200, 200]
    lines = log.getvalue().splitlines()
    warnings = [line for line in lines if "Not ready:" in line]
    recoveries = [line for line in lines if "Ready again" in line]
    assert len(warnings) == 1 and "WARNING" in warnings[0], lines
    assert len(recoveries) == 1 and "INFO" in recoveries[0], lines


def test_a_new_reason_is_a_new_line_but_a_repeat_is_not(anonymous_client, monkeypatch, log):
    head, reasons = _head(), iter(["down", "down", "behind", "behind", "up"])
    older = sorted(health._revisions.known - {head})[0]

    def versions():
        step = next(reasons)
        if step == "down":
            raise OperationalError(health.VERSION_QUERY, None, Exception("down"))
        return [older] if step == "behind" else [head]

    monkeypatch.setattr(health, "_versions", versions)
    monkeypatch.setattr(health, "REUSE_SECONDS", 0)
    assert [anonymous_client.get("/ready").status_code for _ in range(5)] == [503, 503, 503, 503, 200]
    lines = [line for line in log.getvalue().splitlines() if "Not ready:" in line or "Ready again" in line]
    assert len(lines) == 3, lines
    assert "Not ready: OperationalError" in lines[0] and "Not ready: schema behind" in lines[1]
    assert "Ready again" in lines[2]


def test_the_head_is_read_once_not_per_probe(anonymous_client, monkeypatch):
    _head()
    monkeypatch.setattr(db_schema, "head_revision", lambda: pytest.fail("the head was read again"))
    monkeypatch.setattr(health, "REUSE_SECONDS", 0)
    assert [anonymous_client.get("/ready").status_code for _ in range(3)] == [200, 200, 200]


# ── The probe engine, shared with the start-up check ─────────────────────────

def _recorded_engines(monkeypatch) -> list[dict]:
    real, seen = db_schema.create_engine, []

    def record(url, **kwargs):
        seen.append(kwargs)
        return real(url, **kwargs)

    monkeypatch.setattr(db_schema, "create_engine", record)
    return seen


def test_the_start_up_schema_check_cannot_hang_on_an_unreachable_database(monkeypatch):
    seen = _recorded_engines(monkeypatch)
    db_schema.check_schema_at_head()                  # the test database is at head
    assert len(seen) == 1
    kwargs = seen[0]
    assert kwargs["connect_args"]["connect_timeout"] == db_schema.PROBE_CONNECT_TIMEOUT_SECONDS
    assert kwargs["poolclass"] is db_schema.pool.NullPool


def test_the_probe_engine_has_no_pool_hides_values_and_short_limits(monkeypatch):
    seen = _recorded_engines(monkeypatch)
    db_schema.probe_engine()
    kwargs = seen[0]
    assert kwargs["poolclass"] is db_schema.pool.NullPool and kwargs["hide_parameters"] is True
    assert kwargs["connect_args"] == {"connect_timeout": 2,
                                      "options": "-c statement_timeout=1000 -c lock_timeout=500",
                                      "keepalives": 1, "keepalives_idle": 2, "keepalives_interval": 1,
                                      "keepalives_count": 2, "tcp_user_timeout": 3000}


def test_the_probe_engine_connects_with_its_limits():
    """libpq takes every parameter above (an unknown one fails the connect): one real probe against the test database."""
    engine = db_schema.probe_engine()
    try:
        with engine.connect() as conn:
            assert conn.exec_driver_sql("SHOW statement_timeout").scalar() == "1s"
            assert conn.exec_driver_sql("SHOW lock_timeout").scalar() == "500ms"
    finally:
        engine.dispose()


def test_the_migration_connects_with_a_timeout_but_no_statement_limit(monkeypatch):
    """It runs first in the start scripts, before the timed check: an unreachable database must not hang it."""
    from alembic import command
    seen = _recorded_engines(monkeypatch)
    monkeypatch.setattr(command, "upgrade", lambda *_a, **_k: None)
    db_schema.upgrade_database()
    assert seen[0]["connect_args"] == {"connect_timeout": db_schema.UPGRADE_CONNECT_TIMEOUT_SECONDS}


def test_every_connection_the_real_upgrade_opens_has_the_connect_timeout():
    """The real path, Alembic and backend/migrations/env.py included (nothing mocked): every connect carries the 5 s
    timeout. env.py's own engine has none, so the upgrade must run on the lock's connection, not open another (review
    on #179: the timeouts were [5, 5, 5, None]). The test database is at head, so the upgrade changes nothing."""
    from sqlalchemy import event, text
    from sqlalchemy.engine import Engine

    timeouts = []

    def record(dialect, conn_rec, cargs, cparams):
        timeouts.append(cparams.get("connect_timeout"))

    event.listen(Engine, "do_connect", record)
    try:
        db_schema.upgrade_database()
    finally:
        event.remove(Engine, "do_connect", record)
    assert timeouts == [db_schema.UPGRADE_CONNECT_TIMEOUT_SECONDS], timeouts

    # The lock was released and nothing was left uncommitted: another session takes the lock and sees head.
    engine = db_schema.probe_engine()
    try:
        with engine.connect() as conn:
            assert conn.execute(text("SELECT pg_try_advisory_lock(:k)"), {"k": db_schema._ADVISORY_LOCK_KEY}).scalar()
            conn.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": db_schema._ADVISORY_LOCK_KEY})
        assert db_schema.current_revision(engine) == db_schema.head_revision()
    finally:
        engine.dispose()


# ── The deployment's checks (docker-compose.yml) ─────────────────────────────

def _service(text: str, name: str) -> str:
    lines, block, inside = text.splitlines(), [], False
    for line in lines:
        if line.startswith("  ") and not line.startswith("   ") and line.strip().endswith(":"):
            inside = line.strip() == f"{name}:"
            continue
        if inside:
            block.append(line)
    return "\n".join(block)


@pytest.mark.skipif(not COMPOSE.exists(), reason="docker-compose.yml is not mounted in the backend container (only "
                                                    "./backend is); CI has the whole checkout")
def test_compose_checks_each_service_once_with_the_readiness_check():
    """One check per service (backend/scripts/check_ready.py: the API's reads /ready; the worker's reads its heartbeat
    file), the same as operations/compose.production.yml."""
    text = COMPOSE.read_text(encoding="utf-8")
    for name in ("backend", "worker"):
        block = _service(text, name)
        assert block.count("healthcheck:") == 1, f"{name}: one healthcheck"
        assert f'test: ["CMD", "python", "-m", "backend.scripts.check_ready", "--role", "{"api" if name == "backend" else "worker"}"]' in block
