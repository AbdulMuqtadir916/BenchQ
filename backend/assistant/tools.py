"""The admin assistant's tools (docs/02 §3.6): read-only, one per question the admin panel answers.

Every tool returns counts, roles, money and dates, never a person (no name, email, phone, résumé or message text) and
never a firm's name: a firm is its placeholder (privacy.Firms). AI spend and search reuse backend/usage/summary.py,
the /admin/usage page's own queries, so the chat and the page can't disagree. A tool that can't answer returns
{"error": ...} in words the model can act on.
"""
import json
import logging
from datetime import date, datetime, timedelta

from sqlalchemy import bindparam, func, text

from backend.assistant.privacy import Firms
from backend.models.candidates import WORKING_STATUSES
from backend.models.tenancy import ActivityEntry
from backend.usage.summary import IST, MOST_DAYS, Period, _USE_CASE_SQL, ai_spend, search_usage, tailorings

logger = logging.getLogger("benchq.assistant")

USE_CASES = ("resume_parse", "resume_tailor", "search_titles", "email_classification", "admin_assistant")
GROUPS = ("use_case", "firm", "model", "preset", "day", "none")
# What `use_case` may name, and the use case each is in the call log (backend/usage/summary.py USE_CASES).
FILTERS = {"resume_tailor": "RESUME_TAILOR", "resume_parse": "RESUME_PARSE", "search_titles": "SEARCH_TITLES",
           "email_classification": "EMAIL_CLASSIFY"}
MOST_VERSIONS = 30


class ToolError(ValueError):
    """What the model asked for can't be answered as asked; the message says how to ask."""


# The use cases' names as /admin/usage shows them (src/features/admin/usage/usage-tables.tsx USE_CASE_LABELS).
USE_CASE_LABELS = {"RESUME_TAILOR": "Résumé tailoring", "RESUME_PARSE": "Résumé parsing", "SEARCH_TITLES": "Search titles",
                   "EMAIL_CLASSIFY": "Email classification", "PRESET_TEST": "Preset tests",
                   "ADMIN_ASSISTANT": "Admin assistant", "AUTOFILL": "Autofill", "OTHER": "Other"}


def _usd(micro: int | None) -> float | None:
    return None if micro is None else round(micro / 1_000_000, 6)


def usd_text(micro: int | None) -> str | None:
    """Dollars as /admin/usage prints them (src/lib/format/money.ts formatUsd), so the chat and the page read the same:
    cents from $1, three places from a cent, four below, "<$0.0001" for less."""
    if micro is None:
        return None
    if micro == 0:
        return "$0.00"
    usd = micro / 1_000_000
    if usd < 0.0001:
        return "<$0.0001"
    digits = 2 if usd >= 1 else 3 if usd >= 0.01 else 4
    return f"${usd:,.{digits}f}"


def _with_shares(rows: list, total_micro: int) -> list:
    """Each row with its share of the total cost, ready to quote ("84%"; "<1%" for a sliver), so the model never works
    a percentage out itself."""
    for row in rows:
        micro = round((row.get("cost_usd") or 0) * 1_000_000)
        share = (micro / total_micro * 100) if total_micro else 0
        row["share"] = "<1%" if 0 < share < 1 else f"{round(share)}%"
    return rows


def _money(totals: dict) -> dict:
    return {"calls": totals["calls"], "failed_calls": totals["failed_calls"], "input_tokens": totals["input_tokens"],
            "output_tokens": totals["output_tokens"], "cost": usd_text(totals["cost_micro_usd"]),
            "cost_usd": _usd(totals["cost_micro_usd"])}


def _day(value, name: str) -> date | None:
    if value in (None, ""):
        return None
    try:
        return date.fromisoformat(str(value))
    except ValueError:
        raise ToolError(f"`{name}` must be a date as YYYY-MM-DD.") from None


def _period(args: dict) -> Period:
    """`from` and `to`, IST days; this month to today when they're left out."""
    today = datetime.now(IST).date()
    start = _day(args.get("from"), "from") or today.replace(day=1)
    end = _day(args.get("to"), "to") or today
    if end < start:
        raise ToolError("`to` is before `from`.")
    if (end - start).days >= MOST_DAYS:
        raise ToolError(f"A period can be at most {MOST_DAYS} days.")
    return Period(start, end)


def _firm(args: dict, firms: Firms):
    if not args.get("firm"):
        return None
    found = firms.resolve(args["firm"])
    if found is None:
        raise ToolError("Unknown firm placeholder. Call list_firms for the placeholders.")
    return found


def _period_json(period: Period) -> dict:
    return {"from": period.start.isoformat(), "to": period.end.isoformat()}


