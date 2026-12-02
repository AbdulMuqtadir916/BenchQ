"""`GET /api/applications?stuck_days=N`: the applications in one status for N full days or more (decided 2026-12-01;
backend/applications/stuck.py). Saved, Offer and Move on never count; time runs from when it entered its status."""
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from backend.models.db import Application
from backend.tests.test_candidates_api import _create, world  # noqa: F401  (the fixture)

JOB = {"source": "extension", "company": "Acme Bank", "description": "<p>QA.</p>", "location": "Atlanta, GA"}


def _candidate(client, world, bde="adnan", manager="fatima"):
    r = _create(client, world, bde=bde, manager=manager)
    assert r.status_code == 201, r.text
    return r.json()


def _app(client, test_db, world, candidate, title, status, days_ago, *, moved=True, who="adnan"):
    """An application of `candidate` in `status`, which it entered `days_ago` days ago: by its last move, or, when
    `moved` is False, never moved since it was applied to then."""
    job = {**JOB, "title": title, "url": f"https://jobs.example.test/{uuid.uuid4()}"}
    r = client.post("/api/applications", headers=world["as"][who], json={"candidate_id": candidate["id"], "job": job})
    assert r.status_code == 201, r.text
    app = test_db.get(Application, uuid.UUID(r.json()["id"]))
    entered = datetime.now(timezone.utc) - timedelta(days=days_ago)
    app.status = status
    app.applied_at = entered if not moved else entered - timedelta(days=30)
    move = {"from": "saved", "to": status, "at": entered.isoformat(), "source": "ui"}
    app.status_transitions = [move] if moved else []
    test_db.commit()
    return app


def _stuck(client, world, days, who="owner"):
    r = client.get(f"/api/applications?stuck_days={days}", headers=world["as"][who])
    assert r.status_code == 200, r.text
    return sorted(app["title"] for app in r.json()["applications"])


def test_an_application_is_stuck_after_n_full_days_in_its_status(anonymous_client, test_db, world):
    c = _candidate(anonymous_client, world)
    _app(anonymous_client, test_db, world, c, "Six days applied", "applied", 6)
    _app(anonymous_client, test_db, world, c, "Five days and a bit", "screening_call", 5.01)
    _app(anonymous_client, test_db, world, c, "Almost five", "assessment", 4.99)
    _app(anonymous_client, test_db, world, c, "Never moved, applied long ago", "applied", 9, moved=False)
    assert _stuck(anonymous_client, world, 5) == ["Five days and a bit", "Never moved, applied long ago",
                                                   "Six days applied"]
    assert _stuck(anonymous_client, world, 7) == ["Never moved, applied long ago"]
    assert _stuck(anonymous_client, world, 1) == ["Almost five", "Five days and a bit", "Never moved, applied long ago",
                                                   "Six days applied"]


@pytest.mark.parametrize("status", ["saved", "offer", "move_on"])
def test_saved_offer_and_move_on_are_never_stuck(anonymous_client, test_db, world, status):
    c = _candidate(anonymous_client, world)
    _app(anonymous_client, test_db, world, c, "Old", status, 40)
    assert _stuck(anonymous_client, world, 5) == []


def _ago(days):
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()


def test_same_status_reviews_preserve_the_status_age(anonymous_client, test_db, world):
    c = _candidate(anonymous_client, world)
    app = _app(anonymous_client, test_db, world, c, "Confirmed screening", "screening_call", 20)
    app.status_transitions = [*app.status_transitions,
                              {"from": "screening_call", "to": "screening_call", "at": _ago(1), "source": "bde_review"},
                              {"from": "screening_call", "to": "screening_call", "at": _ago(0), "source": "bde_review"}]
    test_db.commit()
    assert _stuck(anonymous_client, world, 5) == ["Confirmed screening"]
    assert _stuck(anonymous_client, world, 20) == ["Confirmed screening"]


def test_confirmation_only_history_falls_back_to_applied_at(anonymous_client, test_db, world):
    c = _candidate(anonymous_client, world)
    app = _app(anonymous_client, test_db, world, c, "Confirmed applied", "applied", 9, moved=False)
    app.status_transitions = [{"from": "applied", "to": "applied", "at": _ago(0), "source": "bde_review"}]
    test_db.commit()
    assert _stuck(anonymous_client, world, 5) == ["Confirmed applied"]


