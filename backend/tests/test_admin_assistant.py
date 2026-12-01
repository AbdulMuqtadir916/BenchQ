"""The admin assistant (backend/assistant/, /api/admin/assistant; docs/02 §3.6). The model is a fake that records
every request, so these tests prove what would leave for OpenRouter: no firm name or slug, no person, no email or
phone; placeholders that come back with their names for the browser; read-only tools on real queries. No network.
Every name and number is made up."""
import json
from datetime import date, datetime
from types import SimpleNamespace

import pytest

from backend.assistant import agent
from backend.assistant.privacy import Firms, firm_placeholder, redact_phones
from backend.assistant.tools import TOOLS, run_tool
from backend.models.db import LlmCallLog
from backend.tests.ai_support import set_up_ai
from backend.tests.auth_support import make_firm, make_plan, make_user
from backend.usage.summary import IST

FIRM_NAME = "Globex Bench Partners"
SLUG = "globex-bench"
PERSON, EMAIL = "Priya Raman", "priya.raman@globex.test"


@pytest.fixture
def world(test_db, accounts):
    firm = make_firm(test_db, make_plan(test_db, name="Plan G"), slug=SLUG, name=FIRM_NAME)
    make_user(test_db, firm, email=EMAIL, name=PERSON, role="BDE")
    test_db.add(LlmCallLog(purpose="resume_tailor", provider="openrouter", model="openai/gpt-6-luna", cost_usd=0.0123,
                           firm_id=firm.id, created_at=datetime(2026, 11, 20, 20, tzinfo=IST)))
    test_db.flush()
    return firm


def _call(name, arguments, call_id):
    return SimpleNamespace(id=call_id, function=SimpleNamespace(name=name, arguments=json.dumps(arguments)))


class FakeModel:
    """Answers from a script and keeps every request it was sent."""

    def __init__(self, script):
        self.script, self.sent = list(script), []
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self.create))

    async def create(self, **request):
        self.sent.append(json.loads(json.dumps(request, default=str)))
        message = self.script.pop(0)
        return SimpleNamespace(choices=[SimpleNamespace(message=message)],
                               usage=SimpleNamespace(prompt_tokens=100, completion_tokens=20))


def _config(test_db):
    set_up_ai(test_db)
    from backend.ai.config import ai_config
    return ai_config("admin_assistant", db=test_db)


def test_the_assistant_is_a_preset_use_case_with_its_date_placeholder(test_db):
    cfg = _config(test_db)
    assert cfg.model == "openai/gpt-6-luna" and "{today}" in cfg.prompts["system"]


def test_a_question_reaches_the_model_without_a_firm_name_person_email_or_phone(test_db, accounts, world, monkeypatch):
    placeholder = firm_placeholder(world.id)
    fake = FakeModel([
        SimpleNamespace(content="", tool_calls=[_call("list_firms", {}, "c1"),
                                                _call("ai_spend", {"from": "2026-11-01", "to": "2026-11-27",
                                                                   "firm": placeholder, "group_by": "use_case"}, "c2")]),
        SimpleNamespace(content=f"{placeholder} spent $0.0123 on tailoring.", tool_calls=None),
    ])
    monkeypatch.setattr(agent, "_client", lambda key: fake)
    question = (f"How much did {FIRM_NAME} spend? Also check {SLUG}. Mail {EMAIL} or call +1 (415) 555-0199 "
                "between 2026-11-01 and 2026-11-27.")
    result = __import__("asyncio").run(agent.answer(test_db, _config(test_db), [agent.Turn("user", question)]))
    sent = json.dumps(fake.sent)
    for secret in (FIRM_NAME, SLUG, PERSON, EMAIL, "415", "555-0199"):
        assert secret.lower() not in sent.lower(), secret
    assert placeholder in sent and "2026-11-01" in sent              # the firm as its placeholder; dates kept
    assert result == {"reply": f"{placeholder} spent $0.0123 on tailoring.", "names": {placeholder: FIRM_NAME},
                      "tools_used": ["list_firms", "ai_spend"]}
    tool_reply = next(m for m in fake.sent[1]["messages"] if m.get("tool_call_id") == "c2")
    assert json.loads(tool_reply["content"])["total"]["cost_usd"] == 0.0123
    assert "Today is " + datetime.now(IST).date().isoformat() in fake.sent[0]["messages"][0]["content"]
    logged = test_db.query(LlmCallLog).filter(LlmCallLog.purpose == "admin_assistant").all()
    assert len(logged) == 2 and all(row.firm_id is None for row in logged)      # platform cost, one row a call


