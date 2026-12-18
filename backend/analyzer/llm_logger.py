"""Persist LLM call metrics to the llm_call_log table, and say what the AI did in the activity log. Non-fatal on errors.

An activity row has no firm, so only the Super Admin reads it. A person's call is one row. A scheduled run's calls become
one row for each kind of work, with the totals (`one_row_per_run`), so scoring 80 jobs doesn't write 80 rows.
"""
import contextvars
import logging
import time
import uuid
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass
from typing import Optional
from uuid import UUID

from sqlalchemy import text

from backend.auth import ledger
from backend.models.db import SessionLocal, LlmCallLog
from backend.analyzer.llm_cost import calc_cost

logger = logging.getLogger("jobnavigator.llm_logger")

# purpose -> (who it was, what it did once, what it did `n` times).
_WORK = {
    "score_light": ("Job scoring", "scored 1 job against the résumés", "scored {n} jobs against the résumés"),
    "score_full": ("Job scoring", "scored 1 job against the résumés", "scored {n} jobs against the résumés"),
    "tailor": ("Résumé tailoring", "tailored 1 résumé", "tailored {n} résumés"),
    "email": ("Email reading", "read 1 email", "read {n} emails"),
    "email_classification": ("Email reading", "classified 1 email", "classified {n} emails"),
    "autofill": ("Autofill", "drafted 1 answer", "drafted {n} answers"),
    "cover_letter": ("Cover letters", "wrote 1 cover letter", "wrote {n} cover letters"),
    "resume_parse": ("Résumé reading", "read 1 résumé", "read {n} résumés"),
}


@dataclass
class _Work:
    """What a kind of AI work added up to. `model` is None when more than one model did it."""
    model: Optional[str]
    calls: int = 0
    failed: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    cost: float = 0.0

    def add(self, *, success: bool, usage: dict, cost: float) -> None:
        self.calls += 1
        self.failed += 0 if success else 1
        self.input_tokens += usage.get("input_tokens", 0) or 0
        self.output_tokens += usage.get("output_tokens", 0) or 0
        self.cost += cost or 0.0


class _RunWork:
    def __init__(self):
        self.by_purpose: dict[str, _Work] = {}
        self.is_open = True


_run_work: contextvars.ContextVar[Optional[_RunWork]] = contextvars.ContextVar("llm_run_work", default=None)


def _log_work(purpose: str, work: _Work) -> None:
    actor, once, many = _WORK.get(purpose, (purpose, f"made 1 {purpose} call", f"made {{n}} {purpose} calls"))
    done = once if work.calls == 1 else many.format(n=work.calls)
    failed = f" ({work.failed} failed)" if work.failed else ""
    summary = f"AI agent {done}{failed}: {work.input_tokens:,} tokens in, {work.output_tokens:,} out, ${work.cost:.4f}"
    try:
        db = SessionLocal()
        try:
            ledger.record_automated(db, actor_type="AGENT", actor_name=actor, action="AI_GENERATE", entity_type="llm_call",
                                    entity_id=uuid.uuid4(), entity_label=actor, summary=summary, firm_id=None,
                                    candidate_id=None, model_id=work.model)
            db.commit()
        finally:
            db.close()
    except Exception as e:
        logger.warning(f"LLM activity not logged (non-fatal): {e}")


@contextmanager
def one_row_per_run():
    """The AI calls made inside become one activity row for each kind of work, once the block ends."""
    run = _RunWork()
    token = _run_work.set(run)
    try:
        yield
    finally:
        _run_work.reset(token)
        run.is_open = False     # a task that outlives the run logs its own call
        for purpose, work in run.by_purpose.items():
            _log_work(purpose, work)


def _record_work(purpose: str, model: str, *, success: bool, usage: dict, cost: float) -> None:
    run = _run_work.get()
    if run is not None and run.is_open:
        work = run.by_purpose.setdefault(purpose, _Work(model=model))
        if work.model != model:
            work.model = None           # a fallback model joined in: the row doesn't credit one model with all of it
        work.add(success=success, usage=usage, cost=cost)
        return
    work = _Work(model=model)
    work.add(success=success, usage=usage, cost=cost)
    _log_work(purpose, work)


def _version_now(db, preset_id, preset_version_id) -> Optional[int]:
    """The version's number now. Deleting a version renumbers the ones after it and their logged calls
    (routes_ai_presets.delete_version), so a call that began before a delete is recorded under its version's new number,
    or none when that version went. The preset is locked first, as the delete locks it (FOR UPDATE) before it touches a
    version: the same order on both sides, so the two wait for each other and never deadlock (Abdul's review on #175).
    KEY SHARE is the lock this row's own preset_id reference takes anyway, so nothing else waits on it."""
    preset = preset_id or db.execute(text("SELECT preset_id FROM ai_preset_versions WHERE id = :v"),
                                     {"v": preset_version_id}).scalar()
    if preset is None:
        return None
    db.execute(text("SELECT 1 FROM ai_presets WHERE id = :p FOR KEY SHARE"), {"p": preset})
    return db.execute(text("SELECT version FROM ai_preset_versions WHERE id = :v AND preset_id = :p"),
                      {"v": preset_version_id, "p": preset}).scalar()