def _previous(period: Period) -> Period:
    """What `period` compares with: a period from the 1st within one month (this month so far, a whole month) against the
    same days of the month before (Nov 1–27 against Oct 1–27), anything else against the same number of days just
    before it (the last 7 days against the 7 before)."""
    if period.start.day == 1 and (period.start.year, period.start.month) == (period.end.year, period.end.month):
        last_of_previous = period.start - timedelta(days=1)
        start = last_of_previous.replace(day=1)
        return Period(start, start.replace(day=min(period.end.day, last_of_previous.day)))
    days = (period.end - period.start).days + 1
    end = period.start - timedelta(days=1)
    return Period(end - timedelta(days=days - 1), end)


def _change(now: float, before: float) -> str:
    """How `now` compares with `before`, ready to quote: "+65%", "-20%", "no change", or "new" when before was nothing."""
    if not before:
        return "new" if now else "no change"
    percent = round((now - before) / before * 100)
    return "no change" if percent == 0 else f"{percent:+d}%"


def _firm_rows(db) -> list:
    return db.execute(text("""
        SELECT f.id, f.status, f.seat_limit, f.candidate_limit, (f.created_at AT TIME ZONE 'Asia/Kolkata')::date AS created,
               p.name AS plan, p.id AS plan_id,
               (SELECT count(*) FROM users u WHERE u.firm_id = f.id AND u.is_active AND u.role = 'BDE') AS bdes,
               (SELECT count(*) FROM invites i WHERE i.firm_id = f.id AND i.status = 'PENDING' AND i.role = 'BDE'
                  AND i.expires_at > now()) AS pending_bde_invites,
               (SELECT count(*) FROM candidates c WHERE c.firm_id = f.id) AS candidates,
               (SELECT count(*) FROM candidates c WHERE c.firm_id = f.id AND c.bde_id IS NOT NULL
                  AND c.status IN :working) AS candidates_in_limit,
               p.seat_limit AS plan_seat_limit, p.candidate_limit AS plan_candidate_limit,
               f.primary_timezone, f.client_timezone, f.work_start, f.work_end,
               (now() - f.created_at) > interval '7 days' AS older_than_a_week,
               (SELECT count(*) FROM users u WHERE u.firm_id = f.id AND u.is_active AND u.role = 'OWNER') AS owners,
               (SELECT CASE WHEN count(*) = 0 THEN NULL WHEN bool_or(i.expires_at > now()) THEN 'invite pending' ELSE 'invite expired' END
                  FROM invites i WHERE i.firm_id = f.id AND i.role = 'OWNER' AND i.status = 'PENDING') AS owner_invite,
               (SELECT count(*) FROM users u WHERE u.firm_id = f.id AND u.is_active
                  AND u.last_active_at > now() - interval '7 days') AS users_active_last_7_days
        FROM firms f LEFT JOIN plans p ON p.id = f.plan_id ORDER BY f.created_at""").bindparams(bindparam("working", expanding=True)),
        {"working": list(WORKING_STATUSES)}).mappings().all()


def _last_activity(db) -> dict:
    """Each firm's newest entry's date, as the Firms page works it out (src/lib/derive/platform.ts lastActivityAt)."""
    return dict(db.query(ActivityEntry.firm_id, func.max(ActivityEntry.created_at))
                .filter(ActivityEntry.firm_id.isnot(None)).group_by(ActivityEntry.firm_id).all())


# ── The tools ────────────────────────────────────────────────────────────────────────────────────────────────────────

def list_firms(db, firms: Firms, args: dict) -> dict:
    roles = {}
    for row in db.execute(text("SELECT firm_id, role, count(*) FILTER (WHERE is_active) AS active, "
                               "count(*) FILTER (WHERE NOT is_active) AS disabled FROM users GROUP BY firm_id, role")):
        roles.setdefault(row.firm_id, {})[row.role] = {"active": row.active, "disabled": row.disabled}
    invites = {}
    for row in db.execute(text("SELECT firm_id, role, count(*) AS n FROM invites WHERE status = 'PENDING' "
                               "AND expires_at > now() AND firm_id IS NOT NULL GROUP BY firm_id, role")):
        invites.setdefault(row.firm_id, {})[row.role] = row.n
    rows, last_activity = _firm_rows(db), _last_activity(db)
    statuses = {}
    for row in rows:
        statuses[row["status"]] = statuses.get(row["status"], 0) + 1
    return {"firms_total": len(rows), "firms_by_status": statuses, "firms": [{
        "firm": firms.placeholder(row["id"]), "status": row["status"], "plan": row["plan"],
        "seats_used": row["bdes"] + row["pending_bde_invites"], "seat_limit": row["seat_limit"],
        "bdes": row["bdes"], "pending_bde_invites": row["pending_bde_invites"],
        "candidates": row["candidates"], "candidates_in_limit": row["candidates_in_limit"],
        "candidate_limit": row["candidate_limit"],
        "users_by_role": roles.get(row["id"], {}), "created": row["created"].isoformat(),
        "owner": "active" if row["owners"] else (row["owner_invite"] or "none"),
        "custom_limits": (row["seat_limit"], row["candidate_limit"]) != (row["plan_seat_limit"], row["plan_candidate_limit"]),
        "last_activity": (last_activity[row["id"]].astimezone(IST).strftime("%Y-%m-%d %H:%M IST")
                          if row["id"] in last_activity else None),
        "users_active_last_7_days": row["users_active_last_7_days"],
        "pending_invites_by_role": invites.get(row["id"], {}),
        "onboarding_stalled": row["status"] == "ONBOARDING" and bool(row["older_than_a_week"]),
        "work_hours": f"{row['work_start']:%H:%M}-{row['work_end']:%H:%M}" if row["work_start"] else None,
        "primary_timezone": row["primary_timezone"], "client_timezone": row["client_timezone"],
    } for row in rows]}