def test_the_model_must_answer_after_its_rounds_of_tools(test_db, accounts, monkeypatch):
    rounds = [SimpleNamespace(content="", tool_calls=[_call("team_summary", {}, f"c{i}")])
              for i in range(agent.MOST_ROUNDS)]
    fake = FakeModel(rounds + [SimpleNamespace(content="Done.", tool_calls=None)])
    monkeypatch.setattr(agent, "_client", lambda key: fake)
    result = __import__("asyncio").run(agent.answer(test_db, _config(test_db), [agent.Turn("user", "Team?")]))
    assert result["reply"] == "Done." and "tools" not in fake.sent[-1]           # the last call offers no tools


def test_a_slug_that_is_an_everyday_word_is_left_alone_but_the_name_is_swapped(test_db, accounts):
    firm = make_firm(test_db, make_plan(test_db, name="Default"), slug="default", name="Default Staffing Co")
    firms = Firms(test_db)
    out = firms.scrub("The Default plan, and Default Staffing Co's default setup")
    assert out == f"The Default plan, and {firm_placeholder(firm.id)}'s default setup"


def test_every_tool_reads_without_naming_anyone(test_db, accounts, world):
    firms = Firms(test_db)
    for name in TOOLS:
        args = {"use_case": "resume_tailor"} if name == "preset_history" else {"from": "2026-11-01", "to": "2026-11-27"}
        out = json.dumps(run_tool(test_db, firms, name, json.dumps(args)), default=str)
        assert '"error"' not in out, (name, out)
        for secret in (FIRM_NAME, SLUG, PERSON, EMAIL):
            assert secret.lower() not in out.lower(), (name, secret)


def test_a_tool_asked_wrongly_says_how_to_ask(test_db, accounts):
    firms = Firms(test_db)
    assert "Unknown firm placeholder" in run_tool(test_db, firms, "ai_spend", '{"firm": "FIRM-000000"}')["error"]
    assert "before" in run_tool(test_db, firms, "ai_spend", '{"from": "2026-11-27", "to": "2026-11-01"}')["error"]
    assert "YYYY-MM-DD" in run_tool(test_db, firms, "tailoring_summary", '{"from": "last week"}')["error"]
    assert "no tool" in run_tool(test_db, firms, "delete_firm", "{}")["error"]


def test_the_route_is_super_admin_only_and_says_when_it_isnt_set_up(api_client, anonymous_client, accounts, test_db):
    body = {"messages": [{"role": "user", "content": "How much did AI cost this month?"}]}
    r = anonymous_client.post("/api/admin/assistant", json=body, headers={"cookie": f"bq_session={accounts.firm_token}"})
    assert r.status_code == 403
    r = api_client.post("/api/admin/assistant", json=body)                # no AI key in this database yet
    assert r.status_code == 503 and r.json()["code"] == "NOT_CONFIGURED"
    assert api_client.post("/api/admin/assistant", json={"messages": [{"role": "assistant", "content": "Hi"}]}
                           ).status_code == 422
    assert api_client.post("/api/admin/assistant", json={"messages": [{"role": "user", "content": "x" * 4001}]}
                           ).status_code == 422


def test_the_route_answers_with_names_for_the_browser(api_client, accounts, test_db, world, monkeypatch):
    set_up_ai(test_db)
    test_db.commit()
    placeholder = firm_placeholder(world.id)
    fake = FakeModel([SimpleNamespace(content=f"{placeholder} is on Plan G.", tool_calls=None)])
    monkeypatch.setattr(agent, "_client", lambda key: fake)
    r = api_client.post("/api/admin/assistant", json={"messages": [{"role": "user", "content": f"{FIRM_NAME}'s plan?"}]})
    assert r.status_code == 200, r.text
    assert r.json() == {"reply": f"{placeholder} is on Plan G.", "names": {placeholder: FIRM_NAME}, "tools_used": []}
    assert FIRM_NAME not in json.dumps(fake.sent)


