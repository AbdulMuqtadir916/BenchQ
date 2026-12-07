"""Deployment prerequisites against the disposable test DB: fail closed; no validation writes."""
import asyncio
import json
import os
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event

from backend import deployment, schema_compatibility
from backend.scripts import start_runtime


@pytest.fixture(autouse=True)
def clean_controls(monkeypatch):
    for name in ("BENCHQ_VALIDATION_MODE", "BENCHQ_MIGRATION_OWNER", "BENCHQ_SCHEMA_COMPATIBILITY_FILE",
                 "BENCHQ_IMAGE_DIGEST"):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def proof(monkeypatch, tmp_path):
    if os.geteuid() != 0:
        pytest.skip("Trusted proof integration requires root-owned metadata; use the Docker test command")
    from backend import db_schema
    from backend import build_info
    target = db_schema.head_revision()
    record = {"version": 1, "image_digest": "sha256:" + "b" * 64, "image_commit": "a" * 40,
              "image_schema_revision": "previous_revision", "database_revision": target,
              "evidence_digest": "sha256:" + "c" * 64}
    path = tmp_path / "compatibility.json"
    path.write_text(json.dumps(record))
    path.chmod(0o600)
    monkeypatch.setenv("BENCHQ_SCHEMA_COMPATIBILITY_FILE", str(path))
    monkeypatch.setenv("BENCHQ_IMAGE_DIGEST", record["image_digest"])
    monkeypatch.setenv("BENCHQ_MIGRATION_OWNER", "deployer")
    baked = tmp_path / "build-sha"
    baked.write_text("a" * 40)
    monkeypatch.setattr(build_info, "BUILD_FILE", baked)
    monkeypatch.setattr(db_schema, "head_revision", lambda: "previous_revision")
    return path, record


def test_revision_mismatch_requires_exact_proof_and_does_not_change_schema(proof):
    from backend import db_schema
    from backend.models.db import engine
    path, record = proof
    before = db_schema.current_revision(engine)
    db_schema.check_schema_at_head()
    assert db_schema.current_revision(engine) == before
    path.unlink()
    with pytest.raises(RuntimeError, match="Database schema"):
        db_schema.check_schema_at_head()
    assert before == record["database_revision"]


@pytest.mark.parametrize("field,value", [
    ("image_digest", "sha256:" + "d" * 64), ("image_commit", "e" * 40),
    ("image_schema_revision", "different_image_head"), ("database_revision", "untested_revision"),
    ("evidence_digest", ""), ("version", 2), ("version", True),
])
def test_different_pair_or_missing_evidence_is_refused(proof, field, value):
    from backend import db_schema
    path, record = proof
    record[field] = value
    path.write_text(json.dumps(record))
    with pytest.raises(RuntimeError, match="Database schema"):
        db_schema.check_schema_at_head()


def test_readable_or_symlinked_proof_and_unknown_image_are_refused(proof, monkeypatch):
    from backend import db_schema
    path, _ = proof
    path.chmod(0o644)
    with pytest.raises(RuntimeError):
        db_schema.check_schema_at_head()
    path.chmod(0o600)
    alias = path.with_name("alias.json")
    alias.symlink_to(path)
    monkeypatch.setenv("BENCHQ_SCHEMA_COMPATIBILITY_FILE", str(alias))
    with pytest.raises(RuntimeError):
        db_schema.check_schema_at_head()
    monkeypatch.setenv("BENCHQ_SCHEMA_COMPATIBILITY_FILE", str(path))
    monkeypatch.setattr(schema_compatibility, "build_commit", lambda: "unknown")
    with pytest.raises(RuntimeError):
        db_schema.check_schema_at_head()


def test_strict_head_is_the_default(monkeypatch):
    from backend import db_schema
    db_schema.check_schema_at_head()
    monkeypatch.setattr(db_schema, "head_revision", lambda: "unknown_future_revision")
    with pytest.raises(RuntimeError, match="Database schema"):
        db_schema.check_schema_at_head()


def test_validation_api_can_start_only_with_exact_revision_authorization(proof, monkeypatch):
    import backend.main as main
    monkeypatch.setenv("BENCHQ_VALIDATION_MODE", "true")
    with TestClient(main.app) as client:
        response = client.get("/health")
        assert response.status_code == 200
        assert response.json()["commit"] == "a" * 40
        assert response.json()["mode"] == "validation"
    path, _ = proof
    path.unlink()
    with pytest.raises(RuntimeError, match="Database schema"):
        with TestClient(main.app):
            pass


