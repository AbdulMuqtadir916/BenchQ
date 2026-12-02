"""/api/admin/assistant: the admin assistant (docs/02 §3.6). Super Admin only; read-only tools; no firm name or
personal data reaches OpenRouter; nothing is stored."""
import logging
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session as DbSession

from backend.ai.config import ai_config
from backend.assistant.agent import AssistantUnavailable, Turn, answer
from backend.models.db import get_db
from backend.problem import NOT_CONFIGURED, Problem

logger = logging.getLogger("benchq.assistant")
router = APIRouter(prefix="/admin/assistant", tags=["admin"])

MOST_MESSAGES = 30
MOST_CHARS = 4000


class Message(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=MOST_CHARS)


class Question(BaseModel):
    messages: list[Message] = Field(min_length=1, max_length=MOST_MESSAGES)


@router.post("", summary="Answer a Super Admin's question about the platform from read-only tools")
async def ask(body: Question, db: DbSession = Depends(get_db)):
    if body.messages[-1].role != "user":
        raise HTTPException(status_code=422, detail="The last message must be the question.")
    cfg = ai_config("admin_assistant", db=db)
    if not cfg.api_key or not cfg.model or not (cfg.prompts.get("system") or "").strip():
        raise Problem(503, "The admin assistant isn't set up. Add the AI key and an active Admin assistant preset on "
                           "AI presets.", NOT_CONFIGURED)
    try:
        result = await answer(db, cfg, [Turn(m.role, m.content) for m in body.messages])
    except AssistantUnavailable:
        raise HTTPException(status_code=502, detail="The assistant couldn't get an answer from its AI model. Try "
                                                    "again.") from None
    logger.info("assistant answered messages=%d tools=%d", len(body.messages), len(result["tools_used"]))
    return result
