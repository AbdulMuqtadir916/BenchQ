"""The Super Admin's AI setup (docs/integration/08-ai-presets.md, /admin/ai-presets): one provider and encrypted key, the
approved models, each use case's presets, the parse and tailoring limits, and test runs. PLATFORM in backend/auth/access.py;
each write is gated by `ai.manage` and logged in the ledger with no firm. The key is never returned or logged."""
import asyncio
import logging
import uuid

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session as DbSession

from backend.ai import connection, store
from backend.ai.config import AiConfig
from backend.ai.modules import PRESET_MODULES, PresetModule, editable_prompts, prompt_problems
from backend.ai.secrets import AiSecretError
from backend.ai.test_run import TestRunRefused, run_test
from backend.analyzer.llm_client import REASONING_EFFORTS
from backend.auth import ledger
from backend.auth.policy import require
from backend.auth.sessions import Principal
from backend.job_monitor import reset_limiter
from backend.models.ai_presets import AiModel, AiPreset, AiPresetVersion, AiProvider
from backend.models.db import Setting, get_db, utcnow
from backend.problem import NOT_CONFIGURED, Problem
from backend.models.tenancy import PlatformUser

logger = logging.getLogger("benchq.ai")
router = APIRouter(prefix="/admin/ai", tags=["admin"])

PROVIDERS = {"openrouter": "OpenRouter"}
EFFORTS = ("", *REASONING_EFFORTS["openrouter"])
LIMITS = {"resume_tailor": ("resume_tailor_max_concurrent", 40), "resume_parse": ("resume_parse_max_concurrent", 10)}
MOST_LIMIT = 200
_DECIDER_PREFIX = "perplexity/pplx-decider"


class ProviderBody(BaseModel):
    provider: str = Field(default="openrouter", max_length=40)
    api_key: str | None = Field(default=None, max_length=500)
    force: bool = False


class ModelBody(BaseModel):
    model_id: str = Field(min_length=1, max_length=200)
    label: str | None = Field(default=None, max_length=200)


class PresetBody(BaseModel):
    module: str = Field(max_length=40)
    name: str = Field(min_length=1, max_length=120)
    notes: str = Field(default="", max_length=2000)
    model_id: str = Field(min_length=1, max_length=200)
    effort: str = Field(default="", max_length=20)
    prompts: dict[str, str]


class PresetPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    notes: str | None = Field(default=None, max_length=2000)
    model_id: str | None = Field(default=None, min_length=1, max_length=200)
    effort: str | None = Field(default=None, max_length=20)
    prompts: dict[str, str] | None = None
    force: bool = False


class ForceBody(BaseModel):
    force: bool = False


class UseVersionBody(BaseModel):
    version: int = Field(ge=1)
    force: bool = False


class LimitsBody(BaseModel):
    resume_tailor: int = Field(ge=1, le=MOST_LIMIT)
    resume_parse: int = Field(ge=1, le=MOST_LIMIT)


class SampleBody(BaseModel):
    resume: str | None = Field(default=None, max_length=40000)
    posting: str | None = Field(default=None, max_length=40000)
    target_role: str | None = Field(default=None, max_length=200)
    subject: str | None = Field(default=None, max_length=1000)
    body: str | None = Field(default=None, max_length=24000)


def _module(key: str) -> PresetModule:
    module = PRESET_MODULES.get(key)
    if module is None:
        raise HTTPException(status_code=422, detail="Unknown AI use case.")
    return module


def fits(module: PresetModule, model_id: str) -> bool:
    """Email classification takes only Decider models, on OpenRouter's Decisions endpoint; the rest never do."""
    return model_id.startswith(_DECIDER_PREFIX) == (module.request == "decision")


def _limit(db: DbSession, name: str) -> int:
    key, fallback = LIMITS[name]
    row = db.get(Setting, key)
    try:
        return max(1, int(row.value)) if row is not None and row.value else fallback
    except ValueError:
        return fallback


def _version_json(module: PresetModule, version: AiPresetVersion) -> dict:
    return {"version": version.version, "model_id": version.model_id, "effort": version.effort or "",
            "prompts": editable_prompts(module, version.prompts or {}), "created_at": version.created_at.isoformat()}


