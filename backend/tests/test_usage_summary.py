"""AI spend and search activity for a period (backend/usage/summary.py, /api/admin/usage; docs/02 §3.2 UsageSummary).

Two firms and one platform call: totals, the use-case and firm splits, IST day boundaries, cost per tailoring and the
search counts by source. Every name and number is made up."""
import uuid
from datetime import date, datetime

from backend.models.candidates import Candidate
from backend.models.db import JobRun, LlmCallLog
from backend.models.job_search import ScrapeJob
from backend.tests.auth_support import make_firm, make_plan, make_user
from backend.usage.summary import IST, Period, ai_spend, usage_summary

DAY = date(2026, 11, 21)
PERIOD = Period(DAY, DAY)


def at(hour, minute=0, day=DAY):
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=IST)


def call(db, purpose, cost, firm_id=None, when=None, success=True, model="openai/gpt-6-luna", tokens=(100, 50)):
    db.add(LlmCallLog(purpose=purpose, provider="openrouter", model=model, cost_usd=cost, success=success,
                      input_tokens=tokens[0], output_tokens=tokens[1], firm_id=firm_id, created_at=when or at(20)))


def world(db, accounts):
    """Firm A (the test firm) and firm B, each with a candidate, calls, tailorings and searches."""
    second = make_firm(db, make_plan(db, name="Plan B"), slug="globex")
    owner_b = make_user(db, second, email="owner@globex.test")
    owner_a = db.get(type(owner_b), accounts.user_id)
    candidates = {}
    for firm, owner in ((accounts.firm_id, owner_a), (second.id, owner_b)):
        candidate = Candidate(firm_id=firm, manager_id=owner.id, created_by_user_id=owner.id, work_auth="H1B")
        db.add(candidate)
        db.flush()
        candidates[firm] = (candidate.id, owner.id)
    a, b = accounts.firm_id, second.id
    call(db, "resume_tailor", 0.004, a)
    call(db, "resume_tailor", 0.006, a, success=False)
    call(db, "resume_parse", 0.001, a, model="openai/gpt-6-luna-mini")
    call(db, "search_titles", 0.0002, a)
    call(db, "resume_tailor", 0.010, b)
    call(db, "preset_test:resume_tailor", 0.0005)                       # platform cost: no firm
    call(db, "resume_tailor", 0.5, a, when=at(23, 59, date(2026, 11, 20)))   # the IST day before: left out
    call(db, "resume_tailor", 0.5, a, when=at(0, 0, date(2026, 11, 22)))     # the IST day after: left out
    for firm, status in ((a, "completed"), (a, "failed"), (b, "completed")):
        db.add(JobRun(job_type="resume_tailor", trigger="manual", status=status, started_at=at(20), firm_id=firm))
    counts = {"found": 10, "saved": 7, "by_source": {
        "indeed": {"found": 6, "saved": 4, "skipped_level": 1, "skipped_work_auth": 1},
        "freehire": {"found": 4, "saved": 3, "skipped_duplicate": 1}}}
    candidate_a, user_a = candidates[a]
    for kind, state, meta, error in (("search", "success", {"counts": counts}, None),
                                     ("search", "error", {}, "provider_failed: every source failed"),
                                     ("capture", "success", {}, None)):
        db.add(ScrapeJob(firm_id=a, candidate_id=candidate_a, user_id=user_a, batch_id=uuid.uuid4(), kind=kind,
                         state=state, error=error, meta=meta, created_at=at(21), finished_at=at(21, 5)))
    db.flush()
    return a, b


def test_all_firms_is_the_client_firms_only_with_each_firms_cost_by_step(test_db, accounts):
    a, b = world(test_db, accounts)
    s = usage_summary(test_db, PERIOD)
    assert s["scope"] == "firms" and s["firm_id"] is None and s["period"] == {"from": "2026-11-21", "to": "2026-11-21"}
    total = s["ai"]["total"]
    assert total["calls"] == 5 and total["failed_calls"] == 1                    # the platform's call left out
    assert total["cost_micro_usd"] == 4000 + 6000 + 1000 + 200 + 10000           # rounded per row, then summed
    use_cases = {row["use_case"]: row for row in s["ai"]["by_use_case"]}
    assert use_cases["RESUME_TAILOR"]["calls"] == 3 and use_cases["RESUME_TAILOR"]["cost_micro_usd"] == 20000
    assert "PRESET_TEST" not in use_cases and use_cases["SEARCH_TITLES"]["tested"] is None
    assert [row["date"] for row in s["ai"]["by_day"]] == ["2026-11-21"]
    assert s["tailorings"] == {"completed": 2, "failed": 1, "cost_per_completed_micro_usd": 10000}
    costs = {row["firm_id"]: row for row in s["firm_costs"]}
    assert costs[str(a)] | {} == {"firm_id": str(a), "firm_name": costs[str(a)]["firm_name"], "resume_parse": 1000,
                                 "resume_tailor": 10000, "email_classify": 0, "search_titles": 200, "other": 0,
                                 "total": 11200}
    assert costs[str(b)]["resume_tailor"] == 10000 and costs[str(b)]["total"] == 10000
    assert sum(row["total"] for row in s["firm_costs"]) == total["cost_micro_usd"]   # the rows add up to all firms
    assert [row["firm_id"] for row in s["firm_costs"]][:2] == [str(a), str(b)]     # dearest first