def test_a_genuine_change_after_a_confirmation_restarts_the_clock(anonymous_client, test_db, world):
    c = _candidate(anonymous_client, world)
    app = _app(anonymous_client, test_db, world, c, "Assessment after review", "screening_call", 20)
    app.status_transitions = [*app.status_transitions,
                              {"from": "screening_call", "to": "screening_call", "at": _ago(3), "source": "bde_review"},
                              {"from": "screening_call", "to": "assessment", "at": _ago(2), "source": "ui"},
                              {"from": "assessment", "to": "assessment", "at": _ago(0), "source": "bde_review"}]
    app.status = "assessment"
    test_db.commit()
    assert _stuck(anonymous_client, world, 5) == []
    assert _stuck(anonymous_client, world, 1) == ["Assessment after review"]


def test_a_move_back_starts_the_count_again(anonymous_client, test_db, world):
    """Applied 20 days ago, a screening call 10 days ago, back to Applied 2 days ago: 2 days in Applied, not 20."""
    c = _candidate(anonymous_client, world)
    app = _app(anonymous_client, test_db, world, c, "Moved on and back", "applied", 20)
    app.status_transitions = [*app.status_transitions,
                              {"from": "applied", "to": "screening_call", "at": _ago(10), "source": "ui"},
                              {"from": "screening_call", "to": "applied", "at": _ago(2), "source": "ui"}]
    test_db.commit()
    assert _stuck(anonymous_client, world, 5) == []
    assert _stuck(anonymous_client, world, 1) == ["Moved on and back"]


def test_a_last_move_to_another_status_counts_from_when_it_was_applied_to(anonymous_client, test_db, world):
    """History whose last row led elsewhere (an Undo that put the status back without a row of its own): no move
    into the current status, so the count runs from applied_at, as for a row with no history."""
    c = _candidate(anonymous_client, world)
    app = _app(anonymous_client, test_db, world, c, "Undone", "applied", 1)
    app.status_transitions = [*app.status_transitions,
                              {"from": "applied", "to": "screening_call", "at": _ago(20), "source": "ui"}]
    app.applied_at = datetime.now(timezone.utc) - timedelta(days=2)
    test_db.commit()
    assert _stuck(anonymous_client, world, 5) == []
    assert _stuck(anonymous_client, world, 2) == ["Undone"]


def test_a_last_row_with_an_unreadable_date_is_skipped_as_the_website_skips_it(anonymous_client, test_db, world):
    """CodeRabbit on #176: the website's mapper leaves out a row whose time can't be read, so the backend counts from
    the last readable move too: here the move into Applied 8 days ago, not applied_at."""
    c = _candidate(anonymous_client, world)
    app = _app(anonymous_client, test_db, world, c, "Odd last row", "applied", 8)
    app.status_transitions = [*app.status_transitions,
                              {"from": "applied", "to": "screening_call", "at": "not-a-date", "source": "ui"}]
    app.applied_at = datetime.now(timezone.utc) - timedelta(days=1)
    test_db.commit()
    assert _stuck(anonymous_client, world, 5) == ["Odd last row"]


def test_a_history_date_that_isnt_a_date_counts_as_no_move(anonymous_client, test_db, world):
    """Old hand-edited history: the list still answers, counting from applied_at."""
    c = _candidate(anonymous_client, world)
    app = _app(anonymous_client, test_db, world, c, "Odd history", "applied", 1)
    app.status_transitions = [{"from": "saved", "to": "applied", "at": "last tuesday", "source": "ui"}]
    app.applied_at = datetime.now(timezone.utc) - timedelta(days=9)
    test_db.commit()
    assert _stuck(anonymous_client, world, 5) == ["Odd history"]


def test_each_reader_sees_only_what_they_already_see(anonymous_client, test_db, world):
    mine = _candidate(anonymous_client, world, bde="adnan", manager="fatima")
    theirs = _candidate(anonymous_client, world, bde="vikram", manager="priya")
    _app(anonymous_client, test_db, world, mine, "Adnan's", "applied", 8)
    _app(anonymous_client, test_db, world, theirs, "Vikram's", "applied", 8, who="vikram")
    assert _stuck(anonymous_client, world, 5) == ["Adnan's", "Vikram's"]                 # the owner: the firm
    assert _stuck(anonymous_client, world, 5, who="rohan") == ["Adnan's", "Vikram's"]    # a viewer: the firm
    assert _stuck(anonymous_client, world, 5, who="fatima") == ["Adnan's"]               # a manager: their team
    assert _stuck(anonymous_client, world, 5, who="adnan") == ["Adnan's"]                # a BDE: their candidates


@pytest.mark.parametrize("days", [0, -1, 3651, "five"])
def test_days_that_arent_a_whole_number_from_1_to_3650_are_refused(anonymous_client, world, days):
    assert anonymous_client.get(f"/api/applications?stuck_days={days}", headers=world["as"]["owner"]).status_code == 422