def _preset_json(db: DbSession, preset: AiPreset) -> dict:
    version = store.version_in_use(db, preset)
    return {"id": str(preset.id), "module": preset.module, "name": preset.name, "notes": preset.notes or "",
            "is_active": preset.is_active, "archived_at": preset.archived_at.isoformat() if preset.archived_at else None,
            "current": _version_json(PRESET_MODULES[preset.module], version)}


def _overview(db: DbSession) -> dict:
    row = store.provider_row(db)
    models = db.query(AiModel).order_by(AiModel.label).all()
    in_use = {version.model_id for version in (store.version_in_use(db, preset) for preset in
                                               db.query(AiPreset).filter(AiPreset.is_active.is_(True))) if version}
    presets = db.query(AiPreset).order_by(AiPreset.created_at, AiPreset.name).all()
    return {
        "provider": {"provider": row.provider if row else "openrouter", "key_set": bool(row and row.api_key_encrypted),
                     "key_last4": row.key_last4 if row else None,
                     "updated_at": row.updated_at.isoformat() if row and row.updated_at else None},
        "providers": [{"id": key, "label": label} for key, label in PROVIDERS.items()],
        "models": [{"id": str(model.id), "model_id": model.model_id, "label": model.label,
                    "is_hidden": model.is_hidden, "in_use": model.model_id in in_use} for model in models],
        "limits": {name: _limit(db, name) for name in LIMITS},
        "efforts": list(EFFORTS),
        "modules": [{"key": module.key, "label": module.label, "takes_effort": module.takes_effort,
                     "prompts": [{"name": name, "label": label, "placeholders": list(module.placeholders.get(name, ())),
                                  "optional": name in module.optional_prompts}
                                 for name, label in module.prompt_labels.items()],
                     "model_ids": [model.model_id for model in models if not model.is_hidden
                                   and fits(module, model.model_id)],
                     "presets": [_preset_json(db, preset) for preset in presets if preset.module == module.key]}
                    for module in PRESET_MODULES.values()],
    }


async def _check_all(key: str, targets: list[tuple[PresetModule, str, str, dict]], force: bool) -> None:
    """A rejected key or model stops the save. If OpenRouter is only unreachable, `force` lets it through (08, decided
    2026-11-22): a leaked key must be replaceable during an outage."""
    answers = [await connection.check_key(key)]
    if answers[0].ok or not answers[0].rejected:
        answers += await asyncio.gather(*(connection.check_model(key, module, model, effort, prompts)
                                          for module, model, effort, prompts in targets))
    rejected = [answer.message for answer in answers if answer.rejected]
    if rejected:
        raise HTTPException(status_code=422, detail=" ".join(dict.fromkeys(rejected)))
    if not all(answer.ok for answer in answers) and not force:
        raise HTTPException(status_code=409, detail="OpenRouter couldn't be reached. Save anyway?")


def _active_targets(db: DbSession) -> list[tuple[PresetModule, str, str, dict]]:
    targets = []
    for key, module in PRESET_MODULES.items():
        if (found := store.active_preset(db, key)) is not None:
            targets.append((module, found[1].model_id, found[1].effort or "", dict(found[1].prompts or {})))
    return targets


def _is_approved(db: DbSession, module: PresetModule, model_id: str) -> bool:
    model = db.query(AiModel).filter(AiModel.model_id == model_id, AiModel.is_hidden.is_(False)).first()
    return model is not None and fits(module, model_id)


def _refuse_removed_model(db: DbSession, module: PresetModule, model_id: str) -> None:
    if not _is_approved(db, module, model_id):
        raise HTTPException(status_code=409, detail="This preset's model is no longer approved. Edit it to pick another.")


def _log(db: DbSession, principal: Principal, action: str, entity_type: str, entity_id, label: str, summary: str) -> None:
    admin = db.get(PlatformUser, principal.user_id)
    ledger.record(db, actor=admin, action=action, entity_type=entity_type, entity_id=entity_id, entity_label=label,
                  summary=summary, firm_id=None, candidate_id=None)