@pytest.mark.asyncio
async def test_validation_worker_accepts_the_same_exact_revision_authorization(proof, monkeypatch, tmp_path):
    from backend import worker
    monkeypatch.setenv("BENCHQ_VALIDATION_MODE", "true")
    monkeypatch.setattr(deployment, "WORKER_STATE", tmp_path / "state.json")
    stop = asyncio.Event()
    stop.set()
    await worker.run(stop)
    path, _ = proof
    path.unlink()
    with pytest.raises(RuntimeError, match="Database schema"):
        await worker.run(stop)


def test_validation_api_performs_no_business_writes_or_background_work(monkeypatch):
    import backend.main as main
    from backend.models.db import engine
    from backend.analyzer import llm_cost
    monkeypatch.setenv("BENCHQ_VALIDATION_MODE", "true")
    no_work = Mock(side_effect=AssertionError("business startup during validation"))
    monkeypatch.setattr(main, "run_seeds", no_work)
    monkeypatch.setattr(main, "start_heartbeat", no_work)
    prices = AsyncMock(side_effect=AssertionError("provider call during validation"))
    monkeypatch.setattr(llm_cost, "refresh_openrouter_prices", prices)
    statements = []

    def record(_conn, _cursor, statement, *_args):
        statements.append(statement.lstrip().split()[0].upper())

    event.listen(engine, "before_cursor_execute", record)
    try:
        with TestClient(main.app) as client:
            health = client.get("/health")
            assert health.status_code == 200
            assert health.json()["mode"] == "validation"
            assert "commit" in health.json()
            for method, path in (("GET", "/api/auth/me"), ("POST", "/api/auth/sign-in"), ("GET", "/")):
                response = client.request(method, path)
                assert response.status_code == 503
                assert response.json()["code"] == "UNAVAILABLE"
                assert response.headers["retry-after"] == "60"
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert not {"INSERT", "UPDATE", "DELETE", "ALTER", "CREATE", "DROP", "TRUNCATE"}.intersection(statements)
    no_work.assert_not_called()
    prices.assert_not_called()


@pytest.mark.asyncio
async def test_worker_validation_is_live_without_scheduler_or_heartbeat(monkeypatch, tmp_path):
    from backend import worker, job_monitor, scheduler
    from backend.analyzer import llm_cost
    monkeypatch.setenv("BENCHQ_VALIDATION_MODE", "true")
    monkeypatch.setattr(deployment, "WORKER_STATE", tmp_path / "worker.json")
    no_work = Mock(side_effect=AssertionError("business work during validation"))
    monkeypatch.setattr(scheduler, "configure_scheduler", no_work)
    monkeypatch.setattr(scheduler.scheduler, "start", no_work)
    monkeypatch.setattr(job_monitor, "start_heartbeat", no_work)
    prices = AsyncMock(side_effect=AssertionError("provider call during validation"))
    monkeypatch.setattr(llm_cost, "refresh_openrouter_prices", prices)
    write = deployment.write_worker_state
    observed = []

    def observe():
        write()
        deployment.check_worker_state()
        observed.append(json.loads(deployment.WORKER_STATE.read_text())["mode"])

    monkeypatch.setattr(deployment, "write_worker_state", observe)
    stop = asyncio.Event()
    stop.set()
    await worker.run(stop)
    assert observed == ["validation"]
    assert not deployment.WORKER_STATE.exists()
    no_work.assert_not_called()
    prices.assert_not_called()


def test_stale_worker_state_is_not_ready(monkeypatch, tmp_path):
    monkeypatch.setattr(deployment, "WORKER_STATE", tmp_path / "worker.json")
    deployment.write_worker_state()
    deployment.check_worker_state()
    state = json.loads(deployment.WORKER_STATE.read_text())
    state["updated_at"] -= 60
    deployment.WORKER_STATE.write_text(json.dumps(state))
    with pytest.raises(RuntimeError, match="stale"):
        deployment.check_worker_state()


@pytest.mark.parametrize("role", ["api", "worker"])
@pytest.mark.parametrize("owner,validating,migrates", [
    ("startup", "false", True), ("startup", "true", False),
    ("deployer", "false", False), ("deployer", "true", False),
])
def test_runtime_checks_before_migration_and_executes_one_process(monkeypatch, role, owner, validating, migrates):
    from backend.scripts import db_upgrade
    events = []
    monkeypatch.setenv("BENCHQ_MIGRATION_OWNER", owner)
    monkeypatch.setenv("BENCHQ_VALIDATION_MODE", validating)
    monkeypatch.setattr(start_runtime.startup_checks, "require_config", lambda r: events.append("config:" + r))
    monkeypatch.setattr(db_upgrade, "main", lambda: events.append("migrate"))
    def execute(_path, command):
        if role == "api":
            assert command[command.index("--workers") + 1] == "1"
        events.append("exec")

    monkeypatch.setattr(start_runtime.os, "execv", execute)
    assert start_runtime.main(["--role", role]) == 0
    assert events == ["config:" + role] + (["migrate"] if migrates else []) + ["exec"]