def ai_spend_tool(db, firms: Firms, args: dict) -> dict:
    period, firm = _period(args), _firm(args, firms)
    group = args.get("group_by") or "use_case"
    if group not in GROUPS:
        raise ToolError(f"`group_by` is one of {', '.join(GROUPS)}.")
    use_case = args.get("use_case")
    if use_case is not None and use_case not in FILTERS:
        raise ToolError(f"`use_case` is one of {', '.join(FILTERS)}.")
    spend = ai_spend(db, period, firm, scope="firms",          # platform cost is platform_spend's, never this tool's
                     use_case=FILTERS[use_case] if use_case else None)
    out = {"period": _period_json(period), "covers": (args.get("firm") or "every firm")
           + (f", {USE_CASE_LABELS[FILTERS[use_case]]} only" if use_case else ""), "total": _money(spend["total"])}
    before = ai_spend(db, _previous(period), firm, scope="firms", use_case=FILTERS[use_case] if use_case else None)["total"]
    out["previous_period"] = {**_period_json(_previous(period)), "cost": usd_text(before["cost_micro_usd"]),
                              "calls": before["calls"],
                              "change_in_cost": _change(spend["total"]["cost_micro_usd"], before["cost_micro_usd"])}
    if use_case == "search_titles":
        out["note"] = "No job search source is paid: the AI search titles are job search's only cost."
    total_micro = spend["total"]["cost_micro_usd"]
    if group == "use_case":
        out["by_use_case"] = _with_shares([{"use_case": USE_CASE_LABELS[r["use_case"]], **_money(r)}
                                           for r in spend["by_use_case"]], total_micro)
    elif group == "firm":
        out["by_firm"] = _with_shares([{"firm": firms.placeholder(r["firm_id"]) or "PLATFORM (no firm)", **_money(r)}
                                       for r in spend["by_firm"]], total_micro)
    elif group == "model":
        out["by_model"] = _with_shares([{"model": r["model_id"], **_money(r)} for r in spend["by_model"]], total_micro)
    elif group == "preset":
        out["by_preset"] = [{"use_case": USE_CASE_LABELS[r["use_case"]], "preset": r["preset_name"], "version": r["version"], **_money(r)}
                            for r in spend["by_preset"]]
    elif group == "day":
        out["by_day"] = [{"date": r["date"], **_money(r)} for r in spend["by_day"]]
    return out


PLATFORM_GROUPS = ("use_case", "model", "day", "none")
TESTED = ("resume_parse", "resume_tailor", "search_titles", "email_classification", "admin_assistant")
_MODULE_LABELS = {"resume_parse": "Résumé parsing", "resume_tailor": "Résumé tailoring", "search_titles": "Search titles",
                  "email_classification": "Email classification", "admin_assistant": "Admin assistant"}


def _platform_label(purpose: str) -> str:
    """A platform call's use case: a preset test names what it tested ("Preset tests: Résumé parsing")."""
    if purpose.startswith("preset_test:"):
        return "Preset tests: " + _MODULE_LABELS.get(purpose.split(":", 1)[1], purpose.split(":", 1)[1])
    return _MODULE_LABELS.get(purpose, "Other")