def _preset(db: DbSession, preset_id: uuid.UUID) -> AiPreset:
    preset = db.get(AiPreset, preset_id)
    if preset is None:
        raise HTTPException(status_code=404, detail="Preset not found")
    return preset


def _locked_preset(db: DbSession, preset_id: uuid.UUID) -> AiPreset:
    """The preset, its row locked until commit: activation and an edit's save take it in turn (Abdul's review on #150)."""
    preset = (db.query(AiPreset).filter(AiPreset.id == preset_id).with_for_update().populate_existing().first())
    if preset is None:
        raise HTTPException(status_code=404, detail="Preset not found")
    return preset


def _check_version(db: DbSession, module: PresetModule, model_id: str, effort: str, prompts: dict,
                   before_model: str | None = None) -> None:
    if effort not in EFFORTS or (effort and not module.takes_effort):
        raise HTTPException(status_code=422, detail="This reasoning effort isn't available for this use case.")
    if problems := prompt_problems(module, prompts):
        raise HTTPException(status_code=422, detail=" ".join(problems))
    if model_id == before_model:
        return                      # a preset keeps a model that was hidden after it was chosen
    if not _is_approved(db, module, model_id):
        raise HTTPException(status_code=422, detail="Pick a model from the approved list that fits this use case.")


def _key_or_refuse(db: DbSession) -> str:
    key = store.shared_key(db)
    if not key:
        raise HTTPException(status_code=422, detail="Add the API key first.")
    return key


# ── Reading ──────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.get("", summary="The AI setup: provider, models, limits and each use case's presets")
def get_setup(db: DbSession = Depends(get_db)):
    return _overview(db)


@router.get("/presets/{preset_id}/versions", summary="A preset's versions, newest first (its history)")
def preset_versions(preset_id: uuid.UUID, db: DbSession = Depends(get_db)):
    """Every version a preset has, newest first, in the shape `current` has, and whether a run used it (`used`; a preset
    test isn't a run): deleting a used version leaves its runs without a version. Choosing one makes it the version in
    use (use-version)."""
    preset = _preset(db, preset_id)
    module = _module(preset.module)
    rows = (db.query(AiPresetVersion).filter(AiPresetVersion.preset_id == preset.id)
            .order_by(AiPresetVersion.version.desc()).all())
    used = _used_versions(db, preset.id)
    return {"versions": [{**_version_json(module, row), "used": row.version in used} for row in rows]}


def _used_versions(db: DbSession, preset_id) -> set[int]:
    """The versions a run used: a call in the log under this preset that isn't a preset test."""
    return {row[0] for row in db.execute(text(
        "SELECT DISTINCT preset_version FROM llm_call_log WHERE preset_id = :preset AND preset_version IS NOT NULL "
        "AND purpose NOT LIKE 'preset_test:%'"), {"preset": preset_id})}


@router.get("/available-models", summary="OpenRouter's live model list, to approve from")
async def available_models():
    try:
        return await connection.live_models()
    except Exception:
        raise HTTPException(status_code=502, detail="OpenRouter's model list couldn't be read. Try again.") from None


# ── Provider and key ─────────────────────────────────────────────────────────────────────────────────────────────────

@router.put("/provider", summary="Set the provider and key, after testing them")
async def save_provider(body: ProviderBody, principal: Principal = Depends(require("ai.manage")),
                        db: DbSession = Depends(get_db)):
    if body.provider not in PROVIDERS:
        raise HTTPException(status_code=422, detail="This provider isn't supported yet.")
    new_key = (body.api_key or "").strip()
    key = new_key or await asyncio.to_thread(store.shared_key, db)
    if not key:
        raise HTTPException(status_code=422, detail="Add the API key.")
    targets = await asyncio.to_thread(_active_targets, db)
    await asyncio.to_thread(db.commit)      # no connection held while OpenRouter answers
    await _check_all(key, targets, body.force)

    def write() -> dict:
        row = db.get(AiProvider, 1) or AiProvider(id=1)
        db.add(row)
        row.provider, row.updated_at, row.updated_by_id = body.provider, utcnow(), principal.user_id
        if new_key:
            try:
                store.store_key(row, new_key)
            except AiSecretError:
                db.rollback()
                # NOT_CONFIGURED: a setup the admin must fix, never the bare 503's "busy, try again" (Abdul, #150).
                raise Problem(503, "The server's AI encryption secret isn't set.", NOT_CONFIGURED) from None
        _log(db, principal, "UPDATE", "ai_provider", "1", PROVIDERS[body.provider],
             "AI API key changed" if new_key else "AI provider checked and saved")
        db.commit()
        return _overview(db)
    return await asyncio.to_thread(write)


