"""Scoped wording classification and recruiter-requested drafts for application forms."""
import asyncio
import hashlib
import json
import os
import re
from collections import OrderedDict
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from math import isfinite
from time import monotonic
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import func, select

from backend.ai.config import ai_config
from backend.analyzer.llm_client import call_llm
from backend.analyzer.llm_logger import track_llm_call
from backend.analyzer.llm_cost import get_pricing
from backend.models.db import LlmCallLog

SHORT = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=180)]
# Only ordinary professional facts have an automatic route. All screening and personal disclosures stay local.
KEYS = ("current-title", "current-company", "education-school", "education-degree", "education-field",
        "years-experience", "shift-availability", "hours-per-week", "none")
PRIVATE = re.compile(r"@|https?://|\d{5,}|\b(consent|certif(?:y|ication)|signature|salary|sponsor\w*|authori[sz]\w*|"
                     r"veteran|citizen\w*|nationality|disabilit\w*|gender|ethnic\w*|race|medical|religion|"
                     r"pronouns?|security|criminal|family|relative|contact|reference|password|export control)\b", re.I)
DRAFTS = {"project": "Describe a relevant project.", "background": "Summarize the candidate's professional background.",
          "interest": "Draft a short answer about this opportunity using only the supplied job and experience."}


class FormQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: SHORT
    kind: Literal["text", "textarea", "number", "select", "radio", "combobox"]
    options: list[SHORT] = Field(default_factory=list, max_length=30)
    section: Literal["general", "employment", "education"] = "general"


class RoutingBatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    fields: list[FormQuestion] = Field(min_length=1, max_length=25)


class DraftRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    question: Literal["project", "background", "interest"]
    title: str = Field(default="", max_length=150)
    company: str = Field(default="", max_length=150)


def fingerprint(field, config):
    data = [1, str(config.preset_version_id), field.model_dump()]
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


# Only digests and catalogue keys live in this worker. Nothing here contains a saved answer.
_cache = OrderedDict()
_active = {}
_failures = {}
AUTOFILL_PURPOSES = ("autofill_routing", "autofill_draft")


def enabled():
    return os.getenv("BENCHQ_AUTOFILL_AI", "off") == "on"


@contextmanager
def call_slot(db, firm_id, cfg):
    now = datetime.now(timezone.utc)
    start = now.replace(hour=6, minute=30, second=0, microsecond=0)
    if start > now:
        start -= timedelta(days=1)
    try:
        limit = float(os.getenv("BENCHQ_AUTOFILL_AI_DAILY_USD", "3"))
    except ValueError:
        limit = 0
    if (not enabled() or not isfinite(limit) or limit <= 0 or not get_pricing("openrouter", cfg.model)
            or _active.get(firm_id, 0) >= 2 or _failures.get(firm_id, (0, 0))[1] > monotonic()):
        yield False
        return
    spent = db.scalar(select(func.sum(LlmCallLog.cost_usd)).where(
        LlmCallLog.firm_id == firm_id, LlmCallLog.created_at >= start, LlmCallLog.purpose.in_(AUTOFILL_PURPOSES)))
    if (spent or 0) >= limit:
        yield False
        return
    _active[firm_id] = _active.get(firm_id, 0) + 1
    try:
        yield True
    finally:
        _active[firm_id] -= 1
        if not _active[firm_id]:
            del _active[firm_id]


def failed(firm_id):
    failures = _failures.get(firm_id, (0, 0))[0] + 1
    _failures[firm_id] = (0, monotonic() + 600) if failures >= 3 else (failures, 0)