def platform_spend(db, firms: Firms, args: dict) -> dict:
    """Platform cost only: AI charged to no firm (preset tests, this assistant). Its own tool, so it can't be mixed
    into the firms' totals."""
    period = _period(args)
    group = args.get("group_by") or "use_case"
    if group not in PLATFORM_GROUPS:
        raise ToolError(f"`group_by` is one of {', '.join(PLATFORM_GROUPS)}.")
    if args.get("use_case") and group in ("model", "day"):
        raise ToolError("With `use_case`, group by use_case or none; by model or day covers all platform cost.")
    use_case = args.get("use_case")
    if use_case is not None and use_case not in TESTED:
        raise ToolError(f"`use_case` is one of {', '.join(TESTED)}.")
    purposes = [f"preset_test:{use_case}"] if use_case and use_case != "admin_assistant" else (
        ["admin_assistant"] if use_case else None)
    spend = ai_spend(db, period, None, scope="platform")
    rows = db.execute(text(
        "SELECT purpose, count(*) AS calls, count(*) FILTER (WHERE NOT success) AS failed_calls, "
        "coalesce(sum(input_tokens), 0) AS input_tokens, coalesce(sum(output_tokens), 0) AS output_tokens, "
        "0 AS cache_read_tokens, 0 AS cache_write_tokens, "
        "coalesce(sum(round(cost_usd * 1000000)), 0)::bigint AS cost_micro_usd FROM llm_call_log "
        "WHERE firm_id IS NULL AND created_at >= :since AND created_at < :until GROUP BY purpose ORDER BY cost_micro_usd DESC"),
        {"since": period.since, "until": period.until}).mappings().all()
    parts = [{"use_case": _platform_label(r["purpose"]), **_money(r)} for r in rows
             if purposes is None or r["purpose"] in purposes]
    total = spend["total"] if purposes is None else {k: sum(r[k] for r in rows if r["purpose"] in purposes)
                                                      for k in ("calls", "failed_calls", "input_tokens", "output_tokens",
                                                                "cache_read_tokens", "cache_write_tokens", "cost_micro_usd")}
    out = {"period": _period_json(period), "covers": "platform cost: charged to no firm (preset tests, this assistant)"
           + (f", {parts[0]['use_case'] if parts else use_case} only" if use_case else ""), "total": _money(total)}
    before = ai_spend(db, _previous(period), None, scope="platform")["total"]
    if not use_case:
        out["previous_period"] = {**_period_json(_previous(period)), "cost": usd_text(before["cost_micro_usd"]),
                                  "change_in_cost": _change(total["cost_micro_usd"], before["cost_micro_usd"])}
    if not use_case:            # its two parts, always named: "preset tests" is never read off the whole total
        tests = sum(r["cost_micro_usd"] for r in rows if r["purpose"].startswith("preset_test:"))
        out["preset_tests_cost"] = usd_text(tests)
        out["this_assistant_cost"] = usd_text(sum(r["cost_micro_usd"] for r in rows if r["purpose"] == "admin_assistant"))
    if group == "use_case":
        out["by_use_case"] = _with_shares(parts, total["cost_micro_usd"])
    elif group == "model":
        out["by_model"] = [{"model": r["model_id"], **_money(r)} for r in spend["by_model"]]
    elif group == "day":
        out["by_day"] = [{"date": r["date"], **_money(r)} for r in spend["by_day"]]
    return out


def tailoring_summary(db, firms: Firms, args: dict) -> dict:
    period, firm = _period(args), _firm(args, firms)
    cost = next((r["cost_micro_usd"] for r in ai_spend(db, period, firm)["by_use_case"]
                 if r["use_case"] == "RESUME_TAILOR"), 0)
    runs = tailorings(db, period, firm, cost)
    reasons = db.execute(text(
        "SELECT coalesce(meta->>'error_code', 'unknown') AS reason, count(*) AS n FROM job_runs "
        "WHERE job_type = 'resume_tailor' AND status = 'failed' AND started_at >= :since AND started_at < :until"
        + (" AND firm_id = :firm" if firm else "") + " GROUP BY reason"),
        {"since": period.since, "until": period.until, "firm": firm}).mappings().all()
    seconds = db.execute(text(
        "SELECT avg(duration_seconds) FROM job_runs WHERE job_type = 'resume_tailor' AND status = 'completed' "
        "AND started_at >= :since AND started_at < :until" + (" AND firm_id = :firm" if firm else "")),
        {"since": period.since, "until": period.until, "firm": firm}).scalar()
    before = tailorings(db, _previous(period), firm, 0)
    return {"period": _period_json(period), "firm": args.get("firm") or "all firms",
            "previous_period": {**_period_json(_previous(period)), "completed": before["completed"],
                                "failed": before["failed"], "change_in_completed": _change(runs["completed"], before["completed"])},
            "completed": runs["completed"], "failed": runs["failed"],
            "failed_by_reason": {r["reason"]: r["n"] for r in reasons},
            "average_seconds_completed": round(float(seconds), 1) if seconds is not None else None,
            "tailoring_ai_cost": usd_text(cost),
            "cost_per_completed_tailoring": usd_text(runs["cost_per_completed_micro_usd"])}


def search_summary(db, firms: Firms, args: dict) -> dict:
    period, firm = _period(args), _firm(args, firms)
    titles = next((r["cost_micro_usd"] for r in ai_spend(db, period, firm)["by_use_case"]
                   if r["use_case"] == "SEARCH_TITLES"), 0)
    search = search_usage(db, period, firm, titles)
    before = search_usage(db, _previous(period), firm)
    return {"period": _period_json(period), "firm": args.get("firm") or "all firms",
            "previous_period": {**_period_json(_previous(period)), "searches": before["searches"],
                                "jobs_found": before["found"], "change_in_searches": _change(search["searches"], before["searches"])},
            "searches": search["searches"], "failed_searches": search["failed_searches"],
            "extension_captures": search["captures"], "jobs_found": search["found"], "jobs_kept": search["saved"],
            "by_source": search["by_source"],
            "by_firm": [{"firm": firms.placeholder(r["firm_id"]), "searches": r["searches"], "jobs_found": r["found"],
                         "jobs_kept": r["saved"]} for r in search["by_firm"]],
            "paid_search_sources": "none: search costs only its AI search titles",
            "search_titles_ai_cost": usd_text(titles)}