# ── Approved models ──────────────────────────────────────────────────────────────────────────────────────────────────

@router.post("/models", status_code=201, summary="Approve a model from OpenRouter's list")
async def add_model(body: ModelBody, principal: Principal = Depends(require("ai.manage")),
                    db: DbSession = Depends(get_db)):
    model_id = body.model_id.strip()
    existing = await asyncio.to_thread(lambda: db.query(AiModel).filter(AiModel.model_id == model_id).first())
    if existing is None:
        try:
            live = await connection.live_models()
        except Exception:
            raise HTTPException(status_code=502, detail="OpenRouter's model list couldn't be read. Try again.") from None
        match = next((row for row in live if row["id"] == model_id), None)
        if match is None:
            raise HTTPException(status_code=422, detail="That model isn't in OpenRouter's list.")
        label = (body.label or match["name"]).strip()[:200]
    else:
        label = existing.label

    def write() -> dict:
        row = existing or AiModel(model_id=model_id, label=label)
        row.is_hidden = False
        db.add(row)
        db.flush()
        _log(db, principal, "CREATE", "ai_model", row.id, label, f"Approved AI model {model_id}")
        db.commit()
        return _overview(db)
    return await asyncio.to_thread(write)


@router.delete("/models/{model_uuid}", summary="Hide an approved model")
def hide_model(model_uuid: uuid.UUID, principal: Principal = Depends(require("ai.manage")),
               db: DbSession = Depends(get_db)):
    row = db.get(AiModel, model_uuid)
    if row is None:
        raise HTTPException(status_code=404, detail="Model not found")
    if any(target[1] == row.model_id for target in _active_targets(db)):
        raise HTTPException(status_code=409, detail="An active preset uses this model. Switch it first.")
    row.is_hidden = True
    _log(db, principal, "DELETE", "ai_model", row.id, row.label, f"Removed AI model {row.model_id} from the list")
    db.commit()
    return _overview(db)


# ── Presets ──────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.post("/presets", status_code=201, summary="Create a preset")
def create_preset(body: PresetBody, principal: Principal = Depends(require("ai.manage")),
                  db: DbSession = Depends(get_db)):
    module = _module(body.module)
    name = body.name.strip()
    _check_version(db, module, body.model_id, body.effort, body.prompts)
    preset = AiPreset(module=module.key, name=name, notes=body.notes.strip())
    db.add(preset)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="This use case already has a preset with that name.") from None
    db.add(AiPresetVersion(preset_id=preset.id, version=1, model_id=body.model_id, effort=body.effort,
                           prompts=body.prompts, created_by_id=principal.user_id))
    _log(db, principal, "CREATE", "ai_preset", preset.id, name, f"Created {module.label} preset “{name}”")
    db.commit()
    return _overview(db)