def test_amounts_read_as_the_usage_page_prints_them_and_platform_cost_only_when_asked(test_db, accounts, world):
    """Same question, same figure: the model copies the formatted amount; the firms' total leaves out platform cost
    (preset tests, this assistant), so asking again doesn't move it."""
    from backend.assistant.tools import usd_text
    assert [usd_text(m) for m in (0, 40, 7_800, 51_800, 1_271_148)] == ["$0.00", "<$0.0001", "$0.0078", "$0.052", "$1.27"]
    test_db.add(LlmCallLog(purpose="admin_assistant", provider="openrouter", model="openai/gpt-6-luna", cost_usd=0.0003,
                           created_at=datetime(2026, 11, 21, 20, tzinfo=IST)))
    test_db.flush()
    firms = Firms(test_db)
    out = run_tool(test_db, firms, "ai_spend", '{"from": "2026-11-01", "to": "2026-11-27"}')
    assert out["total"]["cost"] == "$0.012" and out["covers"] == "every firm"           # platform cost left out
    assert [row["use_case"] for row in out["by_use_case"]] == ["Résumé tailoring"]
    out = run_tool(test_db, firms, "platform_spend", '{"from": "2026-11-01", "to": "2026-11-27"}')
    assert out["total"]["cost"] == "$0.0003"                      # platform cost has its own tool and its own total
    assert [row["use_case"] for row in out["by_use_case"]] == ["Admin assistant"]
    assert "include_platform" not in json.dumps(TOOLS["ai_spend"][1])   # ai_spend can't be asked for platform cost


def test_each_question_closes_its_connection_to_the_model(test_db, accounts, monkeypatch):
    fake = FakeModel([SimpleNamespace(content="Fine.", tool_calls=None)])
    closed = []

    async def close():
        closed.append(True)

    fake.close = close
    monkeypatch.setattr(agent, "_client", lambda key: fake)
    __import__("asyncio").run(agent.answer(test_db, _config(test_db), [agent.Turn("user", "Status?")]))
    assert closed == [True]


def test_a_shortened_firm_name_or_its_slug_as_words_is_swapped_too(test_db, accounts, world):
    """Live evaluation, 2026-11-27: "Hyderabad Tech Staffing" (no "LLC") reached the model as typed."""
    firms = Firms(test_db)
    placeholder = firm_placeholder(world.id)
    for typed in ("Globex Bench Partners", "globex bench partners", "globex-bench", "globex bench"):
        assert firms.scrub(f"When was {typed} created?") == f"When was {placeholder} created?", typed
    llc = make_firm(test_db, make_plan(test_db, name="Plan L"), slug="initech-staffing", name="Initech Staffing, LLC")
    assert firms.__class__(test_db).scrub("Initech Staffing's plan?") == f"{firm_placeholder(llc.id)}'s plan?"


def test_a_misspelt_firm_name_is_swapped_but_an_unknown_one_and_everyday_words_are_not(test_db, accounts, world):
    """Live evaluation, 2026-11-27: "Hydrabad Tek Staffing" reached the model as typed, and for "Acme Robotics Inc" (no
    such firm) the model answered with another firm's figures."""
    firms = Firms(test_db)
    placeholder = firm_placeholder(world.id)
    assert firms.scrub("Parser cost for Globx Bench Partner?") == f"Parser cost for {placeholder}?"
    assert firms.scrub("Parser cost for Initrode Robotics Inc?") == "Parser cost for Initrode Robotics Inc?"
    assert firms.scrub("The Starter plan and the default setup") == "The Starter plan and the default setup"
    from backend.assistant.prompts import DEFAULT_SYSTEM
    assert "never pick a firm yourself" in DEFAULT_SYSTEM


def test_one_use_case_splits_by_firm_and_preset_tests_split_by_what_they_tested(test_db, accounts, world):
    test_db.add_all([LlmCallLog(purpose=purpose, provider="openrouter", model="openai/gpt-6-luna", cost_usd=cost,
                                firm_id=firm, created_at=datetime(2026, 11, 21, 20, tzinfo=IST))
                     for purpose, cost, firm in (("resume_parse", 0.002, world.id), ("preset_test:resume_parse", 0.0005, None),
                                                 ("preset_test:resume_tailor", 0.004, None))])
    test_db.flush()
    firms = Firms(test_db)
    parse = run_tool(test_db, firms, "ai_spend", '{"from": "2026-11-01", "to": "2026-11-27", "use_case": "resume_parse", "group_by": "firm"}')
    assert parse["total"]["cost"] == "$0.0020"
    assert parse["by_firm"] == [{"firm": firm_placeholder(world.id), **parse["total"], "share": "100%"}]
    tests = run_tool(test_db, firms, "platform_spend", '{"from": "2026-11-01", "to": "2026-11-27"}')
    assert [r["use_case"] for r in tests["by_use_case"]] == ["Preset tests: Résumé tailoring", "Preset tests: Résumé parsing"]
    only = run_tool(test_db, firms, "platform_spend", '{"from": "2026-11-01", "to": "2026-11-27", "use_case": "resume_parse"}')
    assert only["total"]["cost"] == "$0.0005"


