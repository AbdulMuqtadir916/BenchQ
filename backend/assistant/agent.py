"""The admin assistant's loop (docs/02 §3.6): the conversation and the tools go to the `admin_assistant` preset's
model on OpenRouter; each tool it asks for runs here, read-only, and its result goes back; its last message is the
answer. Every text that leaves for OpenRouter goes through privacy.Firms.scrub first: the conversation, and each tool
result as a second guard behind the tools' own placeholders. Each model call is logged with no firm under
`admin_assistant`; nothing of the conversation is stored or logged.
"""
import json
import logging
from dataclasses import dataclass
from datetime import datetime

from backend.analyzer.llm_client import OPENROUTER_BASE_URL, OPENROUTER_HEADERS
from backend.analyzer.llm_logger import track_llm_call
from backend.assistant.privacy import Firms
from backend.assistant.prompts import TODAY
from backend.assistant.tools import SPECS, run_tool
from backend.usage.summary import IST

logger = logging.getLogger("benchq.assistant")

PURPOSE = "admin_assistant"
MOST_ROUNDS = 8                 # model calls that may ask for tools before it must answer
MAX_TOKENS = 1500
MOST_RESULT_CHARS = 12_000      # a tool result longer than this is cut (a year of days, say)
TIMEOUT_SECONDS = 90


class AssistantUnavailable(RuntimeError):
    """The model couldn't be reached or gave nothing usable."""


@dataclass(frozen=True)
class Turn:
    role: str                   # "user" or "assistant"
    content: str


def _client(api_key: str):
    from openai import AsyncOpenAI
    return AsyncOpenAI(api_key=api_key, base_url=OPENROUTER_BASE_URL, default_headers=OPENROUTER_HEADERS,
                       timeout=TIMEOUT_SECONDS, max_retries=1)


async def _call(client, cfg, messages: list, *, tools: bool) -> object:
    extra = {"provider": {"require_parameters": True},
             "reasoning": {"effort": cfg.effort} if cfg.effort else {"enabled": False}}
    async with track_llm_call(PURPOSE, "openrouter", cfg.model, preset_id=cfg.preset_id,
                              preset_version=cfg.preset_version, preset_version_id=cfg.preset_version_id) as tracker:
        kwargs = {"tools": SPECS, "tool_choice": "auto"} if tools else {}
        try:
            response = await client.chat.completions.create(model=cfg.model, messages=messages, max_tokens=MAX_TOKENS,
                                                            extra_body=extra, **kwargs)
        except Exception as e:  # the provider's message may echo the question: the call log keeps its type only
            raise AssistantUnavailable(type(e).__name__) from None
        usage = response.usage
        tracker.record({"usage": {"input_tokens": getattr(usage, "prompt_tokens", 0) or 0,
                                  "output_tokens": getattr(usage, "completion_tokens", 0) or 0,
                                  "cache_read_tokens": 0, "cache_write_tokens": 0}})
    return response.choices[0].message


async def answer(db, cfg, turns: list[Turn], firms: Firms | None = None) -> dict:
    """The reply (its firms as placeholders), each placeholder's firm name for the browser, and the tools read."""
    firms = firms or Firms(db)
    today = datetime.now(IST).date().isoformat()
    messages = [{"role": "system", "content": cfg.prompts["system"].replace(TODAY, today)}]
    messages += [{"role": turn.role, "content": firms.scrub(turn.content)} for turn in turns]
    client = _client(cfg.api_key)
    used: list[str] = []
    try:
        for round_number in range(MOST_ROUNDS + 1):
            may_use_tools = round_number < MOST_ROUNDS
            message = await _call(client, cfg, messages, tools=may_use_tools)
            calls = list(message.tool_calls or []) if may_use_tools else []
            if not calls:
                reply = (message.content or "").strip()
                if not reply:
                    raise AssistantUnavailable("the model gave an empty answer")
                return {"reply": reply, "names": firms.names_in(reply), "tools_used": used}
            messages.append({"role": "assistant", "content": message.content or "",
                             "tool_calls": [{"id": c.id, "type": "function",
                                             "function": {"name": c.function.name, "arguments": c.function.arguments}}
                                            for c in calls]})
            for call in calls:
                result = run_tool(db, firms, call.function.name, call.function.arguments)
                used.append(call.function.name)
                content = firms.scrub(json.dumps(result, ensure_ascii=False, default=str))[:MOST_RESULT_CHARS]
                messages.append({"role": "tool", "tool_call_id": call.id, "content": content})
    except AssistantUnavailable:
        raise
    except Exception as e:      # the provider's message may echo the request: its type only
        logger.warning("assistant model call failed %s", type(e).__name__)
        raise AssistantUnavailable(type(e).__name__) from None
    finally:                    # one client a question: close its connections, or they pile up on the server
        close = getattr(client, "close", None)
        if close is not None:
            await close()
    raise AssistantUnavailable("no answer within the rounds")
