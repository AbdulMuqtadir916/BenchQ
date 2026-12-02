"""The Super Admin's AI setup (docs/integration/08-ai-presets.md): one encrypted key, approved models, presets, limits,
test runs, the upload limit and the migration of an existing database. No network: the checks are stubbed."""
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import text

from backend.ai import connection, store
from backend.ai.config import ai_config
from backend.ai.connection import OK, UNREACHABLE, Check
from backend.ai.modules import DECIDER_MODEL, PRESET_MODULES
from backend.candidates import upload_limit
from backend.inbox.decider import config_identity
from backend.models.ai_presets import AiModel, AiProvider
from backend.models.candidates import ResumeParse
from backend.models.db import LlmCallLog
from backend.models.tenancy import ActivityEntry
from backend.tests.ai_support import edit_active, set_up_ai
from backend.tests.auth_support import make_user
from backend.tests.test_migration_0002 import scratch_db  # noqa: F401  (the fixture)


@pytest.fixture
def ai(test_db, monkeypatch):
    """The seeded setup, every outside check passing unless a test says otherwise."""
    set_up_ai(test_db)
    state = {"key": OK, "model": OK, "models": []}

    async def check_key(key):
        return state["key"]

    async def check_model(key, module, model, effort="", prompts=None):
        state["models"].append((module.key, model))
        state["prompts"] = prompts
        return state["model"]

    async def live_models():
        return [{"id": "anthropic/claude-sonnet-5", "name": "Claude Sonnet 5"}]

    monkeypatch.setattr(connection, "check_key", check_key)
    monkeypatch.setattr(connection, "check_model", check_model)
    monkeypatch.setattr(connection, "live_models", live_models)
    return state


def _setup(client):
    r = client.get("/api/admin/ai")
    assert r.status_code == 200, r.text
    return r.json()


def _module(setup, key):
    return next(module for module in setup["modules"] if module["key"] == key)


def _body(setup, key="search_titles", name="Second", model=None):
    module = _module(setup, key)
    current = next(preset for preset in module["presets"] if preset["is_active"])["current"]
    return {"module": key, "name": name, "notes": "", "model_id": model or current["model_id"], "effort": "",
            "prompts": current["prompts"]}


def test_the_four_use_cases_start_active_with_their_models(api_client, ai):
    setup = _setup(api_client)
    assert [module["key"] for module in setup["modules"]] == list(PRESET_MODULES)
    active = {module["key"]: [p["current"]["model_id"] for p in module["presets"] if p["is_active"]]
              for module in setup["modules"]}
    assert active["email_classification"] == [DECIDER_MODEL] and active["resume_parse"] == ["openai/gpt-6-luna"]
    assert setup["limits"] == {"resume_tailor": 40, "resume_parse": 10}


def test_the_key_is_encrypted_and_never_comes_back(api_client, test_db, ai):
    r = api_client.put("/api/admin/ai/provider", json={"provider": "openrouter", "api_key": "sk-real-secret-9876"})
    assert r.status_code == 200, r.text
    assert "sk-real-secret" not in r.text and r.json()["provider"]["key_last4"] == "9876"
    test_db.expire_all()
    row = test_db.get(AiProvider, 1)
    assert b"sk-real-secret" not in bytes(row.api_key_encrypted) and store.shared_key(test_db) == "sk-real-secret-9876"
    assert len(ai["models"]) == len(PRESET_MODULES)
    entry = test_db.query(ActivityEntry).filter(ActivityEntry.entity_type == "ai_provider").one()
    assert entry.firm_id is None and "sk-real" not in entry.summary


def test_a_missing_encryption_secret_says_so_and_saves_nothing(api_client, test_db, ai, monkeypatch):
    """NOT_CONFIGURED, so the website shows the cause, not the bare 503's "busy, try again" (Abdul's review on #150)."""
    monkeypatch.setenv("AI_SETTINGS_ENCRYPTION_KEY", "")
    r = api_client.put("/api/admin/ai/provider", json={"provider": "openrouter", "api_key": "sk-new-secret-1234"})
    body = r.json()
    assert (r.status_code, body["code"], body["detail"]) == (503, "NOT_CONFIGURED",
                                                             "The server's AI encryption secret isn't set.")
    monkeypatch.undo()
    test_db.expire_all()
    assert store.shared_key(test_db) == "test-key"


def test_every_use_case_runs_on_the_one_key(test_db, ai):
    assert {ai_config(key, db=test_db).api_key for key in PRESET_MODULES} == {"test-key"}


def test_a_rejected_key_blocks_the_save_and_keeps_the_old_one(api_client, test_db, ai):
    ai["key"] = Check(False, True, "OpenRouter rejected this API key.")
    r = api_client.put("/api/admin/ai/provider", json={"api_key": "sk-bad-key", "force": True})
    assert r.status_code == 422 and "rejected" in r.json()["detail"]
    test_db.expire_all()
    assert store.shared_key(test_db) == "test-key"


def test_an_outage_asks_first_and_can_be_saved_anyway(api_client, test_db, ai):
    ai["key"] = UNREACHABLE
    assert api_client.put("/api/admin/ai/provider", json={"api_key": "sk-new-key"}).status_code == 409
    assert api_client.put("/api/admin/ai/provider", json={"api_key": "sk-new-key", "force": True}).status_code == 200
    test_db.expire_all()
    assert store.shared_key(test_db) == "sk-new-key"


def test_another_provider_is_refused(api_client, ai):
    assert api_client.put("/api/admin/ai/provider", json={"provider": "claude_api"}).status_code == 422