@router.patch("/presets/{preset_id}", summary="Edit a preset: a change to its setup is a new version")
async def edit_preset(preset_id: uuid.UUID, body: PresetPatch, principal: Principal = Depends(require("ai.manage")),
                      db: DbSession = Depends(get_db)):
    def prepare():
        preset = _preset(db, preset_id)
        if preset.archived_at is not None:
            raise HTTPException(status_code=409, detail="This preset is archived.")
        module = _module(preset.module)
        current = store.version_in_use(db, preset)
        model = body.model_id if body.model_id is not None else current.model_id
        effort = body.effort if body.effort is not None else (current.effort or "")
        stored = editable_prompts(module, current.prompts or {})
        prompts = body.prompts if body.prompts is not None else dict(stored)
        _check_version(db, module, model, effort, prompts, current.model_id)
        changed = (model, effort, prompts) != (current.model_id, current.effort or "", stored)
        needs_check = preset.is_active and ((model, effort) != (current.model_id, current.effort or "")
                                            or (module.request == "decision" and prompts != stored))
        key = _key_or_refuse(db) if needs_check else ""
        # The version it was built on, by its id: a number can be another version's after a delete renumbers them.
        was_active, based_on = preset.is_active, current.id
        db.commit()
        return module, model, effort, prompts, changed, needs_check, key, was_active, based_on

    module, model, effort, prompts, changed, needs_check, key, was_active, based_on = await asyncio.to_thread(prepare)
    if needs_check:
        await _check_all(key, [(module, model, effort, prompts)], body.force)

    def write() -> dict:
        preset = _locked_preset(db, preset_id)
        if preset.is_active != was_active:     # made active meanwhile: this change wasn't checked as a live one
            raise HTTPException(status_code=409, detail="This preset was just made active. Reload and try again.")
        if store.version_in_use(db, preset).id != based_on:   # another version is in use: this edit was built on the old one
            raise HTTPException(status_code=409, detail="This preset just changed. Reload and try again.")
        version_number = store.latest_version(db, preset.id).version       # read under the lock: the new one is next
        if body.name is not None:
            preset.name = body.name.strip()
        if body.notes is not None:
            preset.notes = body.notes.strip()
        if changed:
            db.add(AiPresetVersion(preset_id=preset.id, version=version_number + 1, model_id=model, effort=effort,
                                   prompts=prompts, created_by_id=principal.user_id))
            preset.current_version = version_number + 1
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise HTTPException(status_code=409, detail="This preset just changed, or that name is taken. "
                                                        "Reload and try again.") from None
        _log(db, principal, "UPDATE", "ai_preset", preset.id, preset.name,
             f"Edited {module.label} preset “{preset.name}”" + (f" (v{version_number + 1})" if changed else ""))
        db.commit()
        return _overview(db)
    return await asyncio.to_thread(write)


@router.post("/presets/{preset_id}/use-version", summary="Make one of a preset's versions the one in use; none is saved")
async def use_version(preset_id: uuid.UUID, body: UseVersionBody, principal: Principal = Depends(require("ai.manage")),
                      db: DbSession = Depends(get_db)):
    """Choosing v2 runs v2: no new version is saved, and the runs record v2 (Zuhair 2026-11-27). The same checks as an
    edit: the version's model must still be approved (or be the one in use), its prompts must meet today's rules, and an
    active preset's new model or effort is tested first."""
    def prepare():
        preset = _preset(db, preset_id)
        if preset.archived_at is not None:
            raise HTTPException(status_code=409, detail="This preset is archived.")
        module = _module(preset.module)
        chosen = (db.query(AiPresetVersion).filter(AiPresetVersion.preset_id == preset.id,
                                                   AiPresetVersion.version == body.version).first())
        if chosen is None:
            raise HTTPException(status_code=404, detail="Version not found")
        current = store.version_in_use(db, preset)
        model, effort = chosen.model_id, chosen.effort or ""
        prompts, stored = editable_prompts(module, chosen.prompts or {}), editable_prompts(module, current.prompts or {})
        if chosen.version != current.version:
            _check_version(db, module, model, effort, prompts, current.model_id)
        needs_check = (chosen.version != current.version and preset.is_active
                       and ((model, effort) != (current.model_id, current.effort or "")
                            or (module.request == "decision" and prompts != stored)))
        key = _key_or_refuse(db) if needs_check else ""
        was_active, based_on, chosen_id = preset.is_active, current.id, chosen.id
        db.commit()
        return module, model, effort, prompts, needs_check, key, was_active, based_on, chosen_id

    module, model, effort, prompts, needs_check, key, was_active, based_on, chosen_id = await asyncio.to_thread(prepare)
    if needs_check:
        await _check_all(key, [(module, model, effort, prompts)], body.force)

    def write() -> dict:
        preset = _locked_preset(db, preset_id)
        # The version checked above, still numbered as chosen: a delete while the check ran renumbers the rest, and
        # the number alone would then make another version the one in use (Abdul's review on #175).
        still = db.get(AiPresetVersion, chosen_id)
        if (preset.is_active != was_active or store.version_in_use(db, preset).id != based_on or still is None
                or still.preset_id != preset.id or still.version != body.version):
            raise HTTPException(status_code=409, detail="This preset just changed. Reload and try again.")
        if preset.current_version != body.version:
            preset.current_version = body.version
            _log(db, principal, "UPDATE", "ai_preset", preset.id, preset.name,
                 f"Switched {module.label} preset “{preset.name}” to v{body.version}")
            db.commit()
        return _overview(db)
    return await asyncio.to_thread(write)