def test_migration_failure_never_executes_app(monkeypatch, caplog):
    from backend.logging_setup import format_exception
    from backend.scripts import db_upgrade
    monkeypatch.setattr(start_runtime, "configure_logging", lambda: None)
    monkeypatch.setattr(start_runtime.startup_checks, "require_config", lambda _: None)
    monkeypatch.setattr(db_upgrade, "main", Mock(side_effect=RuntimeError("planted migration failure")))
    execute = Mock()
    monkeypatch.setattr(start_runtime.os, "execv", execute)
    assert start_runtime.main(["--role", "api"]) == 1
    execute.assert_not_called()
    # The reason must reach the log: it is where the developer reads how to fix the database.
    failure = next(r for r in caplog.records if r.name == start_runtime.__name__)
    assert "planted migration failure" in format_exception(failure.exc_info[1])


@pytest.mark.parametrize("error,shown,hidden", [
    (RuntimeError("Worker state is stale"), "Worker state is stale", None),
    (ValueError("planted-private-value"), "ValueError", "planted-private-value"),
])
def test_readiness_reports_its_own_reason_only(monkeypatch, capsys, error, shown, hidden):
    from backend.scripts import check_ready
    monkeypatch.setattr(check_ready, "check", Mock(side_effect=error))
    assert check_ready.main(["--role", "worker"]) == 1
    printed = capsys.readouterr().err
    assert shown in printed
    assert hidden is None or hidden not in printed


def test_mistyped_controls_fail_without_echoing_values(monkeypatch, capsys):
    from backend.scripts import db_upgrade
    monkeypatch.setattr(start_runtime.startup_checks, "require_config", lambda _: None)
    execute, upgrade = Mock(), Mock()
    monkeypatch.setattr(start_runtime.os, "execv", execute)
    monkeypatch.setattr(db_upgrade, "main", upgrade)
    monkeypatch.setenv("BENCHQ_VALIDATION_MODE", "planted-private-value")
    assert start_runtime.main(["--role", "worker"]) == 1
    assert "planted-private-value" not in capsys.readouterr().err
    execute.assert_not_called()
    upgrade.assert_not_called()


def test_empty_controls_mean_the_defaults(monkeypatch):
    monkeypatch.setenv("BENCHQ_VALIDATION_MODE", "")
    monkeypatch.setenv("BENCHQ_MIGRATION_OWNER", "")
    assert deployment.validation_mode() is False
    assert deployment.migration_owner() == "startup"


def test_compatibility_record_cannot_run_startup_migrations(monkeypatch):
    from backend.scripts import db_upgrade
    monkeypatch.setattr(start_runtime.startup_checks, "require_config", lambda _: None)
    monkeypatch.setenv("BENCHQ_SCHEMA_COMPATIBILITY_FILE", "/run/benchq/schema-compatibility.json")
    upgrade = Mock()
    monkeypatch.setattr(db_upgrade, "main", upgrade)
    execute = Mock()
    monkeypatch.setattr(start_runtime.os, "execv", execute)
    assert start_runtime.main(["--role", "api"]) == 1
    upgrade.assert_not_called()
    execute.assert_not_called()


def test_baked_identity_cannot_be_replaced_by_environment(monkeypatch, tmp_path):
    from backend import build_info
    path = tmp_path / "build-sha"
    monkeypatch.setattr(build_info, "BUILD_FILE", path)
    monkeypatch.setenv("BUILD_SHA", "f" * 40)
    assert build_info.build_commit() == "unknown"
    path.write_text("a" * 40)
    assert build_info.build_commit() == "a" * 40
    path.write_text("malformed-build-identity")
    with pytest.raises(RuntimeError):
        build_info.build_commit()


def test_production_readiness_refuses_unknown_build_before_opening_database(monkeypatch):
    from backend import config
    from backend.models import db
    from backend.scripts import check_ready
    monkeypatch.setattr(check_ready.startup_checks, "require_config", lambda _: None)
    monkeypatch.setattr(config, "IS_PRODUCTION", True)
    monkeypatch.setattr(check_ready, "build_commit", lambda: "unknown")
    connect = Mock(side_effect=AssertionError("opened DB before build identity check"))
    monkeypatch.setattr(db.engine, "connect", connect)
    with pytest.raises(RuntimeError, match="baked commit"):
        check_ready.check("api")
    connect.assert_not_called()


