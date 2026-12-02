"""The competency check and the repeated-bullet check (Zuhair 2026-11-29). Each case is a failure seen in a tailored
copy of Adnan's résumé: "Azure SQL" and "OAuth 2.0" it never states, and three Sallie Mae bullets printed twice."""
import asyncio
import random
import re

import pytest

from backend.resume_tailor import bullet_counts, competency_gate, pipeline
from backend.resume_tailor.settings import default_setup
from backend.tests.competency_gate_cases import GRID, RESUMES, SWEEP, SWEEP_RESUMES, THREAD
from backend.tests.resume_tailor_samples import ANALYSIS, BASE, DRAFT, POSTING, REVIEW, VERIFY
from backend.tests.test_resume_tailor_pipeline import _replies_from

RESUME = ("SKILLS LIST: C#, .NET 8/7/6, SQL Server 2022/2019, OAuth, JWT, HTML5, CSS3, Web API, Kafka\n"
          "ROLE 1: Integrated Azure App Services, Azure Functions and Azure Key Vault; built REST APIs.")


def _checked(*lines):
    draft = {"core_competencies": [{"label": f"L{n}", "text": text} for n, text in enumerate(lines)]}
    return competency_gate.checked_competencies(draft, RESUME)


def test_a_skill_the_resume_never_names_comes_out():
    draft, changes = _checked("SQL Server, Azure SQL, LLM APIs, Kendo UI")
    assert draft["core_competencies"][0]["text"] == "SQL Server"
    assert {c["item"] for c in changes} == {"Azure SQL", "LLM APIs", "Kendo UI"} and all(c["now"] == "" for c in changes)


def test_a_version_the_resume_doesnt_state_is_cut_back_to_the_name_it_does():
    draft, changes = _checked("JWT, OAuth 2.0")
    assert draft["core_competencies"][0]["text"] == "JWT, OAuth"
    assert changes == [{"item": "OAuth 2.0", "now": "OAuth"}]


def test_plurals_versions_and_plain_words_are_the_same_skill():
    line = "HTML, CSS, Azure App Service, Web APIs, SQL Server 2022, .NET 8/7/6, payment processing, REST APIs"
    draft, changes = _checked(line)
    assert draft["core_competencies"][0]["text"] == line and changes == []


def test_a_line_ending_in_a_full_stop_keeps_its_last_skill():
    draft, changes = _checked("REST APIs on Kafka.")
    assert changes == [] and draft["core_competencies"][0]["text"] == "REST APIs on Kafka."


def test_each_skill_once_and_an_emptied_line_goes():
    draft, _ = _checked("C#, Kafka", "Kafka, c#", "Azure SQL")
    assert [c["text"] for c in draft["core_competencies"]] == ["C#, Kafka"]


def test_honest_adjacency_keeps_the_named_tool():
    """The CV rules allow "conceptually aligned with <named tool>" for a near match the résumé shows."""
    draft, changes = _checked("Kafka, conceptually aligned with Azure Event Hubs")
    assert changes == [] and "Azure Event Hubs" in draft["core_competencies"][0]["text"]


def test_a_repeated_bullet_is_dropped_and_the_role_refilled_from_the_resume():
    draft = {"experience": [{"role_number": 1, "bullets": [
        "Built REST APIs with Python on AWS for 40 internal teams.",
        "Provisioned AWS environments with CloudFormation templates.",
        "Built REST APIs with Python on AWS for 40 internal teams.",          # a repeat, word for word
        "Provisioned AWS environments with CloudFormation templates"]}]}       # and without its full stop
    draft, dropped = bullet_counts.without_repeats(draft)
    assert dropped == 2 and len(draft["experience"][0]["bullets"]) == 2
    draft, added = bullet_counts.to_count(draft, BASE)
    bullets = draft["experience"][0]["bullets"]
    assert added >= 1 and len(bullets) == len({b.lower() for b in bullets})


def test_the_copy_never_prints_a_bullet_twice_or_a_skill_the_resume_lacks(monkeypatch):
    repeated = {**DRAFT, "experience": [{"role_number": 1, "bullets": [
                    "Built REST APIs with Python on AWS for 40 internal teams.",
                    "Built REST APIs with Python on AWS for 40 internal teams."]}, DRAFT["experience"][1]],
                "core_competencies": DRAFT["core_competencies"] + [{"label": "Data", "text": "Python, Azure SQL"}]}
    _replies_from(monkeypatch, [ANALYSIS, DRAFT, REVIEW, repeated, VERIFY])
    copy = asyncio.run(pipeline.tailor(BASE, POSTING, setup=default_setup(api_key="test-key")))
    first = [b.lower() for b in copy["experience"][0]["bullets"]]
    assert len(first) == len(set(first))
    assert copy["skills"]["Data"] == "Python"
    report = copy["_focused_report"]
    assert report["repeated_bullets_dropped"] == 1 and {"item": "Azure SQL", "now": ""} in report["competency_changes"]