def log_llm_call(
    purpose: str,
    provider: str,
    model: str,
    usage: dict,
    duration_ms: int = 0,
    job_id: Optional[UUID] = None,
    success: bool = True,
    error: Optional[str] = None,
    firm_id: Optional[UUID] = None,
    cost_usd: Optional[float] = None,
    db=None,
    preset_id: Optional[UUID] = None,
    preset_version: Optional[int] = None,
    preset_version_id: Optional[UUID] = None,
):
    """Insert a row into llm_call_log; swallows DB errors so logging never breaks scoring. usage: {input_tokens, output_tokens, cache_read_tokens, cache_write_tokens}. `firm_id`: the firm the call was for, so AI spend can be split by firm (Q33); an entry point that knows its firm passes it."""
    # `cost_usd` (optional): a known amount, e.g. the provider's own charge, used instead of the price table.
    # `db` (optional): add the row to the caller's session inside a savepoint and return its id; the caller's
    # transaction is never committed, closed or rolled back here (candidate email classification, PR 4).
    caller_db = db
    try:
        cost = cost_usd if cost_usd is not None else calc_cost(
            provider,
            model,
            input_tokens=usage.get("input_tokens", 0),
            output_tokens=usage.get("output_tokens", 0),
            cache_read_tokens=usage.get("cache_read_tokens", 0),
            cache_write_tokens=usage.get("cache_write_tokens", 0),
        )

        def row_in(session, resolve: bool) -> LlmCallLog:
            return LlmCallLog(
                purpose=purpose,
                provider=provider,
                model=model,
                job_id=job_id,
                firm_id=firm_id,
                input_tokens=usage.get("input_tokens", 0),
                output_tokens=usage.get("output_tokens", 0),
                cache_read_tokens=usage.get("cache_read_tokens", 0),
                cache_write_tokens=usage.get("cache_write_tokens", 0),
                cost_usd=cost,
                duration_ms=duration_ms,
                success=success,
                error=(error[:500] if error else None),  # truncate long error strings
                preset_id=preset_id,
                preset_version=(_version_now(session, preset_id, preset_version_id) if resolve
                                else None if preset_version_id is not None else preset_version),
            )

        # A paid call keeps its row: with its version's number now (twice, as a lock wait can end in a deadlock), else
        # with no version, never with the number it read before a delete may have renumbered it.
        tries = (True, True, False) if preset_version_id is not None else (False,)
        if caller_db is not None:
            for attempt, resolve in enumerate(tries, 1):
                try:
                    with caller_db.begin_nested():
                        row = row_in(caller_db, resolve)
                        caller_db.add(row)
                        caller_db.flush()
                    break
                except Exception as e:
                    if attempt == len(tries):
                        raise
                    logger.warning("llm_call_log: version lookup failed (%s), trying again", type(e).__name__)
            _record_work(purpose, model, success=success, usage=usage, cost=cost)   # for the Super Admin's log
            return row.id
        for attempt, resolve in enumerate(tries, 1):
            db = SessionLocal()
            try:
                db.add(row_in(db, resolve))
                db.commit()
                break
            except Exception as e:
                db.rollback()
                if attempt == len(tries):
                    raise
                logger.warning("llm_call_log: version lookup failed (%s), trying again", type(e).__name__)
            finally:
                db.close()
        _record_work(purpose, model, success=success, usage=usage, cost=cost)
    except Exception as e:
        logger.warning("log_llm_call failed (non-fatal): %s", type(e).__name__)   # a DB error's text can hold values
    return None


@asynccontextmanager
async def track_llm_call(purpose: str, provider: str, model: str, job_id=None, firm_id=None, preset_id=None,
                         preset_version=None, preset_version_id=None):
    """Async context manager that times an LLM call and logs it to llm_call_log; the caller must set tracker.usage (or call tracker.record(resp)) so a fallback dispatch is logged as the model that actually answered."""
    started = time.monotonic()

    class _Tracker:
        def __init__(self, provider, model):
            self.usage = {"input_tokens": 0, "output_tokens": 0,
                          "cache_read_tokens": 0, "cache_write_tokens": 0}
            self.provider = provider
            self.model = model

        def record(self, resp):
            """Take usage + the dispatched provider/model off an LLM response dict."""
            if isinstance(resp, dict):
                self.usage = resp.get("usage") or self.usage
                self.provider = resp.get("provider") or self.provider
                self.model = resp.get("model") or self.model
            return resp

    t = _Tracker(provider, model)
    success = True
    error = None
    try:
        yield t
    except Exception as e:
        success = False
        # Its type only: a provider's message can repeat what it was sent (a question, a résumé), and the log keeps
        # no text of a call (docs/02 §3.6; Abdul's review on #175, for every module, not only the assistant).
        error = type(e).__name__
        raise
    finally:
        try:
            # Keep OpenRouter live pricing fresh (TTL-gated) so cost is accurate.
            if t.provider == "openrouter":
                try:
                    from backend.analyzer.llm_cost import refresh_openrouter_prices
                    await refresh_openrouter_prices()
                except Exception:
                    pass
            log_llm_call(
                purpose=purpose,
                provider=t.provider,
                model=t.model,
                usage=t.usage,
                duration_ms=int((time.monotonic() - started) * 1000),
                job_id=job_id,
                success=success,
                error=error,
                **({"firm_id": firm_id} if firm_id is not None else {}),
                **({"preset_id": preset_id, "preset_version": preset_version, "preset_version_id": preset_version_id}
                   if preset_id is not None else {}),
                # The provider's own charge, when the call asked for it (llm_client `report_cost`, Autofill only);
                # every other call has none and is priced from the price list as before.
                **({"cost_usd": reported} if isinstance(reported := t.usage.get("cost"), float) else {}),
            )
        except Exception as e:
            logger.warning(f"track_llm_call finally block failed (non-fatal): {e}")