def test_api_readiness_reads_ready_then_rejects_wrong_live_identity(monkeypatch):
    """The API's database and schema readiness is its own GET /ready (backend/health.py, bounded, honouring the
    compatibility record); this check opens no connection of its own, then confirms /health's commit and mode."""
    import io
    from urllib.error import HTTPError
    from backend import config, db_schema
    from backend.models import db
    from backend.scripts import check_ready
    monkeypatch.setattr(check_ready.startup_checks, "require_config", lambda _: None)
    monkeypatch.setattr(config, "IS_PRODUCTION", False)
    monkeypatch.setattr(check_ready, "build_commit", lambda: "a" * 40)
    no_db = Mock(side_effect=AssertionError("the API's readiness is /ready, not a connection of its own"))
    monkeypatch.setattr(db.engine, "connect", no_db)
    monkeypatch.setattr(db_schema, "check_schema_at_head", no_db)
    health = {"status": "ok", "commit": "a" * 40, "mode": "serving"}
    asked = []
    ready = {"status": 200}

    def answer(url, **_kw):
        asked.append(url.rsplit("/", 1)[-1])
        if url.endswith("/ready") and ready["status"] != 200:
            raise HTTPError(url, ready["status"], "Service Unavailable", {}, io.BytesIO(b"{}"))
        return io.StringIO(json.dumps(health if url.endswith("/health") else {"status": "ready"}))

    monkeypatch.setattr(check_ready, "urlopen", answer)
    check_ready.check("api")
    assert asked == ["ready", "health"]
    health["commit"] = "b" * 40
    with pytest.raises(RuntimeError, match="identity"):
        check_ready.check("api")
    health["commit"] = "a" * 40
    ready["status"] = 503
    with pytest.raises(RuntimeError, match="not ready"):
        check_ready.check("api")
    no_db.assert_not_called()


def test_worker_readiness_uses_read_only_connection_schema_and_fresh_state(monkeypatch):
    from unittest.mock import MagicMock
    from backend import config, db_schema
    from backend.models import db
    from backend.scripts import check_ready
    monkeypatch.setattr(check_ready.startup_checks, "require_config", lambda _: None)
    monkeypatch.setattr(config, "IS_PRODUCTION", False)
    schema = Mock()
    monkeypatch.setattr(db_schema, "check_schema_at_head", schema)
    connection = MagicMock()
    connection.__enter__.return_value = connection
    monkeypatch.setattr(db.engine, "connect", lambda: connection)
    state = Mock()
    monkeypatch.setattr(check_ready, "check_worker_state", state)
    check_ready.check("worker")
    assert [str(call.args[0]) for call in connection.execute.call_args_list] == ["SET TRANSACTION READ ONLY", "SELECT 1"]
    schema.assert_called_once_with()
    state.assert_called_once_with()


@pytest.mark.asyncio
async def test_worker_stops_while_the_price_fetch_is_still_waiting(monkeypatch, tmp_path):
    from backend import worker
    from backend.analyzer import llm_cost
    monkeypatch.setattr(deployment, "WORKER_STATE", tmp_path / "state.json")
    stop = asyncio.Event()
    events = []
    monkeypatch.setattr(worker, "start", lambda: events.append("start"))
    monkeypatch.setattr(worker, "stop", lambda: events.append("stop"))

    async def never_answers(**_kwargs):
        stop.set()  # the stop signal arrives mid-fetch
        try:
            await asyncio.Event().wait()
        finally:
            events.append("fetch cancelled")

    monkeypatch.setattr(llm_cost, "refresh_openrouter_prices", never_answers)
    await asyncio.wait_for(worker.run(stop), timeout=5)
    assert events == ["start", "stop", "fetch cancelled"]


def test_worker_startup_failure_stops_a_started_business_heartbeat(monkeypatch, tmp_path):
    from backend import worker, job_monitor, scheduler
    monkeypatch.setattr(deployment, "WORKER_STATE", tmp_path / "state.json")
    stopped = Mock()
    monkeypatch.setattr(job_monitor, "start_heartbeat", lambda: stopped)
    monkeypatch.setattr(scheduler, "configure_scheduler", Mock(side_effect=RuntimeError("planted schedule failure")))
    with pytest.raises(RuntimeError, match="schedule"):
        asyncio.run(worker.run())
    stopped.assert_called_once_with()
    assert not deployment.WORKER_STATE.exists()