RENUMBER_GAP = 1_000_000          # versions pass through a gap while they move down, so (preset, version) stays unique


@router.delete("/presets/{preset_id}/versions/{version}",
               summary="Delete a version that isn't in use; the versions after it move down a number")
def delete_version(preset_id: uuid.UUID, version: int, principal: Principal = Depends(require("ai.manage")),
                   db: DbSession = Depends(get_db)):
    """Zuhair 2026-11-27: any version but the one in use can be deleted (this replaces 08 Q15 for versions). Delete v13
    of 14 and v14 becomes v13, with every call the log recorded under it, so cost history stays matched to the setup
    that ran. The deleted version's calls keep their cost and lose their version. Refused for a tailoring version while
    a tailoring runs (it would record its old number after the move)."""
    preset = _locked_preset(db, preset_id)
    module = _module(preset.module)
    row = (db.query(AiPresetVersion).filter(AiPresetVersion.preset_id == preset.id, AiPresetVersion.version == version)
           .first())
    if row is None:
        raise HTTPException(status_code=404, detail="Version not found")
    if version == preset.current_version:
        raise HTTPException(status_code=409, detail="This version is in use. Choose another version first.")
    if preset.module == "resume_tailor" and db.execute(text(
            "SELECT 1 FROM job_runs WHERE job_type = 'resume_tailor' AND status = 'running' LIMIT 1")).first():
        raise HTTPException(status_code=409, detail="A tailoring is running. Try again when it finishes.")
    db.delete(row)
    db.flush()
    keys = {"preset": preset.id, "version": version, "gap": RENUMBER_GAP}
    db.execute(text("UPDATE llm_call_log SET preset_version = NULL WHERE preset_id = :preset "
                    "AND preset_version = :version"), keys)
    db.execute(text("UPDATE ai_preset_versions SET version = version + :gap WHERE preset_id = :preset "
                    "AND version > :version"), keys)
    db.execute(text("UPDATE ai_preset_versions SET version = version - :gap - 1 WHERE preset_id = :preset "
                    "AND version > :gap"), keys)
    db.execute(text("UPDATE llm_call_log SET preset_version = preset_version - 1 WHERE preset_id = :preset "
                    "AND preset_version > :version"), keys)
    if preset.current_version > version:
        preset.current_version -= 1
    _log(db, principal, "DELETE", "ai_preset", preset.id, preset.name,
         f"Deleted v{version} of {module.label} preset “{preset.name}”; the versions after it moved down a number")
    db.commit()
    return _overview(db)