def test_the_firms_list_carries_what_the_admin_pages_show_without_a_person(test_db, accounts, world):
    row = next(f for f in run_tool(test_db, Firms(test_db), "list_firms", "{}")["firms"] if f["firm"] == firm_placeholder(world.id))
    assert {"owner", "custom_limits", "last_activity", "pending_invites_by_role", "onboarding_stalled", "work_hours",
            "primary_timezone", "users_active_last_7_days"} <= set(row)
    assert row["owner"] == "none" and row["custom_limits"] is False      # world's firm has a BDE, no owner
    assert "support_views" in TOOLS and "features" in run_tool(test_db, Firms(test_db), "plans_summary", "{}")["plans"][0]


def test_platform_cost_names_its_two_parts_and_search_titles_say_search_is_free(test_db, accounts):
    """Live evaluation, 2026-11-27: "preset tests" was read off the whole platform total ($1.26, not $1.12)."""
    test_db.add_all([LlmCallLog(purpose=purpose, provider="openrouter", model="openai/gpt-6-luna", cost_usd=cost,
                                created_at=datetime(2026, 11, 21, 20, tzinfo=IST))
                     for purpose, cost in (("preset_test:resume_tailor", 0.004), ("admin_assistant", 0.001))])
    test_db.flush()
    out = run_tool(test_db, Firms(test_db), "platform_spend", '{"from": "2026-11-01", "to": "2026-11-27", "group_by": "none"}')
    assert (out["total"]["cost"], out["preset_tests_cost"], out["this_assistant_cost"]) == ("$0.0050", "$0.0040", "$0.0010")
    titles = run_tool(test_db, Firms(test_db), "ai_spend", '{"use_case": "search_titles"}')
    assert "No job search source is paid" in titles["note"]


def test_a_firm_named_by_some_of_its_words_is_swapped_only_when_one_firm_fits(test_db, accounts, world):
    """Live use, 2026-11-27: "hyderabad tech llc" (for "Hyderabad Tech Staffing LLC") reached the model as typed, and
    the old whole-phrase matcher took "parser" after a name for "LLC"."""
    placeholder = firm_placeholder(world.id)
    firms = Firms(test_db)
    for typed in ("globex bench llc", "globex partners", "globex co", "Globx Bench Partners", "globex bnch partners"):
        assert firms.scrub(f"Cost for {typed}?") == f"Cost for {placeholder}?", typed
    assert firms.scrub("Globex Bench Partners parser cost") == f"{placeholder} parser cost"
    assert firms.scrub("globex is a word, and so is bench") == "globex is a word, and so is bench"
    plan = make_plan(test_db, name="Plan T")
    make_firm(test_db, plan, slug="initech-solar-partners", name="Initech Solar Partners")
    make_firm(test_db, plan, slug="initech-solar-labs", name="Initech Solar Labs")
    assert Firms(test_db).scrub("Cost for initech solar?") == "Cost for initech solar?"   # two firms fit: neither


def test_a_period_compares_with_the_one_before_and_says_how_it_changed():
    from backend.assistant.tools import _change, _previous
    from backend.usage.summary import Period
    assert _previous(Period(date(2026, 11, 1), date(2026, 11, 27))) == Period(date(2026, 10, 1), date(2026, 10, 27))
    assert _previous(Period(date(2026, 3, 1), date(2026, 3, 31))) == Period(date(2026, 2, 1), date(2026, 2, 28))
    assert _previous(Period(date(2026, 11, 21), date(2026, 11, 27))) == Period(date(2026, 11, 14), date(2026, 11, 20))
    assert [_change(165, 100), _change(80, 100), _change(5, 0), _change(0, 0), _change(100, 100)] == \
        ["+65%", "-20%", "new", "no change", "no change"]


def test_the_cost_and_activity_tools_give_the_previous_period(test_db, accounts, world):
    firms = Firms(test_db)
    for name in ("ai_spend", "tailoring_summary", "search_summary", "activity_summary", "platform_spend"):
        out = run_tool(test_db, firms, name, '{"from": "2026-11-21", "to": "2026-11-27"}')
        assert out["previous_period"]["from"] == "2026-11-14" and out["previous_period"]["to"] == "2026-11-20", name
    spend = run_tool(test_db, firms, "ai_spend", '{"from": "2026-11-20", "to": "2026-11-20"}')
    assert spend["previous_period"]["change_in_cost"] == "new"            # world's call on Nov 20, none on Nov 19


