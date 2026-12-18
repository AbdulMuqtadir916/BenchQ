"""Pytest fixtures for JobNavigator tests."""
import os
import uuid
import pytest
import pytest_asyncio
from unittest.mock import AsyncMock, MagicMock

# The tests run on Postgres (docs/integration/07, F1): `docker compose up -d db-test`. DATABASE_URL is
# forced to the test database before any import creates the engine, and the name must end in _test so a
# test run can never truncate a real database.
TEST_DATABASE_URL = os.getenv(
    "TEST_DATABASE_URL", "postgresql://jobnavigator:password@localhost:5433/jobnavigator_test"
)
if not TEST_DATABASE_URL.split("?")[0].endswith("_test"):
    raise RuntimeError(f"TEST_DATABASE_URL must name a database ending in _test, got {TEST_DATABASE_URL!r}")
os.environ["DATABASE_URL"] = TEST_DATABASE_URL
# A fixed test-only secret for the AI key (backend/ai/secrets.py); never a real one.
os.environ.setdefault("AI_SETTINGS_ENCRYPTION_KEY", "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=")
# Development settings (plain-http cookies, API docs on), as docker-compose runs the app locally. Tests that
# need production behaviour patch backend.config / backend.auth.access themselves.
os.environ["BENCHQ_ENV"] = "development"
# Synthetic Gmail encryption key, never used outside the disposable test environment.
os.environ["CANDIDATE_GMAIL_ENCRYPTION_KEY"] = "MDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA="
os.environ["CANDIDATE_GMAIL_ENABLED"] = "true"
# The Match score's startup pass (backend/match/store.py) stays off: each test owns its rows.
os.environ["MATCH_PASS_ON_START"] = "false"


def pytest_configure(config):
    """Register markers here too — the container runs pytest from /app, where the
    repo's pytest.ini is not mounted."""
    config.addinivalue_line(
        "markers",
        "live: hits the running stack over HTTP (read-only); auto-skips when unreachable",
    )
    config.addinivalue_line("markers", "no_db: verified to run without PostgreSQL")


@pytest.fixture(autouse=True)
def _email_switches_off(monkeypatch):
    """Tests never inherit a developer's backend/.env (load_dotenv): every candidate-email switch starts OFF and a
    test that needs one sets it explicitly (PR 4, T7.4)."""
    from backend import config
    for name in ("CANDIDATE_EMAIL_AUTO_STATUS_ENABLED", "CANDIDATE_EMAIL_AUTOMATION_APPROVED",
                 "CANDIDATE_EMAIL_SETUP_RECOVERY_ENABLED", "CANDIDATE_EMAIL_HISTORICAL_ENABLED"):
        monkeypatch.setattr(config, name, False, raising=False)
    monkeypatch.setattr(config, "CANDIDATE_EMAIL_AUTOMATION_START_AT", "", raising=False)
    yield


@pytest.fixture(autouse=True)
def _worker_state_file(tmp_path, monkeypatch):
    """The worker's heartbeat file (backend/deployment.py WORKER_STATE, read by backend/worker_liveness.py) is a
    test's own: a test never writes or deletes the container's real /tmp/benchq-worker-state.json."""
    from backend import deployment, worker_liveness
    path = tmp_path / "benchq-worker-state.json"
    monkeypatch.setattr(deployment, "WORKER_STATE", path)
    monkeypatch.setattr(worker_liveness, "DEFAULT_FILE", str(path))
    yield


@pytest.fixture(autouse=True)
def _clean_auth_throttle():
    """The sign-in failure counter is process-global by design, so a test that posts wrong passwords
    would otherwise lock out the tests that follow it."""
    from backend.auth import throttle

    throttle.reset()
    yield
    throttle.reset()


@pytest.fixture(scope="session", autouse=True)
def _real_jobspy_model():
    """Import the real `jobspy.model` once, before any test can stand in a fake `jobspy` module.

    Several tests fake `jobspy` by putting a bare module (with `scrape_jobs` only) into `sys.modules`.
    `backend/countries.py` does `from jobspy.model import Country`, which a bare module cannot satisfy, so those
    tests (20 of them, in three files) failed when run on their own or first (KI-001) and passed in a full run
    only because an earlier test had already imported the real submodule. With it already in `sys.modules`
    the result no longer depends on test order."""
    try:
        import jobspy.model  # noqa: F401
    except ImportError:
        pass  # jobspy is not installed: the tests that need it will say so
    yield


@pytest.fixture(autouse=True)
def _restore_jobspy_module():
    """Put `sys.modules["jobspy"]` back after each test: the fakes assign it directly, and used to leave
    the stand-in behind for every test that ran after them."""
    import sys

    before = sys.modules.get("jobspy")
    yield
    if before is None:
        sys.modules.pop("jobspy", None)
    else:
        sys.modules["jobspy"] = before


# ── Anthropic mock fixtures ───────────────────────────────────────────────

