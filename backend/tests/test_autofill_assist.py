import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from backend.candidates import autofill_assist as assist

pytestmark = pytest.mark.no_db


def test_route_is_scoped_and_switch_is_checked_before_cache(monkeypatch):
    cfg = SimpleNamespace(model="test", api_key="test", preset_version_id=1)
    infer = AsyncMock(return_value={"keys": ["current-title"]})
    monkeypatch.setenv("BENCHQ_AUTOFILL_AI", "on")
    monkeypatch.setattr(assist, "ai_config", lambda *args: cfg)
    monkeypatch.setattr(assist, "get_pricing", lambda *args: {"input": 1})
    monkeypatch.setattr(assist, "infer", infer)
    monkeypatch.setattr(assist, "_cache", assist.OrderedDict())
    db = MagicMock()
    db.scalar.return_value = 0
    fields = [assist.FormQuestion(label="Current position", kind="text"),
              assist.FormQuestion(label="Taylor, enter position", kind="text"),
              assist.FormQuestion(label="Veteran status", kind="text")]
    def run(firm):
        return asyncio.run(assist.route(db, firm, fields, "Taylor"))
    assert run("a")["matches"] == [{"index": 0, "key": "current-title"}]
    assert len(infer.await_args.args[3]["questions"]) == 1
    run("a")
    assert infer.await_count == 1
    run("b")
    assert infer.await_count == 2
    monkeypatch.setenv("BENCHQ_AUTOFILL_AI", "off")
    assert run("a") == {"mode": "off", "matches": []}
    assert infer.await_count == 2


@pytest.mark.parametrize(("price", "spent"), [(None, 0), ({"input": 1}, 3)])
def test_call_slot_rejects_unknown_price_or_exhausted_budget(monkeypatch, price, spent):
    monkeypatch.setenv("BENCHQ_AUTOFILL_AI", "on")
    monkeypatch.setenv("BENCHQ_AUTOFILL_AI_DAILY_USD", "3")
    monkeypatch.setattr(assist, "get_pricing", lambda *args: price)
    db = MagicMock()
    db.scalar.return_value = spent
    with assist.call_slot(db, "firm", SimpleNamespace(model="test")) as allowed:
        assert not allowed
