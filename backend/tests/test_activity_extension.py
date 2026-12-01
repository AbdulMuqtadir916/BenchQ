"""What the extension does shows as the extension in Activity (decided 2026-12-01): the person stays the actor, with
"(Extension)" after their name, and the actor filter's "Extension" choice lists every such entry. No column says so."""
import uuid

from backend.auth import ledger
from backend.auth.client import client
from backend.models.tenancy import ActivityEntry
from backend.tests.test_candidates_api import _create, world  # noqa: F401  (the fixture)

EXTENSION = {"X-BenchQ-Client": "extension"}
JOB = {"source": "extension", "title": "Senior QA Engineer", "company": "Acme Bank",
       "description": "<p>Test the payments API.</p>", "url": "https://boards.example.test/acme/123",
       "location": "Atlanta, GA"}


def _candidate(client_, world):
    r = _create(client_, world, bde="adnan", manager="fatima")
    assert r.status_code == 201, r.text
    return r.json()


def _add(client_, world, candidate, headers=None, url=JOB["url"], title=JOB["title"]):
    return client_.post("/api/applications", json={"candidate_id": candidate["id"],
                                                   "job": {**JOB, "url": url, "title": title}},
                        headers={**world["as"]["adnan"], **(headers or {})})


def _names(test_db, entity_type):
    test_db.expire_all()
    return [e.actor_name for e in test_db.query(ActivityEntry).filter(ActivityEntry.entity_type == entity_type)
            .order_by(ActivityEntry.created_at)]


def test_an_action_from_the_extension_names_the_person_and_the_extension(anonymous_client, test_db, world):
    adnan = world["people"]["adnan"].name
    candidate = _candidate(anonymous_client, world)
    assert _add(anonymous_client, world, candidate, EXTENSION).status_code == 201
    other = _add(anonymous_client, world, candidate, url="https://boards.example.test/acme/456", title="Data Engineer")
    assert other.status_code == 201
    assert _names(test_db, "application") == [f"{adnan} (Extension)", adnan]
    entry = test_db.query(ActivityEntry).filter(ActivityEntry.actor_name == f"{adnan} (Extension)",
                                                ActivityEntry.entity_type == "application").one()
    assert (entry.actor_type, entry.actor_user_id) == ("USER", world["people"]["adnan"].id)    # still Adnan's


def test_only_the_extensions_own_word_counts(anonymous_client, test_db, world):
    candidate = _candidate(anonymous_client, world)
    assert _add(anonymous_client, world, candidate, {"X-BenchQ-Client": "website"}).status_code == 201
    assert _names(test_db, "application") == [world["people"]["adnan"].name]


def test_an_ai_agent_started_from_the_extension_says_so_and_still_names_its_person(test_db, world):
    adnan = world["people"]["adnan"]
    token = client.set("extension")
    try:
        entry = ledger.record_agent(test_db, person=adnan, action="AI_GENERATE", entity_type="autofill_answer",
                                    entity_id=uuid.uuid4(), entity_label="QA", summary="Drafted", candidate_id=None)
    finally:
        client.reset(token)
    assert entry.actor_name == f"AI agent ({adnan.name}, Extension)"
    assert ledger.agent_person(entry.actor_name) == adnan.name == ledger.agent_person(f"AI agent ({adnan.name})")
    plain = ledger.record_agent(test_db, person=adnan, action="AI_GENERATE", entity_type="autofill_answer",
                                entity_id=uuid.uuid4(), entity_label="QA", summary="Drafted", candidate_id=None)
    assert plain.actor_name == f"AI agent ({adnan.name})"


def test_the_extension_filter_lists_every_extension_entry_and_nothing_else(anonymous_client, test_db, world):
    adnan = world["people"]["adnan"]
    candidate = _candidate(anonymous_client, world)
    assert _add(anonymous_client, world, candidate, EXTENSION).status_code == 201
    other = _add(anonymous_client, world, candidate, url="https://boards.example.test/acme/456", title="Data Engineer")
    assert other.status_code == 201
    ledger.record_agent(test_db, person=adnan, action="AI_GENERATE", entity_type="autofill_answer",
                        entity_id=uuid.uuid4(), entity_label="QA", summary="Drafted", candidate_id=None,
                        from_extension=True)
    test_db.commit()
    url = f"/api/firms/{world['firm'].id}/ledger"
    rows = anonymous_client.get(f"{url}?actor_type=EXTENSION", headers=world["as"]["owner"]).json()
    names = {row["actor_name"] for row in rows}
    assert names == {f"{adnan.name} (Extension)", f"AI agent ({adnan.name}, Extension)"}
    assert all(row["actor_name"].endswith("Extension)") for row in rows)
    agent = next(row for row in rows if row["actor_type"] == "AGENT")
    assert agent["on_behalf_of_name"] == adnan.name
    people = anonymous_client.get(f"{url}/people", headers=world["as"]["owner"]).json()
    assert "EXTENSION" in people["actor_types"]


def test_a_name_with_its_own_brackets_survives_the_agent_and_extension_wrapping():
    """CodeRabbit on #176: only the wrapping's one closing bracket comes off, never the name's own."""
    assert ledger.agent_person("AI agent (Alex (QA), Extension)") == "Alex (QA)"
    assert ledger.agent_person("AI agent (Alex (QA))") == "Alex (QA)"