_ACTIVITY = {
    "candidates_added": "SELECT firm_id, count(*) AS n FROM candidates WHERE created_at >= :since AND created_at < :until",
    "base_resumes_added": "SELECT firm_id, count(*) AS n FROM resumes WHERE category = 'BASE' AND version = 1 "
                          "AND created_at >= :since AND created_at < :until",
    "resume_versions_saved": "SELECT firm_id, count(*) AS n FROM resumes WHERE category = 'BASE' AND version > 1 "
                             "AND created_at >= :since AND created_at < :until",
    "tailored_resumes": "SELECT firm_id, count(*) AS n FROM resumes WHERE category = 'TAILORED' "
                        "AND created_at >= :since AND created_at < :until",
    "jobs_saved": "SELECT firm_id, count(*) AS n FROM job_postings WHERE created_at >= :since AND created_at < :until",
    "applications_submitted": "SELECT firm_id, count(*) AS n FROM applications WHERE applied_at >= :since "
                              "AND applied_at < :until",
    "emails_classified": "SELECT firm_id, count(*) AS n FROM email_classifications WHERE created_at >= :since "
                         "AND created_at < :until",
    "job_searches": "SELECT firm_id, count(*) AS n FROM scrape_jobs WHERE kind = 'search' AND created_at >= :since "
                    "AND created_at < :until",
}


def activity_summary(db, firms: Firms, args: dict) -> dict:
    period, firm = _period(args), _firm(args, firms)
    params = {"since": period.since, "until": period.until, "firm": firm}
    earlier = _previous(period)
    before_params = {"since": earlier.since, "until": earlier.until, "firm": firm}
    totals, by_firm, before = {}, {}, {}
    for name, sql in _ACTIVITY.items():
        rows = db.execute(text(sql + (" AND firm_id = :firm" if firm else "") + " GROUP BY firm_id"), params).all()
        totals[name] = sum(row.n for row in rows)
        for row in rows:
            by_firm.setdefault(firms.placeholder(row.firm_id), {})[name] = row.n
        before[name] = sum(row.n for row in db.execute(
            text(sql + (" AND firm_id = :firm" if firm else "") + " GROUP BY firm_id"), before_params).all())
    return {"period": _period_json(period), "firm": args.get("firm") or "all firms", "totals": totals,
            "previous_period": {**_period_json(earlier), "totals": before,
                                "change": {name: _change(totals[name], before[name]) for name in totals}},
            "by_firm": [{"firm": key, **values} for key, values in by_firm.items()]}


def plans_summary(db, firms: Firms, args: dict) -> dict:
    rows = _firm_rows(db)
    plans = db.execute(text("SELECT id, name, seat_limit, candidate_limit, is_active, features FROM plans ORDER BY name")).mappings()
    return {
        "plans": [{"plan": p["name"], "seat_limit": p["seat_limit"], "candidate_limit": p["candidate_limit"],
                   "features": p["features"] or [], "is_active": p["is_active"],
                   "firms_on_plan": sum(1 for r in rows if r["plan_id"] == p["id"])}
                  for p in plans],
        "firms_at_or_over_seat_limit": [
            {"firm": firms.placeholder(r["id"]), "seats_used": r["bdes"] + r["pending_bde_invites"],
             "seat_limit": r["seat_limit"]}
            for r in rows if r["seat_limit"] is not None and r["bdes"] + r["pending_bde_invites"] >= r["seat_limit"]],
        "firms_at_or_over_candidate_limit": [
            {"firm": firms.placeholder(r["id"]), "candidates_in_limit": r["candidates_in_limit"],
             "candidate_limit": r["candidate_limit"]}
            for r in rows if r["candidate_limit"] is not None and r["candidates_in_limit"] >= r["candidate_limit"]],
    }


def ai_setup(db, firms: Firms, args: dict) -> dict:
    from backend.ai import store
    from backend.ai.modules import PRESET_MODULES
    from backend.api.routes_ai_presets import LIMITS, _limit
    from backend.models.ai_presets import AiModel
    use_cases = []
    for key, module in PRESET_MODULES.items():
        found = store.active_preset(db, key)
        use_cases.append({"use_case": key, "label": module.label, **(
            {"active_preset": found[0].name, "version": found[1].version, "model": found[1].model_id,
             "reasoning_effort": found[1].effort or "off"} if found else {"active_preset": None})})
    return {"use_cases": use_cases,
            "approved_models": [m.model_id for m in db.query(AiModel).filter(AiModel.is_hidden.is_(False))],
            "running_at_once_per_backend_process": {name: _limit(db, name) for name in LIMITS}}