async def infer(module, cfg, firm_id, payload, schema):
    fmt = {"type": "json_schema", "json_schema": {"name": module, "strict": True, "schema": schema}}
    async with track_llm_call(module, "openrouter", cfg.model, firm_id=firm_id, preset_id=cfg.preset_id,
                              preset_version=cfg.preset_version, preset_version_id=cfg.preset_version_id) as tracker:
        response = await asyncio.wait_for(call_llm(json.dumps(payload), cfg.prompt("system"), provider="openrouter",
            model=cfg.model, api_key=cfg.api_key, response_format=fmt, max_tokens=1200, reasoning_off=True,
            use_fallback=False, attempt_timeout=5), timeout=8)
        tracker.record(response)
        return json.loads(response["text"])


def object_schema(properties):
    return {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}


async def route(db, firm_id, fields, candidate_name=""):
    if not enabled():
        return {"mode": "off", "matches": []}
    cfg = ai_config("autofill_routing", db)
    empty = {"mode": "on", "matches": []}
    if not cfg.model or not cfg.api_key:
        return empty
    names = [word.casefold() for word in (candidate_name or "").split() if word]
    pending, matches, indexes = {}, [], {}
    for index, field in enumerate(fields):
        strings = [field.label, *field.options]
        if any(PRIVATE.search(value) or any(re.search(r"(?<!\w)" + re.escape(name) + r"(?!\w)", value.casefold()) for name in names) for value in strings):
            continue
        digest = (firm_id, fingerprint(field, cfg))
        indexes.setdefault(digest, []).append(index)
        cached = _cache.get(digest)
        if cached and cached[0] > monotonic():
            _cache.move_to_end(digest)
            if cached[1] != "none":
                matches.append({"index": index, "key": cached[1]})
        else:
            pending[digest] = field.model_dump()
    if pending:
        with call_slot(db, firm_id, cfg) as allowed:
            if allowed:
                schema = object_schema({"keys": {"type": "array", "items": {"type": "string", "enum": list(KEYS)}}})
                try:
                    result = await infer("autofill_routing", cfg, firm_id,
                                         {"catalogue": KEYS, "questions": list(pending.values())}, schema)
                    keys = result.get("keys") if isinstance(result, dict) else None
                    if not isinstance(keys, list) or len(keys) != len(pending) or not all(key in KEYS for key in keys):
                        raise ValueError("Invalid catalogue response")
                except (RuntimeError, TimeoutError, ValueError, KeyError):
                    failed(firm_id)
                else:
                    _failures.pop(firm_id, None)
                    for digest, key in zip(pending, keys):
                        _cache[digest] = (monotonic() + 86400, key)
                        _cache.move_to_end(digest)
                        if len(_cache) > 10000:
                            _cache.popitem(last=False)
                        if key != "none":
                            matches.extend({"index": index, "key": key} for index in indexes[digest])
    return {"mode": "on", "matches": matches} if enabled() else {"mode": "off", "matches": []}


async def draft(db, firm_id, req, content):
    if not enabled() or os.getenv("BENCHQ_AUTOFILL_DRAFTS", "off") != "on":
        return {"draft": None}
    cfg = ai_config("autofill_draft", db)
    if not cfg.api_key or not cfg.model:
        return {"draft": None}
    jobs = [{"title": j.get("job_title"), "company": j.get("company")} for j in (content.get("experiences") or [])[:2]]
    payload = {"question": DRAFTS[req.question], "job": [req.title, req.company], "recent_jobs": jobs,
               "skills": [s.get("name") for s in (content.get("skills") or [])[:8]],
               "projects": [p.get("name") for p in (content.get("projects") or [])[:3]]}
    try:
        with call_slot(db, firm_id, cfg) as allowed:
            if not allowed:
                return {"draft": None}
            result = await infer("autofill_draft", cfg, firm_id, payload, object_schema({"draft": {"type": "string"}}))
        _failures.pop(firm_id, None)
        answer = result.get("draft") if isinstance(result, dict) else None
        return {"draft": answer.strip() if isinstance(answer, str) and 0 < len(answer.split()) <= 90 else None}
    except (RuntimeError, TimeoutError, ValueError, KeyError):
        return {"draft": None}