def test_a_model_comes_only_from_openrouters_list(api_client, ai):
    assert api_client.post("/api/admin/ai/models", json={"model_id": "made/up"}).status_code == 422
    r = api_client.post("/api/admin/ai/models", json={"model_id": "anthropic/claude-sonnet-5"})
    assert r.status_code == 201 and "anthropic/claude-sonnet-5" in _module(r.json(), "resume_parse")["model_ids"]
    assert "anthropic/claude-sonnet-5" not in _module(r.json(), "email_classification")["model_ids"]


def test_a_model_in_use_cant_be_removed_and_a_hidden_one_keeps_its_row(api_client, test_db, ai):
    used = test_db.query(AiModel).filter(AiModel.model_id == DECIDER_MODEL).one()
    assert api_client.delete(f"/api/admin/ai/models/{used.id}").status_code == 409
    api_client.post("/api/admin/ai/models", json={"model_id": "anthropic/claude-sonnet-5"})
    free = test_db.query(AiModel).filter(AiModel.model_id == "anthropic/claude-sonnet-5").one()
    r = api_client.delete(f"/api/admin/ai/models/{free.id}")
    assert r.status_code == 200 and "anthropic/claude-sonnet-5" not in _module(r.json(), "resume_parse")["model_ids"]
    test_db.expire_all()
    assert test_db.get(AiModel, free.id).is_hidden


def test_a_preset_needs_an_approved_fitting_model_and_its_placeholders(api_client, ai):
    setup = _setup(api_client)
    assert api_client.post("/api/admin/ai/presets", json=_body(setup, model="not/approved")).status_code == 422
    assert api_client.post("/api/admin/ai/presets", json=_body(setup, "email_classification", model="openai/gpt-6-luna")
                           ).status_code == 422
    body = _body(setup)
    assert api_client.post("/api/admin/ai/presets", json={**body, "prompts": {"prompt": "No role here"}}).status_code == 422
    assert api_client.post("/api/admin/ai/presets", json=body).status_code == 201
    assert api_client.post("/api/admin/ai/presets", json=body).status_code == 409


def test_an_edit_is_a_new_version_and_a_rename_is_not(api_client, ai):
    setup = api_client.post("/api/admin/ai/presets", json=_body(_setup(api_client))).json()
    preset = next(p for p in _module(setup, "search_titles")["presets"] if p["name"] == "Second")
    url = f"/api/admin/ai/presets/{preset['id']}"
    renamed = api_client.patch(url, json={"name": "Renamed"}).json()
    assert next(p for p in _module(renamed, "search_titles")["presets"] if p["id"] == preset["id"])["current"]["version"] == 1
    edited = api_client.patch(url, json={"prompts": {"prompt": "New wording for {target_role}"}}).json()
    assert next(p for p in _module(edited, "search_titles")["presets"] if p["id"] == preset["id"])["current"]["version"] == 2


def test_one_active_preset_and_a_switch_reaches_new_runs(api_client, test_db, ai):
    setup = api_client.post("/api/admin/ai/presets", json=_body(_setup(api_client))).json()
    second = next(p for p in _module(setup, "search_titles")["presets"] if p["name"] == "Second")
    first = next(p for p in _module(setup, "search_titles")["presets"] if p["is_active"])
    assert api_client.post(f"/api/admin/ai/presets/{first['id']}/archive").status_code == 409
    r = api_client.post(f"/api/admin/ai/presets/{second['id']}/activate", json={})
    assert r.status_code == 200
    assert [p["name"] for p in _module(r.json(), "search_titles")["presets"] if p["is_active"]] == ["Second"]
    test_db.expire_all()
    assert str(ai_config("search_titles", db=test_db).preset_id) == second["id"]
    assert api_client.post(f"/api/admin/ai/presets/{first['id']}/archive").status_code == 200
    assert api_client.post(f"/api/admin/ai/presets/{first['id']}/activate", json={}).status_code == 409


def test_an_edit_saved_while_activation_tests_is_never_made_active(api_client, test_db, ai, monkeypatch):
    """Abdul's review on #150: only the version that was tested goes live."""
    from backend.models.ai_presets import AiPreset, AiPresetVersion
    setup = api_client.post("/api/admin/ai/presets", json=_body(_setup(api_client))).json()
    second = next(p for p in _module(setup, "search_titles")["presets"] if p["name"] == "Second")
    passing = connection.check_model

    async def edited_meanwhile(key, module, model, effort="", prompts=None):
        latest = store.latest_version(test_db, uuid.UUID(second["id"]))
        test_db.add(AiPresetVersion(preset_id=latest.preset_id, version=latest.version + 1, model_id=latest.model_id,
                                    effort=latest.effort, prompts={"prompt": "Untested {target_role}"}))
        # As an edit does (0036): the version it saves becomes the one in use.
        test_db.query(AiPreset).filter(AiPreset.id == latest.preset_id).update({"current_version": latest.version + 1})
        test_db.commit()
        return await passing(key, module, model, effort, prompts)

    monkeypatch.setattr(connection, "check_model", edited_meanwhile)
    r = api_client.post(f"/api/admin/ai/presets/{second['id']}/activate", json={})
    assert r.status_code == 409 and "edited while it was being tested" in r.json()["detail"]
    test_db.expire_all()
    assert str(ai_config("search_titles", db=test_db).preset_id) != second["id"]
    monkeypatch.setattr(connection, "check_model", passing)
    assert api_client.post(f"/api/admin/ai/presets/{second['id']}/activate", json={}).status_code == 200


