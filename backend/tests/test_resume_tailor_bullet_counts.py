"""Bullets a role gets in a tailored résumé (backend/resume_tailor/bullet_counts.py; Zuhair 2026-11-26): 8 for
every role. A role over its count keeps its first bullets; a short one gets its own unused résumé bullets,
the most relevant to the posting first, never one the draft already says in other words; a role whose résumé holds
fewer keeps what it has. And a database seeded with the old ranges gets the new wording, unless someone edited it.
Every résumé line is made up."""
from backend.resume_tailor import bullet_counts, prompts, settings

ROLES = [("Lead", 9), ("Engineer", 7), ("Developer", 5), ("Analyst", 2)]
BASE = {"experience": [{"title": title, "company": f"Co {i}", "start": "2018-01", "end": "", "bullets": [
    f"{title} task {n}: built pipeline {n} with Python." if n != 3 else f"{title} task 3: tuned Kafka streams for alerts."
    for n in range(1, count + 1)]} for i, (title, count) in enumerate(ROLES)]}


def _draft(*counts):
    return {"experience": [{"role_number": number, "bullets": [f"Rewritten point {number}.{n} about delivery."
                                                               for n in range(count)]}
                           for number, count in enumerate(counts, start=1)]}


def test_every_role_gets_8():
    assert [bullet_counts.wanted(n) for n in (1, 2, 3, 4, 9)] == [8, 8, 8, 8, 8]


def test_a_role_over_its_count_keeps_its_first_bullets():
    """A role over 8 is cut to 8; one whose résumé holds fewer keeps all of its own (7, 5 and 2 here)."""
    draft, added = bullet_counts.to_count(_draft(9, 7, 5, 2), BASE)
    assert [len(e["bullets"]) for e in draft["experience"]] == [8, 7, 5, 2] and added == 0
    assert draft["experience"][0]["bullets"][-1] == "Rewritten point 1.7 about delivery."


def test_a_short_role_gets_its_own_resume_bullets_most_relevant_first():
    """The older role had 2: it gets its own résumé lines, the keyword's first, but not one that repeats a line it
    already took (its résumé's other three say the same thing), so it stops at 4 of its 5."""
    draft, added = bullet_counts.to_count(_draft(8, 7, 2, 2), BASE, keywords=["Kafka"])
    third = draft["experience"][2]["bullets"]
    assert len(third) == 4 and added == 2
    assert third[2] == "Developer task 3: tuned Kafka streams for alerts."        # names the posting's keyword
    assert all(b in BASE["experience"][2]["bullets"] for b in third[2:])          # only that role's own lines
    assert len(draft["experience"][3]["bullets"]) == 2                            # its résumé holds only 2


def test_a_resume_bullet_the_draft_already_rewrote_is_not_added_again():
    draft = {"experience": [{"role_number": 3, "bullets": ["Developer task 3: tuned Kafka streams for alerts quickly.",
                                                           "Rewritten point."]}]}
    topped, added = bullet_counts.to_count(draft, BASE, keywords=["Kafka"])
    bullets = topped["experience"][0]["bullets"]
    assert added == 1 and "Developer task 3: tuned Kafka streams for alerts." not in bullets


def test_every_step_that_touches_bullets_asks_for_8_a_role_and_counting_is_left_to_the_code():
    """v15 (2026-11-28): the prompts and bullet_counts.PER_ROLE agree, so the code never undoes what the model wrote."""
    assert bullet_counts.PER_ROLE == 8
    assert "8 bullets for every role, fewer only when the role's resume lines hold fewer" in prompts.CV_RULES
    assert "Every role keeps 8 bullets" in prompts.SYSTEM_PROMPT
    assert "8 bullets" in prompts.DRAFT_PROMPT and "keeps 8 bullets" in prompts.REVIEW_PROMPT
    assert "Keep 8 bullets a role" in prompts.REVISE_PROMPT
    assert "Bullet counts and dashes are fixed in code after this step" in prompts.VERIFY_PROMPT
    for text in (prompts.CV_RULES, prompts.REVISE_PROMPT, prompts.VERIFY_PROMPT):
        assert "4-6" not in text and "7, 5" not in text and "2-3 a role" not in text


def test_the_page_limit_is_4_and_8_bullets_come_first():
    assert "At most 4 pages, kept by tightening rather than by dropping bullets" in prompts.CV_RULES
    assert prompts.SYSTEM_PROMPT.index("Every role keeps 8 bullets") < prompts.SYSTEM_PROMPT.index("The 4-page limit")
    assert "2-page" not in prompts.CV_RULES + prompts.REVISE_PROMPT


def test_a_prompt_still_holding_the_ranges_gets_the_counts_but_an_edit_stays():
    default = settings.DEFAULT_PROMPTS["cv_rules"]
    assert settings.upgraded_prompt("cv_rules", settings.as_before(default)) == default
    edited = "An owner's own revise prompt {writing_style} {cv_rules} {part_b} {draft} {resume} {posting}"
    assert settings.upgraded_prompt("revise", edited) == edited
    assert settings.upgraded_prompt("cv_rules", default) == default                # idempotent