def test_the_platform_on_its_own_has_its_cost_and_no_tailorings_or_searches(test_db, accounts):
    world(test_db, accounts)
    s = usage_summary(test_db, PERIOD, platform=True)
    assert s["scope"] == "platform" and s["ai"]["total"]["cost_micro_usd"] == 500
    assert s["ai"]["by_use_case"] == [{"use_case": "PRESET_TEST", "tested": "resume_tailor", **{
        k: v for k, v in s["ai"]["total"].items()}}]
    assert s["tailorings"] is None and s["search"] is None and s["firm_costs"] is None


def test_one_firm_sees_only_its_own_calls_runs_and_searches(test_db, accounts):
    a, _ = world(test_db, accounts)
    s = usage_summary(test_db, PERIOD, a)
    assert s["ai"]["total"]["cost_micro_usd"] == 11200 and s["ai"]["total"]["calls"] == 4
    assert [row["firm_id"] for row in s["ai"]["by_firm"]] == [str(a)]
    assert s["tailorings"] == {"completed": 1, "failed": 1, "cost_per_completed_micro_usd": 10000}
    search = s["search"]
    assert (search["searches"], search["failed_searches"], search["captures"]) == (2, 1, 1)
    assert (search["found"], search["saved"], search["titles_cost_micro_usd"]) == (10, 7, 200)
    assert search["by_source"] == [{"source": "indeed", "found": 6, "saved": 4, "skipped": 2},
                                   {"source": "freehire", "found": 4, "saved": 3, "skipped": 1}]


def test_a_period_with_nothing_in_it_is_all_zero(test_db, accounts):
    world(test_db, accounts)
    s = usage_summary(test_db, Period(date(2026, 10, 1), date(2026, 10, 2)))
    assert s["ai"]["total"]["calls"] == 0 and s["ai"]["by_use_case"] == [] and s["ai"]["by_day"] == []
    assert {row["total"] for row in s["firm_costs"]} == {0}                         # every firm, at zero
    assert s["tailorings"]["cost_per_completed_micro_usd"] is None and s["search"]["searches"] == 0


def test_the_route_checks_its_period_and_firm_and_is_super_admin_only(api_client, anonymous_client, test_db, accounts):
    world(test_db, accounts)
    test_db.commit()                       # the route reads through its own session
    r = api_client.get("/api/admin/usage", params={"from": "2026-11-21", "to": "2026-11-21"})
    assert r.status_code == 200, r.text
    assert r.json()["ai"]["total"]["calls"] == 5 and r.json()["scope"] == "firms"
    r = api_client.get("/api/admin/usage", params={"from": "2026-11-21", "to": "2026-11-21", "scope": "platform"})
    assert r.status_code == 200 and r.json()["ai"]["total"]["calls"] == 1
    assert api_client.get("/api/admin/usage", params={"from": "2026-11-21", "to": "2026-11-21", "scope": "platform",
                                                      "firm": str(accounts.firm_id)}).status_code == 422
    assert api_client.get("/api/admin/usage", params={"from": "2026-11-22", "to": "2026-11-21"}).status_code == 422
    assert api_client.get("/api/admin/usage", params={"from": "2025-01-01", "to": "2026-11-21"}).status_code == 422
    assert api_client.get("/api/admin/usage", params={"from": "2026-11-21", "to": "2026-11-21",
                                                      "firm": str(uuid.uuid4())}).status_code == 404
    r = anonymous_client.get("/api/admin/usage", params={"from": "2026-11-21", "to": "2026-11-21"},
                             headers={"cookie": f"bq_session={accounts.firm_token}"})
    assert r.status_code == 403


def test_a_preset_version_used_for_real_and_in_a_test_is_two_rows(test_db, accounts):
    """The use case is part of a preset row: the same version's real calls and test calls stay apart."""
    from backend.ai import store
    from backend.tests.ai_support import set_up_ai
    set_up_ai(test_db)
    preset, version = store.active_preset(test_db, "resume_tailor")
    for purpose, firm in (("resume_tailor", accounts.firm_id), ("preset_test:resume_tailor", None)):
        test_db.add(LlmCallLog(purpose=purpose, provider="openrouter", model="openai/gpt-6-luna", cost_usd=0.001,
                               firm_id=firm, preset_id=preset.id, preset_version=version.version, created_at=at(20)))
    test_db.flush()
    rows = ai_spend(test_db, PERIOD)["by_preset"]                     # every call: real and platform
    assert sorted(r["use_case"] for r in rows) == ["PRESET_TEST", "RESUME_TAILOR"]
    assert {r["preset_id"] for r in rows} == {str(preset.id)} and {r["version"] for r in rows} == {version.version}


def test_a_search_with_unexpected_counts_reads_as_zero_not_a_failure(test_db, accounts):
    owner = make_user(test_db, make_firm(test_db, make_plan(test_db, name="Plan C"), slug="initech"), email="o@i.test")
    candidate = Candidate(firm_id=owner.firm_id, manager_id=owner.id, created_by_user_id=owner.id, work_auth="H1B")
    test_db.add(candidate)
    test_db.flush()
    for meta in ({"counts": {"found": "many", "saved": None, "by_source": {"indeed": 5, "freehire": {"found": -3}}}},
                 {"counts": "unreadable"}, {}):
        test_db.add(ScrapeJob(firm_id=owner.firm_id, candidate_id=candidate.id, user_id=owner.id, batch_id=uuid.uuid4(),
                              kind="search", state="success", meta=meta, created_at=at(21), finished_at=at(21, 5)))
    test_db.flush()
    search = usage_summary(test_db, PERIOD, owner.firm_id)["search"]
    assert (search["searches"], search["found"], search["saved"]) == (3, 0, 0)
    assert search["by_source"] == [{"source": "freehire", "found": 0, "saved": 0, "skipped": 0}]
