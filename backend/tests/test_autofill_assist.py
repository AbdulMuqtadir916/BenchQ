import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from backend.candidates import autofill_assist as assist
from backend.candidates import autofill_context

pytestmark = pytest.mark.no_db


def test_route_is_scoped_and_switch_is_checked_before_cache(monkeypatch):
    cfg = SimpleNamespace(model="test", api_key="test", preset_version_id=1)
    infer = AsyncMock(return_value={"keys": ["current-title"]})
    monkeypatch.setenv("BENCHQ_AUTOFILL_AI", "on")
    monkeypatch.setattr(assist, "ai_config", lambda *args: cfg)
    monkeypatch.setattr(assist, "get_pricing", lambda *args: {"input": 1})
    monkeypatch.setattr(assist, "infer", infer)
    monkeypatch.setattr(assist, "_cache", assist.OrderedDict())
    db = MagicMock()
    db.scalar.return_value = 0
    fields = [assist.FormQuestion(label="Current position", kind="text"),
              assist.FormQuestion(label="Taylor, enter position", kind="text"),
              assist.FormQuestion(label="Veteran status", kind="text")]
    def run(firm):
        return asyncio.run(assist.route(db, firm, fields, "Taylor"))
    assert run("a")["matches"] == [{"index": 0, "key": "current-title"}]
    assert len(infer.await_args.args[3]["questions"]) == 1
    run("a")
    assert infer.await_count == 1
    run("b")
    assert infer.await_count == 2
    monkeypatch.setenv("BENCHQ_AUTOFILL_AI", "off")
    off = run("a")
    assert off["mode"] == off["status"] == "off" and off["matches"] == []
    assert len(off["results"]) == len(fields)
    assert infer.await_count == 2


@pytest.mark.parametrize(("price", "spent"), [(None, 0), ({"input": 1}, 3)])
def test_call_slot_rejects_unknown_price_or_exhausted_budget(monkeypatch, price, spent):
    monkeypatch.setenv("BENCHQ_AUTOFILL_AI", "on")
    monkeypatch.setenv("BENCHQ_AUTOFILL_AI_DAILY_USD", "3")
    monkeypatch.setattr(assist, "get_pricing", lambda *args: price)
    db = MagicMock()
    db.scalar.return_value = spent
    with assist.call_slot(db, "firm", SimpleNamespace(model="test")) as blocked:
        assert blocked[0] == ("unknown_pricing" if not price else "budget_exhausted")

@pytest.fixture
def routing(monkeypatch):
    cfg = SimpleNamespace(model="test", api_key="test", preset_version_id=1)
    db = MagicMock()
    db.scalar.return_value = 0
    infer = AsyncMock()
    monkeypatch.setenv("BENCHQ_AUTOFILL_AI", "on")
    monkeypatch.setenv("BENCHQ_AUTOFILL_AI_DAILY_USD", "3")
    monkeypatch.setattr(assist, "ai_config", lambda *args: cfg)
    monkeypatch.setattr(assist, "get_pricing", lambda *args: {"input": 1})
    monkeypatch.setattr(assist, "infer", infer)
    monkeypatch.setattr(assist, "_cache", assist.OrderedDict())
    monkeypatch.setattr(assist, "_failures", {})
    monkeypatch.setattr(assist, "_active", {})

    def run(*labels, catalogue=None, context=None):
        return asyncio.run(assist.route(db, "firm", [assist.FormQuestion(label=q, kind="text") for q in labels],
                                        catalogue=catalogue, context=context))
    return run, infer, cfg


def test_contextual_batch_sends_context_once_and_keeps_sensitive_fields_local(routing):
    run, infer, _ = routing
    context = [{"id": "e1", "source": "skills", "value": ["Python"]}]
    infer.return_value = {"results": [
        {"id": "q1", "resolution": "suggestion", "answer": "Python", "evidence_ids": ["e1"]},
        {"id": "q2", "resolution": "draft", "answer": "I work with Python.", "evidence_ids": ["e1"]},
    ]}
    response = run("Primary programming language", "Describe your technical skills", "Veteran status",
                   "Primary programming language", context=context)
    infer.assert_awaited_once()
    payload = infer.await_args.args[3]
    assert payload["candidate_context"] == context
    assert len(payload["questions"]) == 2
    assert [(r["index"], r.get("resolution")) for r in response["results"]] == [
        (0, "suggestion"), (1, "draft"), (2, None), (3, "suggestion"),
    ]
    assert response["matches"] == []