def test_a_skill_and_its_parts_in_brackets_stay_when_the_resume_states_them():
    """Abdul's review on #175: "AWS (EC2, S3)" was searched as "aws ec2 s3", missed its own source and went."""
    resume = "SKILLS LIST: AWS (EC2, S3), SQL Server (T-SQL), ASP.NET Core (MVC, Web API)"
    plain = competency_gate._plain(resume)
    for item in ("AWS (EC2, S3)", "SQL Server (T-SQL)", "ASP.NET Core (MVC, Web API)"):
        assert competency_gate.checked_item(item, plain) == item
    assert competency_gate.checked_item("AWS (EC2, Lambda)", plain) == ""         # a part the résumé doesn't name
    draft = {"core_competencies": [{"label": "Cloud", "text": "AWS (EC2, S3)"},
                                   {"label": "Data", "text": "SQL Server (T-SQL), ASP.NET Core (MVC, Web API)"}]}
    draft, changes = competency_gate.checked_competencies(draft, resume)
    assert changes == [] and [c["text"] for c in draft["core_competencies"]] == [
        "AWS (EC2, S3)", "SQL Server (T-SQL), ASP.NET Core (MVC, Web API)"]


CASES = [(RESUMES.get(resume, resume), line, now) for resume, line, now in GRID + THREAD]


@pytest.mark.no_db
@pytest.mark.parametrize("resume,line,now", CASES, ids=[f"{n}:{line[:40]}" for n, (_, line, _) in enumerate(CASES)])
def test_every_case_gives_its_line(resume, line, now):
    """Every case the reviews of #175 raised, and the fixed grid (competency_gate_cases.py), through the whole check:
    the line comes out as written there, and a change is reported exactly when it changed."""
    draft = {"core_competencies": [{"label": "Skills", "text": line}]}
    draft, changes = competency_gate.checked_competencies(draft, resume)
    assert ", ".join(c["text"] for c in draft["core_competencies"]) == now
    assert bool(changes) == (now != line)


@pytest.mark.no_db
@pytest.mark.parametrize("key,line,now", SWEEP, ids=[f"{n}:{key}:{line[:30]}" for n, (key, line, _) in enumerate(SWEEP)])
def test_every_sweep_case_gives_its_line(key, line, now):
    """The edge-case sweep: every kind of item nobody had raised, against six résumés (competency_gate_cases.py)."""
    draft = {"core_competencies": [{"label": "Skills", "text": line}]}
    draft, _ = competency_gate.checked_competencies(draft, SWEEP_RESUMES[key])
    assert ", ".join(c["text"] for c in draft["core_competencies"]) == now


def test_the_cases_cover_the_grid_and_every_review():
    """Abdul's fifth review asked for the 156-pair comparison and every case from the thread, checked in."""
    assert len(GRID) == 156 and len(THREAD) >= 78


_TOKENS = re.compile(r"[^\s,;:()\[\]{}/]+")
_GENERATED_RESUMES = (
    "Java 8, Spring 11, SQL Server 2019/2022, .NET 8/7/6, OAuth, SAML 2.0, Kafka on 3 clusters, AWS (EC2, S3), "
    "Python 3.x, 360 Feedback, 401(k) Administration, 5G",
    "Java 8 or 11, OAuth 2.0, Kafka, Python. 3 years of experience.",
    # Versions and names a shorter one is the start of (Abdul's sixth review: "Angular 1" passed against "Angular 17").
    "Angular 17, Java 11, Python 3.10, SQL Server 2019, .NET 8.0, AWS (EC20, S30), Kafka 3.7",
)


def _generated_items():
    skills = ("Java", "SQL Server", ".NET", "OAuth", "Kafka", "AWS", "Python", "360 Feedback", "401(k) Administration",
              "5G", "Angular")
    # Whole versions, and the starts of stated ones: 1 of 11 and 17, 3.1 of 3.10, 201 of 2019, 20 of 2019 and 2022.
    versions = ("8", "11", "2.0", "2019", "2022", "3.x", "8/7", "1", "17", "3.1", "3.10", "201", "20", "3", "8.0")
    joins = (", ", " and ", " & ", " or ", "/", " / ")
    for skill in skills:
        yield skill
        for v1 in versions:
            yield f"{skill} {v1}"
            yield f"{skill} ({v1})"
            yield f"{skill} with {v1}"
            yield f"{skill} {v1} ({v1} years)"
            yield f"{skill} on {v1} clusters"
            for other in ("EC2", "S3", "EC20", "Spring 11", "Lambda"):
                yield f"{skill} ({other})"
                yield f"{skill}({other})"
                yield f"{skill} ({v1}, {other})"
            for v2 in versions:
                for join in joins:
                    yield f"{skill} {v1}{join}{v2}"
                    yield f"{skill} ({v1}{join}{v2})"