def test_totals_across_firms_are_given_so_the_model_never_adds_them_up(test_db, accounts, world):
    firms = Firms(test_db)
    team = run_tool(test_db, firms, "team_summary", "{}")
    assert team["firm_users_active_total"] == sum(r["active"] for r in team["firm_users_by_role"].values())
    assert team["firms_total"] == sum(team["firms_by_status"].values()) >= 1
    status = run_tool(test_db, firms, "system_status", "{}")
    assert status["scheduled_job_runs_total"] == sum(r["runs"] for r in status["scheduled_jobs"])
    assert status["scheduled_job_failures_total"] == sum(r["failed"] for r in status["scheduled_jobs"])
    listed = run_tool(test_db, firms, "list_firms", "{}")
    assert listed["firms_total"] == len(listed["firms"]) == sum(listed["firms_by_status"].values())
    audit = run_tool(test_db, firms, "audit_summary", '{"from": "2026-01-01"}')
    assert list(audit["by_record_type"].values()) == sorted(audit["by_record_type"].values(), reverse=True)
    described = {name: spec["function"]["description"] for name, (_, spec) in TOOLS.items()}
    assert "team_summary" in described["list_firms"] and "LOGIN" in described["audit_summary"]


# ── Abdul's review on #175 ───────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("said,sent", [
    ("Call 4155550199 2026-11-01", "Call [phone] 2026-11-01"),
    ("Call 4155550199 6505550123", "Call [phone] [phone]"),
    ("Call 2026-11-01 4155550199", "Call 2026-11-01 [phone]"),
    ("Call +1 (415) 555-0199 today", "Call [phone] today"),
    ("Call +91 98765 43210 or 9876543210", "Call [phone] or [phone]"),
    ("On 2026-11-01 we made 1234 calls", "On 2026-11-01 we made 1234 calls"),
])
def test_each_phone_number_goes_and_a_date_or_number_beside_it_stays(said, sent):
    """P1: a phone beside a date or another phone was sent whole, the run judged as one number."""
    assert redact_phones(said) == sent


def test_a_firm_with_a_two_letter_name_is_swapped_and_stops_no_question(test_db, accounts):
    """P2: a valid firm named "AB" has no name form of three letters, and building `Firms` failed for every question."""
    short = make_firm(test_db, make_plan(test_db, name="Plan AB"), slug="abfirm", name="AB")
    firms = Firms(test_db)
    placeholder = firm_placeholder(short.id)
    assert firms.scrub("What did AB spend?") == f"What did {placeholder} spend?"
    assert firms.scrub("ABC and ab testing") == "ABC and ab testing"          # only the name itself, as written


def test_the_candidate_limit_counts_only_working_candidates_assigned_to_a_bde(test_db, accounts):
    """P2: Q45 counts a candidate assigned to a BDE and on bench, interviewing or at offer, as the admin page does."""
    from backend.models.candidates import Candidate
    firm = make_firm(test_db, make_plan(test_db, name="Plan One", candidate_limit=1), slug="one-firm", name="One Firm")
    manager = make_user(test_db, firm, email="m@one.test", role="MANAGER")
    bde = make_user(test_db, firm, email="b@one.test", role="BDE")
    candidate = Candidate(firm_id=firm.id, manager_id=manager.id, created_by_user_id=manager.id, work_auth="H1B")
    test_db.add(candidate)
    test_db.flush()
    firms = Firms(test_db)
    placeholder = firms.placeholder(firm.id)

    def at_limit():
        out = run_tool(test_db, firms, "plans_summary", "{}")
        return [row["firm"] for row in out["firms_at_or_over_candidate_limit"]]

    assert placeholder not in at_limit()                                          # unassigned
    candidate.bde_id = bde.id
    test_db.flush()
    assert placeholder in at_limit()                                              # assigned and on bench
    candidate.status = "PLACED"
    test_db.flush()
    assert placeholder not in at_limit()
    row = next(r for r in run_tool(test_db, firms, "list_firms", "{}")["firms"] if r["firm"] == placeholder)
    assert (row["candidates"], row["candidates_in_limit"]) == (1, 0)


def test_a_provider_error_that_echoes_the_question_is_logged_by_its_type_only(test_db, accounts, monkeypatch):
    """P2: the call log kept the provider's message, so a message echoing the question saved the chat's text."""
    class Refusing:
        def __init__(self):
            self.chat = SimpleNamespace(completions=SimpleNamespace(create=self.create))

        async def create(self, **request):
            raise RuntimeError("Provider rejected message: How much did we spend on December 1?")

    monkeypatch.setattr(agent, "_client", lambda key: Refusing())
    with pytest.raises(agent.AssistantUnavailable):
        import asyncio
        asyncio.run(agent.answer(test_db, _config(test_db), [agent.Turn("user", "How much did we spend on December 1?")]))
    test_db.expire_all()
    rows = test_db.query(LlmCallLog).filter(LlmCallLog.purpose == "admin_assistant").all()
    assert len(rows) == 1 and rows[0].success is False and rows[0].error == "RuntimeError"