@router.post("/presets/{preset_id}/activate", summary="Make a preset active for its use case, after testing it")
async def activate_preset(preset_id: uuid.UUID, body: ForceBody, principal: Principal = Depends(require("ai.manage")),
                          db: DbSession = Depends(get_db)):
    def prepare():
        preset = _preset(db, preset_id)
        if preset.archived_at is not None:
            raise HTTPException(status_code=409, detail="Restore this preset before making it active.")
        version = store.version_in_use(db, preset)
        module = _module(preset.module)
        _refuse_removed_model(db, module, version.model_id)
        key = _key_or_refuse(db)
        target = (module, version.model_id, version.effort or "", dict(version.prompts or {}))
        db.commit()
        return module, key, target, version.id     # by its id: after a delete, its number may be another version's

    module, key, target, tested = await asyncio.to_thread(prepare)
    await _check_all(key, [target], body.force)

    def write() -> dict:
        preset = _locked_preset(db, preset_id)
        if preset.archived_at is not None:
            raise HTTPException(status_code=409, detail="This preset was archived meanwhile.")
        # Only the version that was tested goes live: an edit saved while OpenRouter answered is refused here.
        if store.version_in_use(db, preset).id != tested:
            raise HTTPException(status_code=409, detail="This preset was edited while it was being tested. "
                                                        "Test it again to make it active.")
        _refuse_removed_model(db, module, target[1])     # it may have been removed while OpenRouter answered
        db.query(AiPreset).filter(AiPreset.module == preset.module, AiPreset.id != preset.id,
                                  AiPreset.is_active.is_(True)).update({"is_active": False})
        db.flush()
        preset.is_active = True
        _log(db, principal, "UPDATE", "ai_preset", preset.id, preset.name,
             f"Made “{preset.name}” the active {module.label} preset")
        db.commit()
        return _overview(db)
    return await asyncio.to_thread(write)


@router.post("/presets/{preset_id}/archive", summary="Archive a preset that isn't active")
def archive_preset(preset_id: uuid.UUID, principal: Principal = Depends(require("ai.manage")),
                   db: DbSession = Depends(get_db)):
    preset = _preset(db, preset_id)
    if preset.is_active:
        raise HTTPException(status_code=409, detail="Make another preset active first.")
    if preset.archived_at is None:
        preset.archived_at = utcnow()
        _log(db, principal, "UPDATE", "ai_preset", preset.id, preset.name, f"Archived preset “{preset.name}”")
        db.commit()
    return _overview(db)


@router.post("/presets/{preset_id}/restore", summary="Bring an archived preset back, not active")
def restore_preset(preset_id: uuid.UUID, principal: Principal = Depends(require("ai.manage")),
                   db: DbSession = Depends(get_db)):
    preset = _preset(db, preset_id)
    if preset.archived_at is not None:
        preset.archived_at = None
        _log(db, principal, "UPDATE", "ai_preset", preset.id, preset.name, f"Restored preset “{preset.name}”")
        db.commit()
    return _overview(db)


@router.post("/presets/{preset_id}/test-run", summary="Run a preset on a pasted sample; nothing is saved")
async def test_preset(preset_id: uuid.UUID, body: SampleBody, principal: Principal = Depends(require("ai.manage")),
                      db: DbSession = Depends(get_db)):
    def prepare() -> AiConfig:
        preset = _preset(db, preset_id)
        version = store.version_in_use(db, preset)
        row = store.provider_row(db)
        key = _key_or_refuse(db)
        cfg = AiConfig(module=preset.module, provider=row.provider, model=version.model_id, api_key=key,
                       effort=version.effort or "", prompts=dict(version.prompts or {}), preset_id=preset.id,
                       preset_version=version.version, preset_version_id=version.id)
        db.commit()
        return cfg

    cfg = await asyncio.to_thread(prepare)
    try:
        return {"output": await run_test(cfg, body.model_dump())}
    except TestRunRefused as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    except HTTPException:
        raise
    except Exception as error:      # the provider's message can hold the sample, so only its type is logged
        logger.warning("AI preset test run failed module=%s %s", cfg.module, type(error).__name__)
        raise HTTPException(status_code=502, detail="The test run failed. Check the model and try again.") from None


# ── Limits ───────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.patch("/limits", summary="How many tailorings and parses run at once per backend process")
def save_limits(body: LimitsBody, principal: Principal = Depends(require("ai.manage")),
                db: DbSession = Depends(get_db)):
    for name, value in (("resume_tailor", body.resume_tailor), ("resume_parse", body.resume_parse)):
        key = LIMITS[name][0]
        row = db.get(Setting, key)
        if row is None:
            db.add(Setting(key=key, value=str(value)))
        else:
            row.value = str(value)
    _log(db, principal, "UPDATE", "ai_limits", "limits", "AI limits",
         f"AI limits: tailoring {body.resume_tailor}, parser {body.resume_parse} per backend process")
    db.commit()
    reset_limiter("resume_tailor")
    reset_limiter("resume_parse")
    return _overview(db)