def test_a_rejected_model_cant_be_made_active(api_client, ai):
    setup = api_client.post("/api/admin/ai/presets", json=_body(_setup(api_client))).json()
    second = next(p for p in _module(setup, "search_titles")["presets"] if p["name"] == "Second")
    ai["model"] = Check(False, True, "That model isn't available for this use case.")
    assert api_client.post(f"/api/admin/ai/presets/{second['id']}/activate", json={"force": True}).status_code == 422


def test_the_limits_save_and_apply_without_a_restart(api_client, ai):
    from backend.job_monitor import get_limiter
    assert get_limiter("resume_parse").value == 10
    r = api_client.patch("/api/admin/ai/limits", json={"resume_tailor": 12, "resume_parse": 3})
    assert r.status_code == 200 and r.json()["limits"] == {"resume_tailor": 12, "resume_parse": 3}
    assert (get_limiter("resume_tailor").value, get_limiter("resume_parse").value) == (12, 3)
    assert api_client.patch("/api/admin/ai/limits", json={"resume_tailor": 0, "resume_parse": 3}).status_code == 422
    from backend.job_monitor import reset_limiter
    reset_limiter()


def test_a_test_run_saves_nothing_and_logs_platform_cost(api_client, test_db, ai, monkeypatch):
    calls = []

    async def fake_llm(prompt, system, max_tokens=1200, **kwargs):
        calls.append(prompt)
        return {"text": '{"titles": ["Backend Engineer", "API Engineer"]}', "usage": {"input_tokens": 1, "output_tokens": 1},
                "provider": "openrouter", "model": kwargs["model"]}

    monkeypatch.setattr("backend.ai.test_run.call_llm", fake_llm)
    preset = store.active_preset(test_db, "search_titles")[0]
    r = api_client.post(f"/api/admin/ai/presets/{preset.id}/test-run", json={"target_role": "Java Developer"})
    assert r.status_code == 200 and r.json()["output"]["titles"] == ["Backend Engineer", "API Engineer"]
    assert "Java Developer" in calls[0]
    row = test_db.query(LlmCallLog).filter(LlmCallLog.purpose == "preset_test:search_titles").one()
    assert row.firm_id is None and row.preset_id == preset.id and row.preset_version == 1
    assert api_client.post(f"/api/admin/ai/presets/{preset.id}/test-run", json={}).status_code == 422


def test_a_firm_user_cant_reach_the_ai_setup(anonymous_client, accounts):
    r = anonymous_client.get("/api/admin/ai", headers={"cookie": f"bq_session={accounts.firm_token}"})
    assert r.status_code == 403


def test_the_email_fingerprint_is_the_model_and_prompts_not_the_preset(test_db, ai):
    from dataclasses import replace
    cfg = ai_config("email_classification", db=test_db)
    assert config_identity(cfg) == config_identity(replace(cfg, preset_id=None, preset_version=None))
    edit_active(test_db, "email_classification", model="perplexity/pplx-decider-v2")
    test_db.expire_all()
    assert config_identity(ai_config("email_classification", db=test_db)) != config_identity(cfg)


def test_an_unchanged_setup_keeps_its_pre_preset_fingerprint():
    """CANDIDATE_EMAIL_PURGE_EVALUATION_CONFIG_ID holds hashes made before presets (Abdul's review on #150): the
    formula below is config_identity as it was then, with the preset id and version always None."""
    import hashlib
    import uuid as _uuid
    from backend.ai.config import AiConfig
    from backend.inbox.decider import (CATEGORIES, CATEGORY_VERSION, CONFIDENCE_THRESHOLD, DISAGREEMENT_LIMIT,
                                       INSTRUCTIONS)
    from backend.inbox.decider_request import DEFAULT_QUESTION, DEFAULT_STATE

    def before_presets(provider, model, prompts):
        return hashlib.sha256(repr((provider, model, prompts, None, None,
                                    INSTRUCTIONS, CATEGORIES, CATEGORY_VERSION, CONFIDENCE_THRESHOLD,
                                    DISAGREEMENT_LIMIT, "minimization-2026-11-07.1",
                                    "gmail-auth-2026-11-04.1")).encode()).hexdigest()

    def now(prompts):
        return config_identity(AiConfig(module="email_classification", provider="openrouter", model=DECIDER_MODEL,
                                        api_key="k", effort="", prompts=prompts, preset_id=_uuid.uuid4(),
                                        preset_version=3))

    default = before_presets("openrouter", DECIDER_MODEL, {"instructions": ""})
    assert now({"instructions": ""}) == default                                  # a preset from before the editor
    assert now({"state": DEFAULT_STATE, "question": DEFAULT_QUESTION}) == default  # the editor's default text
    custom = before_presets("openrouter", DECIDER_MODEL, {"instructions": "Be strict."})
    assert now({"instructions": "Be strict."}) == custom


# ── The upload limit ─────────────────────────────────────────────────────────

def _parse(db, accounts, candidate_id, user_id, at):
    db.add(ResumeParse(firm_id=accounts.firm_id, uploaded_by_user_id=user_id, candidate_id=candidate_id,
                       file_name="r.pdf", mime_type="application/pdf", size_bytes=4,
                       content=uuid.uuid4().bytes, parse={}, created_at=at))