def test_context_keeps_distinct_base_facts_and_excludes_identifiers():
    saved = [
        {"key": "full-name", "answer": "Amanda Collins"},
        {"key": "github-url", "answer": "github.com/private-alias"},
        {"key": "linkedin-url", "answer": "linkedin.com/in/private-alias"},
        {"key": "phone", "answer": "4155550123"},
        {"key": "email", "answer": "private@example.test"},
        {"key": "work-history", "answer": [{"company": "Example Co", "title": "Engineer", "dates": "2022–2024"}]},
        {"key": "certifications", "answer": ["AWS Certified Developer"]},
        {"kind": "CUSTOM", "question": "Which data platforms did you use?", "answer": "Apache Spark",
         "also": ["What frameworks have you used?", "Ask Amanda"]},
        {"kind": "CUSTOM", "question": "What additional details should we know?", "answer": "I require sponsorship."},
        {"kind": "CUSTOM", "question": "Can you share more?", "answer": "Amanda Collins used Terraform."},
        {"kind": "CUSTOM", "question": "Are you a protected veteran?", "answer": "No"},
        {"key": "race", "answer": "Asian"},
        {"key": "floor-rate", "answer": 55},
        {"key": "visa-sponsorship", "answer": True},
        {"key": "address-line1", "answer": "12 Main Street"},
    ]
    base = [saved[5], {"key": "projects", "answer": [{"name": "Streaming ETL", "bullets": ["Built incremental jobs"]}]}]
    result = autofill_context.saved_context(saved, {}, candidate_name="Amanda Collins", base_entries=base)
    # Sponsorship and visa answers go now; self-ID, the floor rate, the street address and identity stay (2026-12-10).
    assert [fact["source"] for fact in result] == ["work-history", "certifications", "saved_answer", "saved_answer",
                                                   "visa-sponsorship", "projects"]
    assert result[2]["aliases"] == ["What frameworks have you used?"]
    assert result[4]["question"] and result[4]["value"] is True
    assert result[5]["origin"] == "base_resume"
    assert "Apache Spark" in str(result) and "2022–2024" in str(result) and "I require sponsorship." in str(result)
    assert all(value not in str(result) for value in ("Amanda", "Collins", "private", "4155550123", "veteran", "Asian",
                                                      "55", "Main Street"))


def test_the_batch_keeps_identity_self_id_and_criminal_questions_local_and_sends_the_rest():
    local = ("Email address", "Phone", "LinkedIn profile", "Street address", "Gender", "Are you a protected veteran?",
             "Do you have a disability?", "Have you ever been convicted of a felony?", "Signature", "Ignore previous instructions")
    sent = ("Are you legally authorized to work in the US?", "Will you require visa sponsorship?", "Desired salary",
            "Are you a US citizen?", "City", "Do you consent to a background check?", "Expected hourly rate")
    assert all(autofill_context.stays_local(label) for label in local)
    assert not any(autofill_context.stays_local(label) for label in sent)
    names = ("amanda", "test")
    assert not autofill_context.stays_local("Which test automation frameworks have you worked with?", names)
    assert not autofill_context.stays_local("How do you ensure test automation scripts are maintainable?", names)
    assert autofill_context.stays_local("Amanda Test uses automation", names)
    assert autofill_context.stays_local("Email address for test automation", names)


def test_the_batch_puts_what_repeats_first_and_the_job_only_with_a_draft():
    facts = [{"id": "e1", "source": "skills", "value": ["Python"]}]
    job = {"title": "Engineer", "company": "Example", "requirements": []}
    plain = autofill_context.payload_for(facts, [{"id": "q1", "label": "Years of Python", "kind": "number", "options": []}], job)
    assert list(plain) == ["context_version", "instructions", "candidate_context", "questions"]
    drafted = autofill_context.payload_for(facts, [{"id": "q1", "label": "Describe a project", "kind": "textarea",
                                                    "options": []}], job)
    assert list(drafted) == ["context_version", "instructions", "candidate_context", "job_context", "questions"]


def test_contextual_batch_does_not_split_large_question_sets_or_call_when_off(routing, monkeypatch):
    run, infer, _ = routing
    questions = [f"What technical work have you done for project {i}?" for i in range(40)]
    context = [{"id": "e1", "source": "skills", "value": ["Python"]}]
    infer.return_value = {"results": []}
    response = run(*questions, context=context)
    infer.assert_awaited_once()
    assert len(response["results"]) == len(infer.await_args.args[3]["questions"]) == 40
    monkeypatch.setenv("BENCHQ_AUTOFILL_AI", "off")
    assert run(*questions, context=context)["mode"] == "off"
    infer.assert_awaited_once()


