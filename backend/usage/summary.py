"""AI spend and search activity for a period (docs/02 §3.2 UsageSummary; Phase S, restarted 2026-11-27).

The one place these numbers are worked out: the /admin/usage page reads them through routes_usage.py, and the admin
assistant's tools read the same functions, so a figure on the page and in the chat can't differ. Everything is
summed from `llm_call_log`, `job_runs` and `scrape_jobs` at request time, never stored (CLAUDE.md).

Periods are IST calendar days, both ends included (S11). Cost is micro-US-dollars, each row rounded before it is
summed (S3). No firm means every firm plus platform cost (preset tests, the assistant: no firm, 08 Q16).
"""
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import text

IST = ZoneInfo("Asia/Kolkata")
MOST_DAYS = 400                      # 13 months of rows are kept (S7); a longer period reads nothing more

# llm_call_log.purpose -> the contract's use case (docs/02 §3.2 AiUsage).
USE_CASES = {"resume_tailor": "RESUME_TAILOR", "resume_parse": "RESUME_PARSE", "search_titles": "SEARCH_TITLES",
             "email_classification": "EMAIL_CLASSIFY", "admin_assistant": "ADMIN_ASSISTANT"}
PRESET_TEST_PREFIX = "preset_test:"

# The use case as SQL, from the purpose: the same mapping as use_case_of().
_USE_CASE_SQL = ("CASE " + " ".join(f"WHEN l.purpose = '{purpose}' THEN '{case}'" for purpose, case in USE_CASES.items())
                 + f" WHEN l.purpose LIKE '{PRESET_TEST_PREFIX}%' THEN 'PRESET_TEST' ELSE 'OTHER' END")
_TOTALS_SQL = """count(*) AS calls,
    count(*) FILTER (WHERE NOT l.success) AS failed_calls,
    coalesce(sum(l.input_tokens), 0) AS input_tokens,
    coalesce(sum(l.output_tokens), 0) AS output_tokens,
    coalesce(sum(l.cache_read_tokens), 0) AS cache_read_tokens,
    coalesce(sum(l.cache_write_tokens), 0) AS cache_write_tokens,
    coalesce(sum(round(l.cost_usd * 1000000)), 0)::bigint AS cost_micro_usd"""
TOTAL_KEYS = ("calls", "failed_calls", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens",
              "cost_micro_usd")


@dataclass(frozen=True)
class Period:
    """IST days `start` to `end`, both included."""
    start: date
    end: date

    @property
    def since(self) -> datetime:
        return datetime.combine(self.start, time.min, tzinfo=IST)

    @property
    def until(self) -> datetime:
        return datetime.combine(self.end + timedelta(days=1), time.min, tzinfo=IST)

    def __post_init__(self):
        if self.end < self.start:
            raise ValueError("The period ends before it starts.")
        if (self.end - self.start).days >= MOST_DAYS:
            raise ValueError(f"A period can be at most {MOST_DAYS} days.")


def _count(value) -> int:
    """A count from a search's metadata, 0 for anything that isn't a whole number."""
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else 0


def _totals(row) -> dict:
    return {key: int(row[key] or 0) for key in TOTAL_KEYS}


def _ai_where(firm_id) -> str:
    return "l.created_at >= :since AND l.created_at < :until" + (" AND l.firm_id = :firm" if firm_id else "")


def ai_spend(db, period: Period, firm_id=None) -> dict:
    """The period's AI calls: the total, and the same totals by use case, firm, model, preset version and IST day."""
    where = _ai_where(firm_id)
    args = {"since": period.since, "until": period.until, "firm": firm_id}

    def grouped(select: str, group: str, order: str, join: str = "") -> list:
        rows = db.execute(text(f"SELECT {select}, {_TOTALS_SQL} FROM llm_call_log l {join} WHERE {where} "
                               f"GROUP BY {group} ORDER BY {order}"), args).mappings().all()
        return [dict(row) for row in rows]

    total = db.execute(text(f"SELECT {_TOTALS_SQL} FROM llm_call_log l WHERE {where}"), args).mappings().one()
    by_firm = grouped("l.firm_id AS firm_id, f.name AS firm_name", "l.firm_id, f.name", "cost_micro_usd DESC",
                      "LEFT JOIN firms f ON f.id = l.firm_id")
    by_preset = grouped(f"{_USE_CASE_SQL} AS use_case, l.preset_id AS preset_id, p.name AS preset_name, "
                        "l.preset_version AS version", "use_case, l.preset_id, p.name, l.preset_version",
                        "cost_micro_usd DESC", "JOIN ai_presets p ON p.id = l.preset_id")
    return {
        "total": _totals(total),
        "by_use_case": [{"use_case": r["use_case"], **_totals(r)}
                        for r in grouped(f"{_USE_CASE_SQL} AS use_case", "use_case", "cost_micro_usd DESC")],
        "by_firm": [{"firm_id": str(r["firm_id"]) if r["firm_id"] else None, "firm_name": r["firm_name"], **_totals(r)}
                    for r in by_firm],
        "by_model": [{"model_id": r["model_id"], **_totals(r)}
                     for r in grouped("l.model AS model_id", "l.model", "cost_micro_usd DESC")],
        "by_preset": [{"use_case": r["use_case"], "preset_id": str(r["preset_id"]), "preset_name": r["preset_name"],
                       "version": r["version"], **_totals(r)} for r in by_preset if r["version"] is not None],
        "by_day": [{"date": r["day"].isoformat(), **_totals(r)}
                   for r in grouped("(l.created_at AT TIME ZONE 'Asia/Kolkata')::date AS day", "day", "day")],
    }