@pytest.fixture(autouse=True)
def _no_job_search_network(monkeypatch):
    """No test reaches a real job source (job search PR 1, Q31): the outbound call answers with no jobs unless a test
    sets its own transport (backend/job_search/http.py). A live check is run by hand, never here."""
    import httpx
    from backend.job_search import http as job_search_http
    monkeypatch.setattr(job_search_http, "transport",
                        httpx.MockTransport(lambda request: httpx.Response(200, json={"data": [], "meta": {}})))


@pytest.fixture
def mock_anthropic_response():
    """Factory for a fake anthropic.messages.create response."""
    def _make(text: str = '{"scores":{"CV":75},"best_cv":"CV"}',
              input_tokens: int = 1000,
              output_tokens: int = 50,
              cache_read: int = 0,
              cache_write: int = 0):
        resp = MagicMock()
        resp.content = [MagicMock(type="text", text=text)]
        resp.usage = MagicMock(
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            cache_read_input_tokens=cache_read,
            cache_creation_input_tokens=cache_write,
        )
        return resp
    return _make


@pytest.fixture
def mock_anthropic_client(mock_anthropic_response, monkeypatch):
    """Replace anthropic.AsyncAnthropic with a mock that returns a canned response."""
    client = MagicMock()
    client.messages.create = AsyncMock(return_value=mock_anthropic_response())

    def _fake_ctor(*args, **kwargs):
        return client

    import anthropic
    monkeypatch.setattr(anthropic, "AsyncAnthropic", _fake_ctor)
    return client


# ── DB + TestClient fixtures ─────────────────────────────────────────────

def _refuse_unless_test_database():
    """Stop the run unless the app's engine is on the test database. Forcing DATABASE_URL above only works if nothing
    imported the app first: a wrapper such as `python -c "import backend...; pytest.main(...)"` builds the engine on
    the development database, and every test then empties its tables (2026-11-01). Run the tests with
    `python -m pytest`."""
    from sqlalchemy.engine import make_url
    import backend.config as config_mod
    import backend.models.db as db_mod

    expected = make_url(TEST_DATABASE_URL).database
    in_use = {
        "backend.config.DATABASE_URL": make_url(config_mod.DATABASE_URL).database,
        "backend.models.db.engine": db_mod.engine.url.database,
    }
    wrong = {name: database for name, database in in_use.items() if database != expected}
    if wrong:
        pytest.exit(f"Refusing to run: the tests would empty {wrong}, not the test database {expected!r}. Something "
                    "imported the app before conftest.py; run the tests with `python -m pytest`.", returncode=1)


@pytest.fixture(scope="session")
def _schema():
    """Build the schema once per run, the way production does: `alembic upgrade head` on an empty database."""
    from sqlalchemy import create_engine, text
    from sqlalchemy.pool import NullPool
    from backend.db_schema import upgrade_database

    _refuse_unless_test_database()
    engine = create_engine(TEST_DATABASE_URL, poolclass=NullPool)
    with engine.begin() as conn:
        conn.execute(text("DROP SCHEMA IF EXISTS public CASCADE"))
        conn.execute(text("CREATE SCHEMA public"))
    engine.dispose()
    upgrade_database()
    yield


@pytest.fixture(autouse=True)
def _clean_db(request, monkeypatch):
    """Every test starts from empty tables. Runs for all tests, so one that touches SessionLocal
    without asking for test_db still cannot see another test's rows."""
    if request.node.get_closest_marker("no_db"):
        import psycopg2
        from sqlalchemy import event
        from sqlalchemy.pool import Pool

        def reject_database(*args, **kwargs):
            pytest.fail("A no_db test attempted to connect to PostgreSQL")

        monkeypatch.setattr(psycopg2, "connect", reject_database)
        event.listen(Pool, "checkout", reject_database)
        try:
            yield
        finally:
            event.remove(Pool, "checkout", reject_database)
        return

    request.getfixturevalue("_schema")
    from sqlalchemy import text
    from sqlalchemy.orm import close_all_sessions
    import backend.models.db as db_mod

    def _truncate():
        _refuse_unless_test_database()
        db_mod.engine.dispose()           # drops connections a failed test left mid-transaction
        with db_mod.engine.begin() as conn:
            conn.execute(text("SET LOCAL lock_timeout = '10s'"))
            # activity_logs refuses a TRUNCATE unless the reset names itself for this transaction (0033).
            conn.execute(text("SET LOCAL benchq.activity_logs_demo_reset = 'on'"))
            names = [r[0] for r in conn.execute(text(
                "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'alembic_version'"))]
            conn.execute(text("TRUNCATE " + ", ".join(f'"{n}"' for n in names) + " RESTART IDENTITY CASCADE"))
            conn.execute(text("ALTER SEQUENCE jobs_short_id_seq RESTART"))

    _truncate()
    yield
    close_all_sessions()


@pytest.fixture
def test_db():
    """A session on the Postgres test database (tables are emptied around every test by _clean_db)."""
    import backend.models.db as db_mod

    session = db_mod.SessionLocal()
    try:
        yield session
    finally:
        session.close()