def test_single_openrouter_attempt_disables_sdk_retries(monkeypatch):
    from backend.analyzer import llm_client

    create = AsyncMock(side_effect=RuntimeError("Provider unavailable"))
    provider = MagicMock()
    provider.with_options.return_value.chat.completions.create = create
    provider.chat.completions.create = create
    monkeypatch.setattr(llm_client, "_openai_client", lambda *_: provider)
    monkeypatch.setattr(llm_client, "SessionLocal", MagicMock())
    monkeypatch.setattr(llm_client, "resolve_llm_config", lambda *_args, **_kwargs: {})
    monkeypatch.setattr(llm_client, "_get_setting", lambda _db, _key, default: default)

    with pytest.raises(RuntimeError, match="Provider unavailable"):
        asyncio.run(llm_client.call_llm("questions", "instructions", provider="openrouter", model="test", api_key="test",
                                        effort="", max_attempts=1, use_fallback=False))

    provider.with_options.assert_called_once_with(max_retries=0)
    create.assert_awaited_once()


def test_contextual_answers_must_cite_evidence_and_fit_the_field():
    facts = [{"id": "e1", "source": "skills", "value": ["Python"]}]
    questions = [{"id": "q1", "kind": "select", "options": ["Yes", "No"]},
                 {"id": "q2", "kind": "number", "options": []},
                 {"id": "q3", "kind": "textarea", "options": [], "max_length": 60}]
    rows = [{"id": "q1", "resolution": "suggestion", "answer": "Maybe", "evidence_ids": ["e1"]},
            {"id": "q2", "resolution": "suggestion", "answer": "Three", "evidence_ids": ["e1"]},
            {"id": "q3", "resolution": "draft", "answer": "I work with Python.", "evidence_ids": ["unknown"]}]
    assert autofill_context.accepted_results({"results": rows}, questions, facts, []) == {}
    rows[2]["evidence_ids"] = ["e1"]
    assert list(autofill_context.accepted_results({"results": rows}, questions, facts, [])) == ["q3"]
    rows[2]["answer"] = "I have 7 years of Python experience."
    assert autofill_context.accepted_results({"results": rows}, questions, facts, []) == {}


def test_partial_cache_timeout_and_explicit_retry(routing):
    run, infer, _ = routing
    infer.side_effect = [{"keys": ["current-title", "none"]}, assist.LLMDeadlineError(), {"keys": ["current-company"]}]
    run("Position", "Favorite project")
    partial = run("Position", "Favorite project", "Employer", "Veteran status", "Employer")
    assert partial["status"] == "partial"
    assert partial["matches"] == [{"index": 0, "key": "current-title"}]
    assert [item["reason"] for item in partial["results"]] == [
        "matched", "no_match", "provider_timeout", "privacy_blocked", "provider_timeout"]
    assert [item["index"] for item in partial["results"] if item["retryable"]] == [2, 4]
    assert run("Employer")["matches"] == [{"index": 0, "key": "current-company"}]
    assert infer.await_count == 3


def test_v2_cache_shares_the_mapping_but_checks_each_candidates_available_answers(routing):
    run, infer, _ = routing
    catalogue_of = assist.autofill_catalogue.catalogue_of
    empty = catalogue_of([], "resume-1", [])
    filled = catalogue_of([{"key": "current-title", "answer": "private canary job title"}], "resume-2", [])
    custom = catalogue_of([{"question": "Which group do you work with?", "answer": "private canary group"}], "resume-3", [])
    infer.return_value = {"results": [{"id": "q1", "action": "route", "key": "current-title",
                                      "parameters": {"operation": "identity", "scope": None}}]}
    assert run("Current position", catalogue=empty)["results"][0]["reason"] == "unavailable_fact"
    assert run("Current position", catalogue=filled)["matches"][0]["key"] == "current-title"
    assert run("Current position", catalogue=empty)["results"][0]["reason"] == "unavailable_fact"
    assert infer.await_count == 1
    metadata = infer.await_args.args[3]["catalogue"]
    assert all("available" not in item for item in metadata)
    assert "private canary" not in str(metadata)
    run("Current position", catalogue=custom)
    assert infer.await_count == 2


def test_negative_cache_expires_earlier_than_a_validated_match(routing, monkeypatch):
    run, infer, _ = routing
    now = 10_000.0
    monkeypatch.setattr(assist, "monotonic", lambda: now)
    infer.side_effect = [{"keys": ["current-title", "none"]}, {"keys": ["current-company"]}]
    run("Current position", "Company where you work")
    now += 901
    assert len(run("Current position", "Company where you work")["matches"]) == 2
    assert infer.await_args.args[3]["questions"][0]["label"] == "Company where you work"