def test_five_later_uploads_a_shift_and_the_first_resume_doesnt_count(test_db, accounts):
    from fastapi import HTTPException
    from backend.models.candidates import Candidate
    from backend.models.tenancy import Firm
    firm = test_db.get(Firm, accounts.firm_id)
    manager = make_user(test_db, firm, email="m@acme.test", role="MANAGER")
    candidate = Candidate(firm_id=firm.id, manager_id=manager.id, created_by_user_id=manager.id, work_auth="H1B")
    test_db.add(candidate)
    test_db.flush()
    # A fixed time, 2 hours into the 6:30 PM IST shift: with the real clock, the uploads fell before the shift's start
    # when the test ran in its first half hour, and it failed (CI, 2026-11-30).
    shift_start = datetime(2026, 11, 24, 13, 0, tzinfo=timezone.utc)
    now = shift_start + timedelta(hours=2)
    for minutes in range(6):
        _parse(test_db, accounts, candidate.id, manager.id, now - timedelta(minutes=30 - minutes))
    test_db.flush()
    assert upload_limit.uploads_today(test_db, candidate, now) == 5
    _parse(test_db, accounts, candidate.id, manager.id, shift_start - timedelta(hours=1))
    test_db.flush()
    assert upload_limit.uploads_today(test_db, candidate, now) == 6         # the earlier one is now the first résumé
    _parse(test_db, accounts, candidate.id, manager.id, shift_start - timedelta(minutes=1))     # the shift before
    test_db.flush()
    assert upload_limit.uploads_today(test_db, candidate, now) == 6
    with pytest.raises(HTTPException) as refused:
        upload_limit.refuse_past_limit(test_db, candidate, now)
    assert refused.value.status_code == 429 and refused.value.detail.startswith("Upload limit reached. Next upload at ")
    assert refused.value.code == "DAILY_LIMIT"      # the website keeps the reset time (Abdul's review on #150)
    assert upload_limit.uploads_today(test_db, candidate, now + timedelta(days=1, hours=1)) == 0


# ── The migration ────────────────────────────────────────────────────────────

def test_the_migration_keeps_todays_setup_and_erases_every_readable_key(scratch_db, monkeypatch):
    from backend.tests.test_migration_0002 import _alembic, _ok
    name, engine = scratch_db
    _ok(_alembic(name, "upgrade", "0031"))
    rows = {"resume_parse_llm_provider": "openrouter", "resume_parse_llm_model": "openai/parser-model",
            "resume_parse_llm_api_key": "sk-parser-key-1234", "resume_tailor_llm_provider": "openrouter",
            "resume_tailor_llm_model": "openai/tailor-model", "resume_tailor_llm_api_key": "sk-parser-key-1234",
            "search_titles_llm_model": "openai/titles-model", "search_titles_prompt": "Mine {target_role}",
            "candidate_email_llm_model": "perplexity/pplx-decider-v1.2", "candidate_email_llm_api_key": "sk-other",
            "llm_provider": "claude_api", "llm_model": "claude-sonnet-5", "llm_api_key": "sk-ant-key",
            "resume_parse_response_format": "{}"}
    with engine.begin() as conn:
        for key, value in rows.items():
            conn.execute(text("INSERT INTO settings (key, value) VALUES (:key, :value)"), {"key": key, "value": value})
    _ok(_alembic(name, "upgrade", "0032"))
    with engine.connect() as conn:
        settings = dict(conn.execute(text("SELECT key, value FROM settings")).all())
        provider = conn.execute(text("SELECT api_key_encrypted, key_last4 FROM ai_provider")).one()
        active = dict(conn.execute(text(
            "SELECT p.module, v.model_id FROM ai_presets p JOIN ai_preset_versions v ON v.preset_id = p.id "
            "WHERE p.is_active")).all())
        prompt = conn.execute(text(
            "SELECT v.prompts->>'prompt' FROM ai_presets p JOIN ai_preset_versions v ON v.preset_id = p.id "
            "WHERE p.module = 'search_titles'")).scalar_one()
    assert not [key for key in settings if key.endswith("api_key")]
    assert "sk-parser" not in str(settings) and "resume_parse_response_format" not in settings
    assert b"sk-parser" not in bytes(provider[0]) and provider[1] == "1234"
    from backend.ai.secrets import decrypt_key
    assert decrypt_key(provider[0]) == "sk-parser-key-1234"
    assert active == {"resume_parse": "openai/parser-model", "resume_tailor": "openai/tailor-model",
                      "search_titles": "openai/titles-model", "email_classification": "perplexity/pplx-decider-v1.2"}
    assert prompt == "Mine {target_role}"
    assert (settings["llm_provider"], settings["llm_model"]) == ("openrouter", "anthropic/claude-sonnet-5")
    _ok(_alembic(name, "downgrade", "0031"))
    with engine.connect() as conn:
        back = dict(conn.execute(text("SELECT key, value FROM settings")).all())
    assert back["resume_parse_llm_model"] == "openai/parser-model" and "resume_parse_llm_api_key" not in back


def test_the_migration_stops_without_the_secret_when_a_key_must_move(scratch_db, monkeypatch):
    from backend.tests.test_migration_0002 import _alembic
    name, engine = scratch_db
    assert _alembic(name, "upgrade", "0031").returncode == 0
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO settings (key, value) VALUES ('resume_parse_llm_api_key', 'sk-keep-me')"))
    monkeypatch.setenv("AI_SETTINGS_ENCRYPTION_KEY", "")
    assert _alembic(name, "upgrade", "0032").returncode != 0
    with engine.connect() as conn:
        assert conn.execute(text("SELECT value FROM settings WHERE key = 'resume_parse_llm_api_key'")).scalar() == "sk-keep-me"
        assert conn.execute(text("SELECT to_regclass('ai_provider')")).scalar() is None