def preset_history(db, firms: Firms, args: dict) -> dict:
    from backend.ai import store
    from backend.models.ai_presets import AiPresetVersion
    use_case = args.get("use_case")
    if use_case not in USE_CASES:
        raise ToolError(f"`use_case` is one of {', '.join(USE_CASES)}.")
    found = store.active_preset(db, use_case)
    if found is None:
        return {"use_case": use_case, "active_preset": None, "versions": []}
    rows = (db.query(AiPresetVersion).filter(AiPresetVersion.preset_id == found[0].id)
            .order_by(AiPresetVersion.version.desc()).limit(MOST_VERSIONS + 1).all())
    versions = []
    for row, before in zip(rows, [*rows[1:], None]):
        prompts, earlier = row.prompts or {}, (before.prompts or {}) if before else None
        versions.append({"version": row.version, "in_use": row.version == found[1].version, "saved": row.created_at.astimezone(IST).strftime("%Y-%m-%d %H:%M IST"),
                         "model": row.model_id, "reasoning_effort": row.effort or "off",
                         "changed_prompts": sorted(k for k in set(prompts) | set(earlier or {})
                                                   if earlier is None or prompts.get(k) != earlier.get(k)),
                         "model_changed": bool(before and before.model_id != row.model_id)})
    return {"use_case": use_case, "active_preset": found[0].name, "version_in_use": found[1].version,
            "versions": versions[:MOST_VERSIONS]}


def audit_summary(db, firms: Firms, args: dict) -> dict:
    period, firm = _period(args), _firm(args, firms)
    entries = db.query(ActivityEntry.firm_id, ActivityEntry.action, ActivityEntry.entity_type, func.count().label("n")) \
        .filter(ActivityEntry.created_at >= period.since, ActivityEntry.created_at < period.until)
    if firm:
        entries = entries.filter(ActivityEntry.firm_id == firm)
    rows = entries.group_by(ActivityEntry.firm_id, ActivityEntry.action, ActivityEntry.entity_type).all()
    by_action, by_entity, by_firm = {}, {}, {}
    for row in rows:
        by_action[row.action] = by_action.get(row.action, 0) + row.n
        by_entity[row.entity_type] = by_entity.get(row.entity_type, 0) + row.n
        where = firms.placeholder(row.firm_id) or "PLATFORM"
        by_firm[where] = by_firm.get(where, 0) + row.n
    return {"period": _period_json(period), "firm": args.get("firm") or "all firms and platform",
            "events": sum(by_action.values()), "by_action": _largest_first(by_action),
            "by_record_type": _largest_first(by_entity), "by_firm": _largest_first(by_firm)}


def _largest_first(counts: dict) -> dict:
    """Counts in order, largest first, so the model reads a ranking and never sorts one itself."""
    return dict(sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])))


def system_status(db, firms: Firms, args: dict) -> dict:
    day = {"since": datetime.now(IST) - timedelta(hours=24)}
    jobs = db.execute(text(
        "SELECT job_type, count(*) AS runs, count(*) FILTER (WHERE status = 'failed') AS failed, "
        "count(*) FILTER (WHERE status = 'running') AS running FROM job_runs WHERE started_at >= :since "
        "GROUP BY job_type ORDER BY job_type"), day).mappings().all()
    last = {row.job_type: row for row in db.execute(text(
        "SELECT DISTINCT ON (job_type) job_type, status, started_at FROM job_runs ORDER BY job_type, started_at DESC"))}
    ai_failures = db.execute(text(
        f"SELECT {_USE_CASE_SQL} AS use_case, count(*) AS n FROM llm_call_log l WHERE NOT l.success "
        "AND l.created_at >= :since GROUP BY use_case"), day).all()
    search_errors = db.execute(text("SELECT count(*) FROM scrape_jobs WHERE state = 'error' AND created_at >= :since"),
                               day).scalar()
    return {"window": "the last 24 hours",
            "scheduled_job_runs_total": sum(r["runs"] for r in jobs),
            "scheduled_job_failures_total": sum(r["failed"] for r in jobs),
            "scheduled_jobs": [{"job_type": r["job_type"], "runs": r["runs"], "failed": r["failed"],
                                "running_now": r["running"]} for r in jobs],
            "last_run_of_each_job": {k: {"status": v.status,
                                         "started": v.started_at.astimezone(IST).strftime("%Y-%m-%d %H:%M IST")}
                                     for k, v in last.items()},
            "failed_ai_calls_by_use_case": {USE_CASE_LABELS[r.use_case]: r.n for r in ai_failures},
            "failed_job_searches": search_errors}