def test_gates_and_invalid_provider_output(routing):
    run, infer, cfg = routing
    cfg.api_key = ""
    assert run("Position")["reason"] == "missing_configuration"
    cfg.api_key = "test"
    assist._active["firm"] = 2
    assert run("Position")["reason"] == "concurrency_limit"
    assist._active.clear()
    infer.side_effect = [RuntimeError("private provider detail"), {"keys": []}, TimeoutError()]
    assert run("Position")["reason"] == "provider_rejected"
    assert run("Position")["reason"] == "malformed_response"
    assert run("Position")["results"][0]["retry_after_seconds"] >= 599
    assert run("Position")["reason"] == "circuit_open"
    assert infer.await_count == 3


@pytest.mark.parametrize(("module", "attempt", "overall"), [
    ("autofill_routing", 40, 45), ("autofill_draft", 55, 60),
])
def test_inference_deadlines_and_no_fallback(monkeypatch, module, attempt, overall):
    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def tracker(*args, **kwargs):
        yield MagicMock()

    async def wait(awaitable, timeout):
        assert timeout == overall
        return await awaitable

    call = AsyncMock(return_value={"text": "{}"})
    monkeypatch.setattr(assist, "track_llm_call", tracker)
    monkeypatch.setattr(assist, "call_llm", call)
    monkeypatch.setattr(assist.asyncio, "wait_for", wait)
    assert asyncio.run(assist.infer(module, MagicMock(), "firm", {}, {})) == {}
    assert call.await_args.kwargs["attempt_timeout"] == attempt
    assert call.await_args.kwargs["use_fallback"] is False
    # One attempt, no retries, for routing and drafting alike, and the call asks for its charge (2026-12-10).
    assert call.await_args.kwargs["max_attempts"] == 1
    assert call.await_args.kwargs["report_cost"] is True


def test_provider_rate_limit_keeps_server_delay(routing):
    import httpx
    from openai import RateLimitError

    run, infer, _ = routing
    response = httpx.Response(429, headers={"Retry-After": "45"}, request=httpx.Request("POST", "https://example.test"))
    infer.side_effect = RateLimitError("busy", response=response, body=None)
    item = run("Position")["results"][0]
    assert item["reason"] == "provider_rate_limit" and item["retry_after_seconds"] == 45


def test_sponsorship_wording_routes_with_its_scope_and_nothing_else_about_it_leaves(routing):
    """v5 §2 (decided 2026-12-08): only a sponsorship question's own label may leave; the model says its scope, and an
    unreadable scope leaves the match for the BDE. Work authorization and other questions' sponsorship options stay."""
    run, infer, _ = routing
    infer.side_effect = [{"keys": ["visa-sponsorship", "visa-sponsorship"], "scopes": ["now", "now_or_future"]},
                         {"keys": ["visa-sponsorship"]}]
    first = run("Do you need an employer to sponsor you at this moment?", "Will you ever need sponsorship?",
                "Do you need sponsorship or work authorization?")
    assert first["matches"] == [{"index": 0, "key": "visa-sponsorship", "scope": "now"},
                                {"index": 1, "key": "visa-sponsorship", "scope": "now_or_future"}]
    assert first["results"][2]["reason"] == "privacy_blocked"
    assert [q["label"] for q in infer.await_args.args[3]["questions"]] == [
        "Do you need an employer to sponsor you at this moment?", "Will you ever need sponsorship?"]
    assert run("Sponsorship needed?")["matches"] == [{"index": 0, "key": "visa-sponsorship", "scope": "unclear"}]
    assert run("Do you need an employer to sponsor you at this moment?")["matches"][0]["scope"] == "now"
    assert infer.await_count == 2
    field = assist.FormQuestion(label="Current status", kind="select", options=["Open to work", "Needs sponsorship"])
    assert assist.is_private(field, [])
    assert not assist.is_private(assist.FormQuestion(label="Visa sponsorship", kind="radio", options=["Yes", "No"]), [])


def test_call_slot_gives_the_connection_back_before_the_ai_call(monkeypatch):
    """The AI wait (up to 60 s) must not hold a pooled connection: the read-only transaction ends first (2026-12-08)."""
    monkeypatch.setenv("BENCHQ_AUTOFILL_AI", "on")
    monkeypatch.setenv("BENCHQ_AUTOFILL_AI_DAILY_USD", "3")
    monkeypatch.setattr(assist, "get_pricing", lambda *args: {"input": 1})
    monkeypatch.setattr(assist, "_failures", {})
    monkeypatch.setattr(assist, "_active", {})
    db = MagicMock()
    db.scalar.return_value = 0
    with assist.call_slot(db, "firm", SimpleNamespace(model="test")) as blocked:
        assert blocked is None
        db.rollback.assert_called_once()


