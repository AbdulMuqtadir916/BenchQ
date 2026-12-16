"""The admin's Autofill preset runs send the built-in samples through the production inference settings."""
import asyncio
import json
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, Mock

import pytest

from backend.ai.config import AiConfig
from backend.ai.test_run import run_test
from backend.candidates import autofill_assist

pytestmark = pytest.mark.no_db


@pytest.fixture
def inference(monkeypatch):
    call = AsyncMock()
    track = Mock()
    record = Mock()

    @asynccontextmanager
    async def tracker(*args, **kwargs):
        track(*args, **kwargs)
        yield record

    monkeypatch.setattr(autofill_assist, "call_llm", call)
    monkeypatch.setattr(autofill_assist, "track_llm_call", tracker)
    return call, track


def run_sample(module, inference, model_result):
    call, track = inference
    cfg = AiConfig(module, "openrouter", "example/model", "example-key", "", {"system": "Custom test prompt"},
                   preset_id="example-preset", preset_version=4, preset_version_id="example-version")
    call.return_value = {"text": json.dumps(model_result)}
    output = asyncio.run(run_test(cfg, {"resume": "private pasted input", "posting": "private posting"}))
    prompt, system = call.await_args.args
    options = call.await_args.kwargs
    assert "private" not in prompt
    assert system.splitlines()[0] == cfg.prompts["system"]
    assert options["model"] == cfg.model
    assert options["provider"] == cfg.provider
    assert options["reasoning_off"] is True
    assert options["use_fallback"] is False
    assert options["attempt_timeout"] == autofill_assist.INFERENCE_DEADLINES[module][0]
    track.assert_called_once_with(f"preset_test:{module}", cfg.provider, cfg.model, firm_id=None,
                                  preset_id=cfg.preset_id, preset_version=cfg.preset_version,
                                  preset_version_id=cfg.preset_version_id)
    schema = options["response_format"]["json_schema"]
    assert schema["strict"] is True and schema["name"] == module
    return output, json.loads(prompt), schema["schema"]


def test_routing_preset_matches_a_fictional_employment_question(inference):
    model_result = {"results": [{"id": "q1", "action": "route", "key": "current-title",
                                 "parameters": {"operation": "identity", "scope": None}}]}
    output, payload, schema = run_sample("autofill_routing", inference, model_result)
    assert output == model_result
    assert payload["questions"] == [{
        "id": "q1", "label": "What job title do you currently hold?", "kind": "text",
        "section": "employment", "options": [], "topics": ["current-title"], "draft_allowed": False,
    }]
    assert all("available" not in item for item in payload["catalogue"])
    assert "Junior Developer" not in json.dumps(payload)
    assert schema["required"] == ["results"]


def test_draft_preset_uses_only_fictional_evidence(inference):
    model_result = {"status": "drafted", "draft": "I built a Python tool that checked inventory data for missing identifiers.",
                    "evidence_ids": ["e1"]}
    output, payload, schema = run_sample("autofill_draft", inference, model_result)
    assert output["draft"] == model_result["draft"]
    assert output["evidence"] == payload["evidence"]
    assert "Python tool" in payload["evidence"][0]["text"]
    assert schema["required"] == ["status", "draft", "evidence_ids"]