def pending_requests(db, firms: Firms, args: dict) -> dict:
    resets = db.execute(text(
        "SELECT count(*) AS n, count(*) FILTER (WHERE is_platform_approval) AS for_super_admin, min(created_at) AS oldest "
        "FROM password_reset_requests WHERE status = 'PENDING' AND expires_at > now()")).mappings().one()
    invites = db.execute(text("SELECT role, count(*) AS n FROM invites WHERE status = 'PENDING' AND expires_at > now() "
                              "GROUP BY role")).all()
    oldest = resets["oldest"]
    return {"password_recovery_requests_waiting": resets["n"],
            "of_them_for_a_super_admin": resets["for_super_admin"],
            "oldest_waiting_hours": round((datetime.now(IST) - oldest).total_seconds() / 3600, 1) if oldest else None,
            "pending_invites_by_role": {row.role: row.n for row in invites}}


def team_summary(db, firms: Firms, args: dict) -> dict:
    staff = db.execute(text("SELECT count(*) FILTER (WHERE is_active) AS active, count(*) FILTER (WHERE NOT is_active) "
                            "AS disabled FROM platform_users")).mappings().one()
    users = db.execute(text("SELECT role, count(*) FILTER (WHERE is_active) AS active, count(*) FILTER (WHERE NOT "
                            "is_active) AS disabled FROM users GROUP BY role")).all()
    statuses = db.execute(text("SELECT status, count(*) AS n FROM firms GROUP BY status")).all()
    staff_invites = db.execute(text("SELECT count(*) FROM invites WHERE firm_id IS NULL AND status = 'PENDING' "
                                    "AND expires_at > now()")).scalar()
    return {"benchq_staff_accounts": dict(staff), "firm_users_by_role": {r.role: {"active": r.active,
                                                                                 "disabled": r.disabled} for r in users},
            "firm_users_active_total": sum(r.active for r in users),
            "firms_by_status": {r.status: r.n for r in statuses}, "firms_total": sum(r.n for r in statuses),
            "pending_staff_invites": staff_invites}


def support_views(db, firms: Firms, args: dict) -> dict:
    """Super Admins' read-only support views of firms: going now, and started in a period. Never who or why."""
    period, firm = _period(args), _firm(args, firms)
    active = db.execute(text("SELECT firm_id, count(*) AS n FROM support_views WHERE ended_at IS NULL AND expires_at > now()"
                             + (" AND firm_id = :firm" if firm else "") + " GROUP BY firm_id"), {"firm": firm}).all()
    started = db.execute(text(
        "SELECT firm_id, count(*) AS n, avg(extract(epoch FROM (coalesce(ended_at, least(expires_at, now())) - started_at)) / 60) "
        "AS minutes FROM support_views WHERE started_at >= :since AND started_at < :until"
        + (" AND firm_id = :firm" if firm else "") + " GROUP BY firm_id"),
        {"since": period.since, "until": period.until, "firm": firm}).all()
    return {"period": _period_json(period), "firm": args.get("firm") or "all firms",
            "going_now": sum(r.n for r in active),
            "going_now_by_firm": {firms.placeholder(r.firm_id): r.n for r in active},
            "started_in_period": sum(r.n for r in started),
            "started_by_firm": {firms.placeholder(r.firm_id): r.n for r in started},
            "average_minutes": round(sum(float(r.minutes or 0) * r.n for r in started) / sum(r.n for r in started), 1)
            if started else None}


# ── What the model is told ───────────────────────────────────────────────────────────────────────────────────────────

_PERIOD = {"from": {"type": "string", "description": "First IST day, YYYY-MM-DD. Default: the 1st of this month."},
           "to": {"type": "string", "description": "Last IST day, YYYY-MM-DD, included. Default: today."}}
_FIRM = {"firm": {"type": "string", "description": "A firm placeholder from list_firms (FIRM-XXXXXX). Leave out for "
                                                   "every firm."}}


def _spec(name: str, description: str, properties: dict | None = None, required: tuple = ()) -> dict:
    return {"type": "function", "function": {"name": name, "description": description, "parameters": {
        "type": "object", "properties": properties or {}, "required": list(required), "additionalProperties": False}}}