def test_classifier_state_and_question_are_editable_and_keep_the_fingerprint():
    import json
    from types import SimpleNamespace

    from backend.ai.modules import editable_prompts, prompt_problems
    from backend.inbox.decider import build_request, config_identity
    from backend.inbox.decider_categories import INSTRUCTIONS, QUESTION_KEY

    module = PRESET_MODULES["email_classification"]
    cfg = lambda prompts: SimpleNamespace(provider="openrouter", model="m", prompts=prompts)
    old, new = {"instructions": ""}, editable_prompts(module, {"instructions": ""})
    assert config_identity(cfg(old)) == config_identity(cfg(new))
    assert build_request("S", "B", cfg(old)) == build_request("S", "B", cfg(new))

    question = json.loads(new["question"])
    question[QUESTION_KEY]["instructions"] = INSTRUCTIONS + " Be strict."
    edited = {**new, "question": json.dumps(question)}
    assert prompt_problems(module, edited) == []
    assert config_identity(cfg(edited)) != config_identity(cfg(new))
    assert build_request("S", "B", cfg(edited))["questions"] == question

    template = {**new, "state": json.dumps([{"email": "Subject: {subject}\nBody: {body}"}])}
    assert build_request("has {body}", "B", cfg(template))["state"] == [{"email": "Subject: has {body}\nBody: B"}]

    del question[QUESTION_KEY]["criteria"]["offer"]
    assert prompt_problems(module, {**new, "question": json.dumps(question)})
    assert prompt_problems(module, {**new, "state": '[{"subject": "{subject}"}]'})
    assert prompt_problems(module, {**new, "question": "not json"})


def test_a_removed_model_cant_go_active_until_the_preset_moves_off_it(api_client, ai, test_db):
    model = "anthropic/claude-sonnet-5"
    api_client.post("/api/admin/ai/models", json={"model_id": model})
    setup = api_client.post("/api/admin/ai/presets", json=_body(_setup(api_client), model=model)).json()
    second = next(p for p in _module(setup, "search_titles")["presets"] if p["name"] == "Second")
    row = test_db.query(AiModel).filter_by(model_id=model).one()
    assert api_client.delete(f"/api/admin/ai/models/{row.id}").status_code == 200

    for force in (False, True):
        r = api_client.post(f"/api/admin/ai/presets/{second['id']}/activate", json={"force": force})
        assert r.status_code == 409 and "no longer approved" in r.json()["detail"]
    assert not next(p for p in _module(_setup(api_client), "search_titles")["presets"] if p["id"] == second["id"])["is_active"]

    approved = _body(_setup(api_client))["model_id"]
    assert api_client.patch(f"/api/admin/ai/presets/{second['id']}", json={"model_id": approved}).status_code == 200
    assert api_client.post(f"/api/admin/ai/presets/{second['id']}/activate", json={}).status_code == 200


def test_the_classifier_check_sends_the_edited_state_and_question(api_client, ai):
    setup = _setup(api_client)
    active = next(p for p in _module(setup, "email_classification")["presets"] if p["is_active"])
    prompts = dict(active["current"]["prompts"])
    prompts["state"] = '[{"email": "{subject} {body}"}]'

    ai["model"] = Check(False, True, "OpenRouter refused this.")
    r = api_client.patch(f"/api/admin/ai/presets/{active['id']}", json={"prompts": prompts})
    assert r.status_code == 422 and ai["prompts"] == prompts
    assert next(p for p in _module(_setup(api_client), "email_classification")["presets"]
                if p["is_active"])["current"]["version"] == active["current"]["version"]

    ai["model"] = OK
    assert api_client.patch(f"/api/admin/ai/presets/{active['id']}", json={"prompts": prompts}).status_code == 200
    ai["prompts"] = None
    second = {**_body(_setup(api_client), "email_classification"), "name": "Second"}
    created = api_client.post("/api/admin/ai/presets", json=second).json()
    row = next(p for p in _module(created, "email_classification")["presets"] if p["name"] == "Second")
    assert api_client.post(f"/api/admin/ai/presets/{row['id']}/activate", json={}).status_code == 200
    assert ai["prompts"] == prompts


def test_an_archived_preset_can_be_restored_not_active(api_client, ai):
    created = api_client.post("/api/admin/ai/presets", json=_body(_setup(api_client))).json()
    second = next(p for p in _module(created, "search_titles")["presets"] if p["name"] == "Second")
    assert api_client.post(f"/api/admin/ai/presets/{second['id']}/archive").status_code == 200
    r = api_client.post(f"/api/admin/ai/presets/{second['id']}/activate", json={})
    assert r.status_code == 409 and "Restore" in r.json()["detail"]
    r = api_client.post(f"/api/admin/ai/presets/{second['id']}/restore")
    restored = next(p for p in _module(r.json(), "search_titles")["presets"] if p["id"] == second["id"])
    assert r.status_code == 200 and restored["archived_at"] is None and not restored["is_active"]


def test_a_presets_history_lists_every_version_newest_first(api_client, ai):
    created = api_client.post("/api/admin/ai/presets", json=_body(_setup(api_client))).json()
    preset = next(p for p in _module(created, "search_titles")["presets"] if p["name"] == "Second")
    first_prompt = preset["current"]["prompts"]["prompt"]
    url = f"/api/admin/ai/presets/{preset['id']}"
    api_client.patch(url, json={"prompts": {"prompt": "New wording for {target_role}"}})
    r = api_client.get(f"{url}/versions")
    assert r.status_code == 200, r.text
    versions = r.json()["versions"]
    assert [v["version"] for v in versions] == [2, 1]
    assert versions[0]["prompts"]["prompt"] == "New wording for {target_role}"
    assert versions[1]["prompts"]["prompt"] == first_prompt
    assert set(versions[0]) == {"version", "model_id", "effort", "prompts", "created_at", "used"}   # `current`'s, and used