@pytest.fixture
def log():
    """Everything the app's one log handler (backend/logging_setup.py) writes during the test, at INFO, as production
    writes it. Shared by the logging tests: test_logging.py, the canary and the route sweep (docs/team/uzair.md §1, 4a)."""
    import io
    import logging

    import backend.main  # noqa: F401  configures logging, as the running app does
    from backend.logging_setup import installed_handler

    handler = installed_handler()
    assert handler is not None, "backend.main did not configure logging"
    buffer = io.StringIO()
    previous_stream = handler.setStream(buffer)
    root = logging.getLogger()
    previous_level = root.level
    root.setLevel(logging.INFO)
    try:
        yield buffer
    finally:
        handler.setStream(previous_stream)
        root.setLevel(previous_level)


@pytest.fixture
def accounts(test_db):
    """An ACTIVE firm with an OWNER, and a Super Admin, each signed in (tests/auth_support.py)."""
    from backend.tests.auth_support import seed_accounts
    return seed_accounts(test_db)


@pytest.fixture
def api_client(test_db, accounts, monkeypatch):
    """FastAPI TestClient for endpoint tests, signed in: each request carries the session its route's class
    needs (tests/auth_support.py). Stubs the lifespan deps and the scheduler."""
    from fastapi.testclient import TestClient

    # Pre-import backend.main + heavy modules so lazy imports capture bindings before monkeypatches.
    import backend.main  # noqa: F401
    import backend.scraper.sources.linkedin_extension  # noqa: F401

    # Stub the lifespan dependencies so TestClient startup is a no-op.
    import backend.main as main_mod
    monkeypatch.setattr(main_mod, "check_schema_at_head", lambda: None)
    monkeypatch.setattr(main_mod, "run_seeds", lambda: None)
    monkeypatch.setattr(main_mod, "start_heartbeat", lambda: (lambda: None))
    # Prevent the real scheduler from booting.
    import backend.scheduler as sched_mod
    monkeypatch.setattr(sched_mod, "configure_scheduler", lambda: None)
    fake_scheduler = MagicMock()
    fake_scheduler.start = MagicMock()
    fake_scheduler.shutdown = MagicMock()
    monkeypatch.setattr(sched_mod, "scheduler", fake_scheduler)

    # Override get_db so route handlers share the test DB session.
    import backend.models.db as db_mod

    def override_get_db():
        s = db_mod.SessionLocal()
        try:
            yield s
        finally:
            s.close()

    from backend.main import app
    from backend.models.db import get_db
    app.dependency_overrides[get_db] = override_get_db

    from backend.tests.auth_support import send_sessions
    try:
        with TestClient(app) as client:
            send_sessions(client, app, accounts)
            yield client
    finally:
        app.dependency_overrides.pop(get_db, None)


@pytest.fixture
def anonymous_client(api_client):
    """A TestClient with no session, for the auth tests (shares api_client's app setup)."""
    from fastapi.testclient import TestClient
    from backend.main import app
    with TestClient(app) as client:
        yield client


# ── Telegram mock fixture ───────────────────────────────────────

@pytest.fixture
def mock_telegram(monkeypatch):
    """Replace the Telegram notifier's httpx call with a recorder; returns a list of {"url", "json"} dicts."""
    sent = []

    async def fake_post(url, json=None, **kwargs):
        sent.append({"url": url, "json": json})
        resp = MagicMock()
        resp.status_code = 200
        resp.json = MagicMock(return_value={"ok": True})
        resp.raise_for_status = MagicMock()
        return resp

    client = MagicMock()
    client.post = AsyncMock(side_effect=fake_post)
    client.__aenter__ = AsyncMock(return_value=client)
    client.__aexit__ = AsyncMock(return_value=False)

    import httpx
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client)
    return sent


@pytest.fixture
def default_firm(test_db):
    """The Default firm (migration 0003) for tests that write firm-owned rows directly (tests/firm_support.py)."""
    from backend.tests.firm_support import default_firm_id
    firm_id = default_firm_id(test_db)
    test_db.commit()
    return firm_id


@pytest.fixture
def jobs_in_default_firm(default_firm):
    """Every job a test writes is linked to the Default firm in `firm_jobs` (tests/firm_support.py), so it shows
    in the signed-in test user's feed. Jobs are one shared pool and a firm sees the ones linked to it (07 Q37);
    tests about the feed itself shouldn't each have to link their jobs. Tests about linking leave this out."""
    from sqlalchemy import event
    from sqlalchemy.orm import Session as OrmSession

    from backend.models.db import Job
    from backend.models.tenancy import CAPTURED_SOURCES, link_job_to_firm

    def _link(db, _ctx, _instances):
        for job in [o for o in db.new if isinstance(o, Job)]:
            if job.id is None:
                job.id = uuid.uuid4()
            origin = "CAPTURED" if job.source in CAPTURED_SOURCES else "SCRAPED"
            link_job_to_firm(db, default_firm, job.id, origin, search_id=None)

    event.listen(OrmSession, "before_flush", _link)
    yield default_firm
    event.remove(OrmSession, "before_flush", _link)