TOOLS = {
    "list_firms": (list_firms, _spec(
        "list_firms", "How many firms in all and by status, then every client firm: its placeholder, status, plan, seats used (active BDEs plus pending BDE "
        "invites) and limit, candidates (every one, and those counting toward the limit: assigned to a BDE and on bench, interviewing or at offer) and limit, custom limits (yes when they differ from the plan's), users by role, "
        "users active in the last 7 days, pending invites by role, its owner (active, invite pending, invite expired or "
        "none), last activity, whether onboarding has stalled (onboarding over 7 days), work hours, time zones and "
        "when it was created. Per firm: for counts across every firm (users by role, firms by status) call "
        "team_summary, and for firms over a limit plans_summary, never add these rows up yourself.")),
    "ai_spend": (ai_spend_tool, _spec(
        "ai_spend", "The firms' AI calls, failures, tokens and cost for a period (never platform cost), with the "
        "total and one grouping: use_case, firm, model, preset (version), day or none. With `use_case`, only that use "
        "case: e.g. use_case resume_parse with group_by firm is the parser's cost per firm.",
        {**_PERIOD, **_FIRM, "group_by": {"type": "string", "enum": list(GROUPS)},
         "use_case": {"type": "string", "enum": list(FILTERS), "description": "Only this use case's cost."}})),
    "platform_spend": (platform_spend, _spec(
        "platform_spend", "Platform cost only: AI charged to no firm (preset tests and this assistant's own questions) "
        "for a period: the total, `preset_tests_cost` and `this_assistant_cost` apart, and one grouping: use_case, "
        "model, day or none. Asked about preset tests, answer with preset_tests_cost, never the total. Only when the admin asks about "
        "platform cost, preset tests or this assistant's cost directly. Preset tests are split by what they tested. The Usage page shows "
        "it under its Platform option.",
        {**_PERIOD, "group_by": {"type": "string", "enum": list(PLATFORM_GROUPS)},
         "use_case": {"type": "string", "enum": list(TESTED), "description": "Only the preset tests of this use case, "
                      "or admin_assistant for this assistant's own cost."}})),
    "tailoring_summary": (tailoring_summary, _spec(
        "tailoring_summary", "Résumé tailorings in a period: completed, failed and why, average time, their AI cost "
        "and the cost per completed tailoring.", {**_PERIOD, **_FIRM})),
    "search_summary": (search_summary, _spec(
        "search_summary", "Job searches in a period: searches, failures, extension captures, jobs found and kept, by "
        "source and by firm, and the AI search-title cost (search's only cost).", {**_PERIOD, **_FIRM})),
    "activity_summary": (activity_summary, _spec(
        "activity_summary", "What firms did in a period: candidates added, base résumés uploaded, résumé versions "
        "saved, tailored résumés, jobs saved, applications submitted, emails classified and job searches; totals and "
        "per firm.", {**_PERIOD, **_FIRM})),
    "plans_summary": (plans_summary, _spec(
        "plans_summary", "The plans with their seat and candidate limits, features and how many firms are on each, and the "
        "firms at or over their seat or candidate limit.")),
    "ai_setup": (ai_setup, _spec(
        "ai_setup", "Each AI use case's active preset, version, model and reasoning effort; the approved models; how "
        "many tailorings and parses run at once.")),
    "preset_history": (preset_history, _spec(
        "preset_history", "The versions of a use case's active preset, newest first: which one is in use (an older "
        "one can be chosen), when each was saved, its model, and which prompts changed from the version before.",
        {"use_case": {"type": "string", "enum": list(USE_CASES)}}, ("use_case",))),
    "audit_summary": (audit_summary, _spec(
        "audit_summary", "Audit-log events in a period, counted by action (LOGIN is a sign-in: use it for how "
        "many logins), by record type and by firm (PLATFORM: BenchQ staff's own).", {**_PERIOD, **_FIRM})),
    "system_status": (system_status, _spec(
        "system_status", "The last 24 hours: scheduled job runs and failures in total and per job, runs going "
        "now, every job's last run, failed AI calls by use case and failed job searches.")),
    "pending_requests": (pending_requests, _spec(
        "pending_requests", "Password-recovery requests waiting (and how many need a Super Admin, the oldest's age) "
        "and pending invites by role.")),
    "team_summary": (team_summary, _spec(
        "team_summary", "Totals across every firm: firm users by role (how many BDEs, managers, owners, "
        "viewers) and in all, firms by status and in all; BenchQ staff accounts, active and disabled, and pending staff "
        "invites.")),
    "support_views": (support_views, _spec(
        "support_views", "Super Admins' read-only support views of firms: how many are going now and how many started "
        "in a period, per firm, and their average length in minutes. Never who opened one or why.",
        {**_PERIOD, **_FIRM})),
}
SPECS = [spec for _, spec in TOOLS.values()]


def run_tool(db, firms: Firms, name: str, arguments: str) -> dict:
    """One tool call's result; any failure is a result the model can read, never an exception."""
    if name not in TOOLS:
        return {"error": f"There is no tool {name!r}."}
    try:
        args = json.loads(arguments or "{}")
        if not isinstance(args, dict):
            raise ToolError("The arguments must be a JSON object.")
        return TOOLS[name][0](db, firms, args)
    except json.JSONDecodeError:
        return {"error": "The arguments weren't valid JSON."}
    except ToolError as e:
        return {"error": str(e)}
    except Exception as e:      # a bug: logged by type only, the model told it failed
        logger.warning("assistant tool failed tool=%s %s", name, type(e).__name__)
        db.rollback()
        return {"error": "This tool failed. Answer from the other tools, or say this part isn't available."}
