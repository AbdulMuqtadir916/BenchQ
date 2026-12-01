"""The competency check and the repeated-bullet check (Zuhair 2026-11-29). Each case is a failure seen in a tailored
copy of Adnan's résumé: "Azure SQL" and "OAuth 2.0" it never states, and three Sallie Mae bullets printed twice."""
import asyncio

import pytest

from backend.resume_tailor import bullet_counts, competency_gate, pipeline
from backend.resume_tailor.settings import default_setup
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


@pytest.mark.parametrize("resume,item,now", [
    # A version in a bracket is its skill's, and is never borrowed from a neighbour (Abdul's follow-up on #175).
    ("Skills: OAuth, SAML 2.0.", "OAuth (2.0)", "OAuth"),
    ("Skills: OAuth, SAML 2.0.", "OAuth 2.0", "OAuth"),
    ("Python. 3 years of experience.", "Python (3)", "Python"),
    ("Python. 3 years of experience.", "Python 3", "Python"),
    ("Java 8, Spring Boot 3", "Java (3)", "Java"),
    # A version the résumé prints after that skill stays, however the item writes it.
    ("Skills: OAuth 2.0, SAML", "OAuth (2.0)", "OAuth (2.0)"),
    ("SQL Server 2022/2019", "SQL Server (2019, 2022)", "SQL Server (2019, 2022)"),
    ("SQL Server 2022/2019", "SQL Server (2019, 2025)", "SQL Server (2019)"),
    ("SQL Server 2022/2019", "SQL Server  2025", "SQL Server"),
    ("Java 8, 11 and 17", "Java 17", "Java 17"),
    ("Java 8, 11 and 17", "Java [11]", "Java [11]"),
    (".NET 8/7/6", ".NET 8/6", ".NET 8/6"),
    (".NET 8/7/6", ".NET 9/8", ".NET 8"),
    ("CSS3, HTML5", "CSS (3)", "CSS (3)"),
    ("Python v3.11", "Python 3.11", "Python 3.11"),
    # A bracket that lists tools is those tools, each checked on its own; a version inside it is that tool's.
    ("AWS (EC2, S3), Spring 5", "AWS (EC2, S3)", "AWS (EC2, S3)"),
    ("Java 8, Spring 5", "Java (8, Spring 5)", "Java (8, Spring 5)"),
    ("Java 8, Spring 5", "Java (11, Spring 6)", "Java (Spring)"),
    ("Java 8, Spring 5", "Java (8, Kafka)", ""),
    # However a list joins its versions, each one is that skill's (Abdul's third review on #175).
    ("Java 8, Spring 11", "Java (8 and 11)", "Java (8)"),
    ("Java 8, Spring 11", "Java (8 & 11)", "Java (8)"),
    ("Java 8, Spring 11", "Java (8 or 11)", "Java (8)"),
    ("Java 8, Spring 11", "Java (8/11)", "Java (8)"),
    ("Java 8, Spring 11", "Java (8 / 11)", "Java (8)"),
    ("Java 8, Spring 11", "Java 8 and 11", "Java 8"),
    ("Java 8, Spring 11", "Java 8 & 11", "Java 8"),
    ("Java 8, Spring 11", "Java (11 and 8)", "Java (8)"),
    ("Java 8, Spring 11", "Java (11 & 17)", "Java"),
    ("Java 8 and 11", "Java (8 and 11)", "Java (8 and 11)"),
    ("Java 8 & 11", "Java 8 and 11", "Java 8 and 11"),
    ("Java 8, 11 and 17", "Java (8, 11 and 21)", "Java (8, 11)"),
    ("SQL Server 2019, Java 2022", "SQL Server (2019 and 2022)", "SQL Server (2019)"),
    ("SQL Server 2019 and 2022", "SQL Server (2019 & 2022)", "SQL Server (2019 & 2022)"),
    # A version after a describing word, or with no skill before it, names nothing: the item stops at its last skill.
    ("Java 8, Spring 11", "Java with 11", "Java"),
    ("Java 8, Spring 11", "Kafka and Java with 11 or 17", ""),
    ("Java 8, Kafka", "Java 8 and Kafka on 3 clusters", "Java 8 and Kafka on 3 clusters"),   # a count, not a version
    ("Java 8, Kafka", "Kafka with 3", "Kafka"),
    ("Java 8, Spring 11", "11", ""),
    # Both sides read the same joins: "or" in the résumé lists versions as it does in the item (Abdul's fourth review).
    ("Java 8 or 11", "Java 8 or 11", "Java 8 or 11"),
    ("Java 8 or 11", "Java (8 or 11)", "Java (8 or 11)"),
    ("Java 8 & 11", "Java 8/11", "Java 8/11"),
    ("SQL Server 2019 or 2022", "SQL Server (2019, 2022)", "SQL Server (2019, 2022)"),
    # A number followed by a named word is part of that skill's name, as it was before the version rule.
    ("360 Feedback, 24/7 Support, 401(k) Administration", "360 Feedback", "360 Feedback"),
    ("360 Feedback, 24/7 Support, 401(k) Administration", "24/7 Support", "24/7 Support"),
    ("360 Feedback, 24/7 Support, 401(k) Administration", "401(k) Administration", "401(k) Administration"),
    ("Office 365, 24/7 Support", "Office 365 (24/7 Support)", "Office 365 (24/7 Support)"),
    ("Java 8", "360 Feedback", ""),
    # A cut takes its join with it, so a kept version never reads as a skill of its own.
    ("Java 11", "Java 8, 11", "Java 11"),
    ("Java 11", "Java 8 and 11", "Java 11"),
    ("Java 11", "Java (8, 11)", "Java (11)"),
    ("Java 8, 17", "Java 8, 11 and 17", "Java 8 and 17"),
    ("Java 17", "Java 8, 11 and 17", "Java 17"),
])
def test_a_version_counts_only_where_the_resume_prints_it_after_that_skill(resume, item, now):
    assert competency_gate.checked_item(item, competency_gate._plain(resume)) == now


def test_a_list_split_at_its_commas_keeps_its_versions_with_their_skill():
    """"Java 8, 11, 17" is split into items at its commas; "11" and "17" alone matched any 11 or 17 in the résumé."""
    draft = {"core_competencies": [{"label": "Languages", "text": "Java 8, 11, 17, Spring 11"}]}
    draft, changes = competency_gate.checked_competencies(draft, "Java 8, Spring 11, Kafka 17")
    assert draft["core_competencies"][0]["text"] == "Java 8, Spring 11"
    assert changes == [{"item": "Java 8, 11, 17", "now": "Java 8"}]


@pytest.mark.parametrize("resume,text,now", [
    ("Java 8, Spring 11", "Java (8 and 11)", "Java (8)"),
    ("Java 8, Spring 11", "Java (8 & 11)", "Java (8)"),
    ("Java 8, Spring 11", "Java (8, 11)", "Java (8)"),
    ("Java 8, Spring 11", "Java (8/11)", "Java (8)"),
    ("Java 8 and 11", "Java (8 and 11)", "Java (8 and 11)"),
    ("SQL Server 2019, Java 2022", "SQL Server (2019 and 2022)", "SQL Server (2019)"),
])
def test_abduls_cases_through_the_whole_check(resume, text, now):
    """Abdul's third review on #175, as he reproduced it: through `checked_competencies`, with the change reported."""
    draft = {"core_competencies": [{"label": "Languages", "text": text}]}
    draft, changes = competency_gate.checked_competencies(draft, resume)
    assert draft["core_competencies"][0]["text"] == now
    assert changes == ([] if now == text else [{"item": text, "now": now}])