def test_choosing_an_older_version_runs_it_and_saves_no_new_version(api_client, test_db, ai):
    """Choosing v1 runs v1: no v3 is made, and runs record v1 (Zuhair 2026-11-27)."""
    active = next(p for p in _module(_setup(api_client), "search_titles")["presets"] if p["is_active"])
    url = f"/api/admin/ai/presets/{active['id']}"
    first_prompt = active["current"]["prompts"]["prompt"]
    api_client.patch(url, json={"prompts": {"prompt": "New wording for {target_role}"}})
    r = api_client.post(f"{url}/use-version", json={"version": 1})
    assert r.status_code == 200, r.text
    shown = next(p for p in _module(r.json(), "search_titles")["presets"] if p["id"] == active["id"])
    assert shown["current"]["version"] == 1 and shown["current"]["prompts"]["prompt"] == first_prompt
    assert [v["version"] for v in api_client.get(f"{url}/versions").json()["versions"]] == [2, 1]   # nothing new
    test_db.expire_all()
    cfg = ai_config("search_titles", db=test_db)
    assert cfg.preset_version == 1 and cfg.prompts["prompt"] == first_prompt                         # runs use v1
    entry = test_db.query(ActivityEntry).filter(ActivityEntry.summary.like("Switched%")).one()
    assert entry.summary.endswith("to v1")


def test_an_edit_after_choosing_builds_on_it_and_saves_the_next_number(api_client, ai):
    active = next(p for p in _module(_setup(api_client), "search_titles")["presets"] if p["is_active"])
    url = f"/api/admin/ai/presets/{active['id']}"
    api_client.patch(url, json={"prompts": {"prompt": "Second wording for {target_role}"}})
    api_client.post(f"{url}/use-version", json={"version": 1})
    r = api_client.patch(url, json={"effort": "low"})
    shown = next(p for p in _module(r.json(), "search_titles")["presets"] if p["id"] == active["id"])
    assert shown["current"]["version"] == 3 and shown["current"]["effort"] == "low"
    assert shown["current"]["prompts"] == active["current"]["prompts"]          # v1's prompts, not v2's


def test_choosing_the_version_in_use_changes_nothing_and_an_unknown_one_is_not_found(api_client, test_db, ai):
    active = next(p for p in _module(_setup(api_client), "search_titles")["presets"] if p["is_active"])
    url = f"/api/admin/ai/presets/{active['id']}"
    assert api_client.post(f"{url}/use-version", json={"version": 1}).status_code == 200
    assert test_db.query(ActivityEntry).filter(ActivityEntry.summary.like("Switched%")).count() == 0
    assert api_client.post(f"{url}/use-version", json={"version": 9}).status_code == 404
    assert api_client.post(f"{url}/use-version", json={"version": 0}).status_code == 422


def test_choosing_an_active_presets_version_on_another_model_tests_that_model_first(api_client, ai):
    api_client.post("/api/admin/ai/models", json={"model_id": "anthropic/claude-sonnet-5"})
    active = next(p for p in _module(_setup(api_client), "search_titles")["presets"] if p["is_active"])
    url = f"/api/admin/ai/presets/{active['id']}"
    api_client.patch(url, json={"model_id": "anthropic/claude-sonnet-5"})
    checked = len(ai["models"])
    ai["model"] = Check(False, True, "OpenRouter refused openai/gpt-6-luna.")
    r = api_client.post(f"{url}/use-version", json={"version": 1})
    assert r.status_code == 422 and len(ai["models"]) == checked + 1                 # tested, refused, not switched
    shown = next(p for p in _module(_setup(api_client), "search_titles")["presets"] if p["id"] == active["id"])
    assert shown["current"]["version"] == 2


def test_an_unknown_presets_history_is_not_found_and_a_firm_user_cant_read_one(api_client, anonymous_client, accounts, ai):
    assert api_client.get(f"/api/admin/ai/presets/{uuid.uuid4()}/versions").status_code == 404
    preset = next(p for p in _module(_setup(api_client), "search_titles")["presets"] if p["is_active"])
    r = anonymous_client.get(f"/api/admin/ai/presets/{preset['id']}/versions",
                             headers={"cookie": f"bq_session={accounts.firm_token}"})
    assert r.status_code == 403


def _three_versions(api_client):
    active = next(p for p in _module(_setup(api_client), "search_titles")["presets"] if p["is_active"])
    url = f"/api/admin/ai/presets/{active['id']}"
    for wording in ("Second wording for {target_role}", "Third wording for {target_role}"):
        api_client.patch(url, json={"prompts": {"prompt": wording}})
    return active, url


def _log_call(db, preset_id, version, purpose="search_titles"):
    db.add(LlmCallLog(purpose=purpose, provider="openrouter", model="openai/gpt-6-luna", cost_usd=0.001,
                      preset_id=uuid.UUID(preset_id), preset_version=version))
    db.commit()