def tailorings(db, period: Period, firm_id=None, tailoring_cost_micro_usd: int = 0) -> dict:
    """Tailorings run in the period, and what one that completed cost on average."""
    row = db.execute(text(
        "SELECT count(*) FILTER (WHERE status = 'completed') AS completed, "
        "count(*) FILTER (WHERE status = 'failed') AS failed FROM job_runs "
        "WHERE job_type = 'resume_tailor' AND started_at >= :since AND started_at < :until"
        + (" AND firm_id = :firm" if firm_id else "")),
        {"since": period.since, "until": period.until, "firm": firm_id}).mappings().one()
    completed = int(row["completed"] or 0)
    return {"completed": completed, "failed": int(row["failed"] or 0),
            "cost_per_completed_micro_usd": round(tailoring_cost_micro_usd / completed) if completed else None}


def search_usage(db, period: Period, firm_id=None, titles_cost_micro_usd: int = 0) -> dict:
    """The period's job searches and extension captures, and what each source found and kept."""
    rows = db.execute(text(
        "SELECT s.firm_id, f.name AS firm_name, s.kind, s.state, s.metadata FROM scrape_jobs s "
        "JOIN firms f ON f.id = s.firm_id WHERE s.created_at >= :since AND s.created_at < :until"
        + (" AND s.firm_id = :firm" if firm_id else "")),
        {"since": period.since, "until": period.until, "firm": firm_id}).mappings().all()
    out = {"searches": 0, "failed_searches": 0, "captures": 0, "found": 0, "saved": 0}
    by_source: dict = {}
    by_firm: dict = {}
    for row in rows:
        if row["kind"] == "capture":
            out["captures"] += 1
            continue
        if row["kind"] != "search":
            continue
        out["searches"] += 1
        out["failed_searches"] += row["state"] == "error"
        counts = (row["metadata"] or {}).get("counts")
        counts = counts if isinstance(counts, dict) else {}
        found, saved = _count(counts.get("found")), _count(counts.get("saved"))
        out["found"] += found
        out["saved"] += saved
        firm = by_firm.setdefault(str(row["firm_id"]), {"firm_id": str(row["firm_id"]), "firm_name": row["firm_name"],
                                                        "searches": 0, "found": 0, "saved": 0})
        firm["searches"] += 1
        firm["found"] += found
        firm["saved"] += saved
        for source, numbers in (counts.get("by_source") or {}).items():
            if not isinstance(numbers, dict):
                continue
            entry = by_source.setdefault(source, {"source": source, "found": 0, "saved": 0, "skipped": 0})
            entry["found"] += _count(numbers.get("found"))
            entry["saved"] += _count(numbers.get("saved"))
            entry["skipped"] += sum(_count(v) for k, v in numbers.items() if k.startswith("skipped_"))
    return {**out, "by_source": sorted(by_source.values(), key=lambda s: -s["found"]),
            "by_firm": sorted(by_firm.values(), key=lambda f: -f["searches"]),
            "titles_cost_micro_usd": titles_cost_micro_usd}


def usage_summary(db, period: Period, firm_id=None) -> dict:
    """The whole UsageSummary for /admin/usage."""
    ai = ai_spend(db, period, firm_id)
    cost_of = {row["use_case"]: row["cost_micro_usd"] for row in ai["by_use_case"]}
    return {
        "period": {"from": period.start.isoformat(), "to": period.end.isoformat()},
        "firm_id": str(firm_id) if firm_id else None,
        "ai": ai,
        "tailorings": tailorings(db, period, firm_id, cost_of.get("RESUME_TAILOR", 0)),
        "search": search_usage(db, period, firm_id, cost_of.get("SEARCH_TITLES", 0)),
    }