def _part_of(version: str, known: str) -> bool:
    """Written apart from the gate's own rule, to check it: `version` is `known`, or its leading whole parts, with "x"
    for any part ("3" of 3.11, "8.x" of 8); never a part's start ("1" of 11, "3.1" of 3.10)."""
    def parts(text):
        text = re.sub(r"(?:\.0)+$", "", text.lower().lstrip("v").rstrip("."))
        return [str(int(p)) if p.isdigit() else p for p in text.split(".")]
    want, have = parts(version), parts(known)
    return (all(p == "x" for p in want[len(have):])
            and all(w == "x" or w == h for w, h in zip(want, have)))


def test_the_two_rules_hold_for_every_generated_item():
    """Abdul's fifth review: the two rules that must never break, for items nobody wrote down. Whatever comes out is
    "" or keeps every rule: no word the item didn't have, every version one the résumé prints after that skill, the
    same skills in the same order (nothing merged), and nothing more to cut when checked again."""
    checked = 0
    for resume in _GENERATED_RESUMES:
        plain = competency_gate._plain(resume)
        for item in _generated_items():
            now = competency_gate.checked_item(item, plain)
            checked += 1
            if not now:
                continue
            assert set(_TOKENS.findall(now)) <= set(_TOKENS.findall(item)), (item, now)        # no new claim
            skills, has_count, orphan = competency_gate._read(now)
            before, _, _ = competency_gate._read(item)
            assert not orphan and [s.text for s in skills] == [s.text for s in before], (item, now)   # none merged
            assert not has_count or competency_gate._states(plain, competency_gate._plain(now)), (item, now)
            for skill in skills:
                name = competency_gate._plain(skill.text)
                stated = competency_gate._versions_after(plain, name)
                for version in skill.inline + skill.bracketed:
                    for part in version.text.split("/"):
                        assert any(_part_of(part, known) for known in stated), (item, now)  # whole parts
            assert competency_gate.checked_item(now, plain) == now, (item, now)                # nothing more to cut
    assert checked > 5000


_FUZZ_VOCAB = ("Java", "Kafka", "AWS", "EC2", "S3", "S30", "Python", "Angular", "SQL Server", ".NET", "C#", "C++",
               "Node.js", "Spring Boot", "360 Feedback", "401(k)", "API(s)", "5G", "Azure SQL", "CI/CD", "C", "R",
               "8", "11", "17", "1", "3", "3.1", "3.10", "3.x", "2019", "201", "8/7", "v8", "08", "8.0", "1,000",
               "5+", "99.9%", "and", "or", "&", "/", ",", ":", ";", "(", ")", "[", "]", "with", "on", "years", "later",
               "versions", "\"", "“", "–", "-", " ", "conceptually aligned with", "AND")
_FUZZ_TOKENS = re.compile(r"[^\s,;:()\[\]{}/\"“”'‘’.]+")


def test_random_items_never_break_the_check_or_its_rules():
    """Items made at random from names, versions, joins, brackets, colons, counts, quotes and odd spaces (a fixed
    seed): the check never fails, and what it keeps follows the two rules."""
    rng = random.Random(7)
    resumes = [SWEEP_RESUMES[key] for key in ("sweep_main", "sweep_sparse", "sweep_colon", "sweep3_spellings")]
    for resume in resumes:
        plain = competency_gate._plain(resume)
        for _ in range(1500):
            line = "".join(rng.choice(_FUZZ_VOCAB) + rng.choice((" ", " ", "", ", ")) for _ in range(rng.randint(1, 9)))
            competency_gate.checked_competencies({"core_competencies": [{"label": "L", "text": line}]}, resume)
            for item in competency_gate._with_their_versions(line, competency_gate._items(line)):
                now = competency_gate.checked_item(item, plain)
                if not now:
                    continue
                assert set(_FUZZ_TOKENS.findall(now.lower())) <= set(_FUZZ_TOKENS.findall(item.lower())), (item, now)
                core = re.sub(r"[\s,]+$", "", competency_gate._ADJACENT.split(now, 1)[0])
                if not core.strip():
                    continue
                skills, has_count, orphan = competency_gate._read(core)
                assert not orphan, (item, now)
                assert not has_count or competency_gate._states(plain, competency_gate._plain(core)), (item, now)
                for skill in skills:
                    names = [competency_gate._plain(skill.text),
                             re.sub(r"\((e?s)\)", r"\1", competency_gate._plain(skill.text))]
                    named = [name for name in names if competency_gate._states(plain, name)]
                    assert named, (item, now)
                    stated = competency_gate._versions_after(plain, named[0])
                    for version in skill.inline + skill.bracketed:
                        for part in version.text.split("/"):
                            assert any(_part_of(part, known) for known in stated), (item, now)
                assert competency_gate.checked_item(now, plain) == now, (item, now)