def test_deleting_an_unused_version_moves_the_later_ones_and_their_runs_down(api_client, test_db, ai):
    """Zuhair 2026-11-27: delete v2 of 3 and v3 becomes v2, with the calls recorded under it."""
    active, url = _three_versions(api_client)
    _log_call(test_db, active["id"], 3)                                         # a real run of v3
    _log_call(test_db, active["id"], 2, purpose="preset_test:search_titles")    # v2 only tested
    assert api_client.get(f"{url}/versions").json()["versions"][1]["used"] is False
    r = api_client.delete(f"{url}/versions/2")
    assert r.status_code == 200, r.text
    versions = api_client.get(f"{url}/versions").json()["versions"]
    assert [v["version"] for v in versions] == [2, 1] and versions[0]["prompts"]["prompt"] == "Third wording for {target_role}"
    shown = next(p for p in _module(r.json(), "search_titles")["presets"] if p["id"] == active["id"])
    assert shown["current"]["version"] == 2                                     # the version in use moved down with it
    test_db.expire_all()
    rows = {(row.purpose, row.preset_version) for row in test_db.query(LlmCallLog).filter(
        LlmCallLog.preset_id == uuid.UUID(active["id"]))}
    assert rows == {("search_titles", 2), ("preset_test:search_titles", None)}
    assert test_db.query(ActivityEntry).filter(ActivityEntry.summary.like("Deleted v2%")).count() == 1


def test_only_the_version_in_use_is_kept_and_a_used_ones_runs_keep_their_cost(api_client, test_db, ai):
    """Zuhair 2026-11-27: a version a run used can be deleted too; only the one in use can't."""
    active, url = _three_versions(api_client)
    assert api_client.delete(f"{url}/versions/3").status_code == 409            # in use
    _log_call(test_db, active["id"], 1)
    assert api_client.get(f"{url}/versions").json()["versions"][2]["used"] is True
    assert api_client.delete(f"{url}/versions/1").status_code == 200
    assert [v["version"] for v in api_client.get(f"{url}/versions").json()["versions"]] == [2, 1]
    test_db.expire_all()
    row = test_db.query(LlmCallLog).filter(LlmCallLog.preset_id == uuid.UUID(active["id"])).one()
    assert row.preset_version is None and row.cost_usd == 0.001                 # the run's cost stays; its version goes
    assert api_client.delete(f"{url}/versions/9").status_code == 404


# ── Abdul's review on #175 ───────────────────────────────────────────────────────────────────────────────────────────

def test_a_version_renumbered_while_its_switch_is_tested_is_never_made_the_one_in_use(api_client, test_db, ai,
                                                                                      monkeypatch):
    """P2: with v1 in use, choose v2 on another model; while its test runs, v2 is deleted and v3 becomes v2. The switch
    then made the former v3 the one in use, a version nobody chose or tested."""
    api_client.post("/api/admin/ai/models", json={"model_id": "anthropic/claude-sonnet-5"})
    active = next(p for p in _module(_setup(api_client), "search_titles")["presets"] if p["is_active"])
    url = f"/api/admin/ai/presets/{active['id']}"
    api_client.patch(url, json={"model_id": "anthropic/claude-sonnet-5"})                          # v2
    api_client.patch(url, json={"prompts": {"prompt": "Third wording for {target_role}"}})         # v3
    assert api_client.post(f"{url}/use-version", json={"version": 1}).status_code == 200

    async def deleted_meanwhile(key, module, model, effort="", prompts=None):
        test_db.execute(text("DELETE FROM ai_preset_versions WHERE preset_id = :p AND version = 2"), {"p": active["id"]})
        test_db.execute(text("UPDATE ai_preset_versions SET version = 2 WHERE preset_id = :p AND version = 3"),
                        {"p": active["id"]})
        test_db.commit()
        return OK

    monkeypatch.setattr(connection, "check_model", deleted_meanwhile)
    r = api_client.post(f"{url}/use-version", json={"version": 2})
    assert r.status_code == 409, r.text
    shown = next(p for p in _module(_setup(api_client), "search_titles")["presets"] if p["id"] == active["id"])
    assert shown["current"]["version"] == 1


def test_a_call_that_began_before_a_delete_is_logged_under_its_versions_new_number(api_client, test_db, ai):
    """P2: a call reads its version, a version before it is deleted and the rest move down; the call, logged after,
    is recorded under the new number, and under none when its own version was the one deleted."""
    from backend.analyzer.llm_logger import log_llm_call
    active, url = _three_versions(api_client)
    cfg = ai_config("search_titles", db=test_db)
    assert cfg.preset_version == 3
    assert api_client.delete(f"{url}/versions/1").status_code == 200
    log_llm_call("search_titles", "openrouter", cfg.model, {}, preset_id=cfg.preset_id,
                 preset_version=cfg.preset_version, preset_version_id=cfg.preset_version_id)
    test_db.expire_all()
    assert [row.preset_version for row in test_db.query(LlmCallLog).filter(LlmCallLog.preset_id == cfg.preset_id)] == [2]

    assert api_client.post(f"{url}/use-version", json={"version": 1}).status_code == 200
    assert api_client.delete(f"{url}/versions/2").status_code == 200            # the version that call read
    log_llm_call("search_titles", "openrouter", cfg.model, {}, preset_id=cfg.preset_id,
                 preset_version=cfg.preset_version, preset_version_id=cfg.preset_version_id)
    test_db.expire_all()
    assert sorted((row.preset_version for row in test_db.query(LlmCallLog).filter(
        LlmCallLog.preset_id == cfg.preset_id)), key=lambda v: (v is not None, v)) == [None, None]