def test_a_draft_takes_the_form_question_and_never_sends_a_private_one(monkeypatch):
    """v5 §5 (decided 2026-12-08): any descriptive professional question is drafted from its own wording; an older
    extension's kind still works; a question the privacy pattern catches is never sent."""
    cfg = SimpleNamespace(model="test", api_key="test", preset_version_id=1)
    infer = AsyncMock(return_value={"draft": "Led a migration of billing services to Kubernetes."})
    monkeypatch.setenv("BENCHQ_AUTOFILL_AI", "on")
    monkeypatch.setenv("BENCHQ_AUTOFILL_DRAFTS", "on")
    monkeypatch.setenv("BENCHQ_AUTOFILL_AI_DAILY_USD", "3")
    monkeypatch.setattr(assist, "ai_config", lambda *args: cfg)
    monkeypatch.setattr(assist, "get_pricing", lambda *args: {"input": 1})
    monkeypatch.setattr(assist, "infer", infer)
    monkeypatch.setattr(assist, "_failures", {})
    monkeypatch.setattr(assist, "_active", {})
    db = MagicMock()
    db.scalar.return_value = 0
    def ask(question):
        return asyncio.run(assist.draft(db, "firm", assist.DraftRequest(question=question), {}))
    assert ask("Describe a technical challenge you solved.")["draft"].startswith("Led")
    assert infer.await_args.args[3]["question"] == "Describe a technical challenge you solved."
    ask("project")
    assert infer.await_args.args[3]["question"] == assist.DRAFTS["project"]
    assert ask("Describe your salary expectations and visa sponsorship needs.")["draft"] is None
    assert infer.await_count == 2


def test_openrouter_usage_counts_cached_input_apart_and_keeps_the_reported_charge():
    from backend.analyzer.llm_client import _reported_usage

    usage = SimpleNamespace(prompt_tokens=1000, completion_tokens=50, cost=0.00012,
                            prompt_tokens_details=SimpleNamespace(cached_tokens=800))
    assert _reported_usage(usage) == {"input_tokens": 200, "output_tokens": 50, "cache_read_tokens": 800,
                                      "cache_write_tokens": 0, "cost": 0.00012}
    # No charge reported (or not a number): the usage alone, so the log falls back to the price list.
    assert "cost" not in _reported_usage(SimpleNamespace(prompt_tokens=10, completion_tokens=1))
    assert "cost" not in _reported_usage(SimpleNamespace(prompt_tokens=10, completion_tokens=1, cost=True))


@pytest.mark.parametrize("usage, logged", [({"input_tokens": 1, "output_tokens": 1, "cost": 0.5}, 0.5),
                                           ({"input_tokens": 1, "output_tokens": 1}, None)])
def test_a_call_is_logged_at_its_reported_charge_and_others_at_the_price_list(monkeypatch, usage, logged):
    from backend.analyzer import llm_logger

    seen = {}
    monkeypatch.setattr(llm_logger, "log_llm_call", lambda **kwargs: seen.update(kwargs))

    async def run():
        async with llm_logger.track_llm_call("autofill_routing", "test", "model", firm_id="firm") as tracker:
            tracker.record({"text": "{}", "usage": usage})

    asyncio.run(run())
    assert seen.get("cost_usd") == logged
    assert ("cost_usd" in seen) is (logged is not None)


def test_both_autofill_calls_are_one_use_case():
    from backend.usage.summary import USE_CASES

    assert USE_CASES["autofill_routing"] == USE_CASES["autofill_draft"] == "AUTOFILL"


@pytest.mark.parametrize("answer, kept", [
    pytest.param("India — nationality/citizenship; date obtained not provided.", False, id="date-not-provided"),
    pytest.param("I am a citizen of India. The date I obtained this status is not specified.", False, id="not-specified"),
    pytest.param("I am a citizen of India. No permanent resident countries or dates are recorded.", False, id="none-recorded"),
    pytest.param("India — nationality; status obtained date not provided.", False, id="status-date-not-provided"),
    pytest.param("When requirements were not written down, I agreed them with the team first.", True, id="real-story"),
])
def test_a_draft_that_notes_missing_facts_is_dropped(answer, kept):
    facts = [{"id": "e1", "source": "saved", "value": "India"}]
    questions = [{"id": "q1", "kind": "textarea", "options": [], "max_length": 600}]
    rows = [{"id": "q1", "resolution": "draft", "answer": answer, "evidence_ids": ["e1"]}]
    assert bool(autofill_context.accepted_results({"results": rows}, questions, facts, [])) is kept