def test_a_call_logged_while_its_versions_are_renumbered_keeps_its_row_and_neither_side_deadlocks(api_client, test_db,
                                                                                                    ai):
    """Abdul's follow-up on #175: the logger held its version's row and the delete held the preset, each then waiting
    for the other; Postgres aborted the logger and the paid call lost its cost row. Both now lock the preset first, so
    a delete that starts while a call is being logged waits for it, and renumbers it with the rest."""
    import threading
    import time

    import backend.models.db as db_mod
    from backend.analyzer import llm_logger

    active, url = _three_versions(api_client)
    cfg = ai_config("search_titles", db=test_db)
    logger_db = db_mod.SessionLocal()
    try:
        number = llm_logger._version_now(logger_db, cfg.preset_id, cfg.preset_version_id)   # the logger's locks
        assert number == 3
        answer = {}
        delete = threading.Thread(target=lambda: answer.setdefault("delete", api_client.delete(f"{url}/versions/1")))
        delete.start()
        time.sleep(1.0)
        assert delete.is_alive()                     # the delete waits for the call being logged, it doesn't deadlock
        logger_db.add(LlmCallLog(purpose="search_titles", provider="openrouter", model=cfg.model, cost_usd=0.002,
                                 preset_id=cfg.preset_id, preset_version=number))
        logger_db.commit()
    finally:
        logger_db.close()
    delete.join(timeout=30)
    assert answer["delete"].status_code == 200
    test_db.expire_all()
    rows = test_db.query(LlmCallLog).filter(LlmCallLog.preset_id == cfg.preset_id).all()
    assert [(row.preset_version, float(row.cost_usd)) for row in rows] == [(2, 0.002)]   # kept, and renumbered


def test_a_call_whose_version_cant_be_read_keeps_its_cost_row_without_a_version(test_db, ai, monkeypatch):
    """However the lookup fails (a deadlock, a lost connection), a paid call's row is written: with no version, never
    with a number a delete may have changed."""
    from sqlalchemy.exc import OperationalError

    from backend.analyzer import llm_logger

    cfg = ai_config("search_titles", db=test_db)
    tries = []

    def failing(*args):
        tries.append(1)
        raise OperationalError("SELECT", {}, Exception("deadlock detected"))

    monkeypatch.setattr(llm_logger, "_version_now", failing)
    llm_logger.log_llm_call("search_titles", "openrouter", cfg.model, {}, cost_usd=0.003, preset_id=cfg.preset_id,
                            preset_version=cfg.preset_version, preset_version_id=cfg.preset_version_id)
    test_db.expire_all()
    rows = test_db.query(LlmCallLog).filter(LlmCallLog.preset_id == cfg.preset_id).all()
    assert len(tries) == 2 and [(row.preset_version, float(row.cost_usd)) for row in rows] == [(None, 0.003)]


def _switched_and_renumbered_meanwhile(test_db, preset_id):
    """While a check runs: v3 is chosen, then v1 is deleted, so the version in use is v2 again, but another version."""
    async def check(key, module, model, effort="", prompts=None):
        keys = {"p": preset_id}
        test_db.execute(text("DELETE FROM ai_preset_versions WHERE preset_id = :p AND version = 1"), keys)
        test_db.execute(text("UPDATE ai_preset_versions SET version = 1 WHERE preset_id = :p AND version = 2"), keys)
        test_db.execute(text("UPDATE ai_preset_versions SET version = 2 WHERE preset_id = :p AND version = 3"), keys)
        test_db.execute(text("UPDATE ai_presets SET current_version = 2 WHERE id = :p"), keys)
        test_db.commit()
        return OK
    return check


def test_a_preset_whose_version_in_use_changed_while_it_was_tested_is_not_made_active(api_client, test_db, ai,
                                                                                         monkeypatch):
    """The concern of Abdul's #7 on #175, for making a preset active: it compared the tested version by number, and
    a switch then a delete gives that number to a version nobody tested."""
    created = api_client.post("/api/admin/ai/presets", json=_body(_setup(api_client)))
    preset = next(p for p in _module(created.json(), "search_titles")["presets"] if p["name"] == "Second")
    url = f"/api/admin/ai/presets/{preset['id']}"
    for wording in ("Second wording for {target_role}", "Third wording for {target_role}"):
        assert api_client.patch(url, json={"prompts": {"prompt": wording}}).status_code == 200
    assert api_client.post(f"{url}/use-version", json={"version": 2}).status_code == 200
    monkeypatch.setattr(connection, "check_model", _switched_and_renumbered_meanwhile(test_db, preset["id"]))
    r = api_client.post(f"{url}/activate", json={})
    assert r.status_code == 409, r.text
    shown = next(p for p in _module(_setup(api_client), "search_titles")["presets"] if p["id"] == preset["id"])
    assert shown["is_active"] is False


def test_an_edit_built_on_a_version_no_longer_in_use_is_refused_even_under_the_same_number(api_client, test_db, ai,
                                                                                            monkeypatch):
    """The same concern for an edit: it checked "the version in use" by number, so an edit built on one version could
    be saved on top of another that took its number while the edit's model was tested."""
    api_client.post("/api/admin/ai/models", json={"model_id": "anthropic/claude-sonnet-5"})
    active, url = _three_versions(api_client)
    assert api_client.post(f"{url}/use-version", json={"version": 2}).status_code == 200
    monkeypatch.setattr(connection, "check_model", _switched_and_renumbered_meanwhile(test_db, active["id"]))
    r = api_client.patch(url, json={"model_id": "anthropic/claude-sonnet-5"})
    assert r.status_code == 409, r.text
    test_db.expire_all()
    assert test_db.execute(text("SELECT count(*) FROM ai_preset_versions WHERE preset_id = :p"),
                           {"p": active["id"]}).scalar() == 2       # nothing saved
