"""The résumé tailor's five steps (docs/team/tailoring.md; the tailoring handoff §13), on recorded replies: no model
is called. Ported from JobNavigator's tests/test_mads_tailor.py; its tests of the route's mode names, of other models
and of thinking are left out (BenchQ runs Luna without thinking only). Added: the request each call sends (§1), the
failures (Q8) and the replay."""
import asyncio
import json
from contextlib import asynccontextmanager

import pytest

from backend.resume_tailor import pipeline, schemas
from backend.resume_tailor.settings import default_setup
from backend.tests.resume_tailor_samples import ANALYSIS, BASE, DRAFT, POSTING, REVIEW, REVISE, VERIFY

SETUP = default_setup(api_key="test-key")


@asynccontextmanager
async def _untracked(*args, **kwargs):
    """track_llm_call without its llm_call_log row: these tests have no database."""
    class _Tracker:
        def record(self, response):
            return response
    yield _Tracker()


def _replies_from(monkeypatch, replies: list, seen: list | None = None):
    async def fake(prompt, system, **kwargs):
        if seen is not None:
            seen.append({"prompt": prompt, "system": system, **kwargs})
        reply = replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return {"text": reply if isinstance(reply, str) else json.dumps(reply),
                "usage": {"input_tokens": 10, "output_tokens": 5}}
    monkeypatch.setattr(pipeline, "call_llm", fake)
    monkeypatch.setattr(pipeline, "track_llm_call", _untracked)


def _fake_model(monkeypatch, seen: list, revised: dict | None = None):
    _replies_from(monkeypatch, [ANALYSIS, DRAFT, REVIEW, revised if revised is not None else REVISE, VERIFY], seen)


def _run(base=BASE):
    return asyncio.run(pipeline.tailor(base, POSTING, setup=SETUP))


def _name(call) -> str:
    return call["response_format"]["json_schema"]["name"]


def test_five_steps_on_luna_through_openrouter(monkeypatch):
    seen = []
    _fake_model(monkeypatch, seen)
    copy = _run()
    assert [_name(call) for call in seen] == ["mads_analyse", "mads_draft", "mads_review", "mads_revise", "mads_verify"]
    assert {call["model"] for call in seen} == {"openai/gpt-6-luna"}
    assert {call["provider"] for call in seen} == {"openrouter"}
    assert set(copy["_focused_report"]["seconds"]) == {"analyse", "draft", "review", "revise", "verify"}


def test_each_call_is_the_handoffs_request(monkeypatch):
    """§1: the strict format with require_parameters, reasoning off, no temperature, 12,000 tokens, no fallback model,
    a cut-off reply retried; the key from the setup."""
    seen = []
    _fake_model(monkeypatch, seen)
    _run()
    for call in seen:
        assert call["response_format"]["type"] == "json_schema" and call["response_format"]["json_schema"]["strict"]
        assert call["reasoning_off"] is True and call["use_fallback"] is False and call["retry_cut_off"] is True
        assert call["max_tokens"] == 12000 and call["api_key"] == "test-key" and call["effort"] == ""
        assert "temperature" not in call


def test_the_prompts_carry_his_rules_and_the_resume_not_a_profile(monkeypatch):
    seen = []
    _fake_model(monkeypatch, seen)
    _run()
    draft_prompt = seen[1]["prompt"]
    for rule in ("8 bullets for every role", "each is shown where the resume supports it, or listed in gaps",
                 "could the candidate explain the line in an interview without backtracking",
                 "Where you would use an em dash, write a spaced hyphen", "elevator pitch", "Cut by signal"):
        assert rule in draft_prompt
    assert "ROLE 1" in draft_prompt and "JOB POSTING" in draft_prompt and "<<<RESUME>>>" in draft_prompt
    assert "hiring manager's proxy" in seen[2]["system"]
    assert "Part A" in seen[2]["prompt"] and "Backend Developer specializing in Python" in seen[2]["prompt"]


def test_the_reviewers_exact_edits_are_applied_and_missing_ones_skipped(monkeypatch):
    seen = []
    _fake_model(monkeypatch, seen)
    copy = _run()
    revise_prompt = seen[3]["prompt"]
    assert "Python Backend Developer specializing in AWS APIs" in revise_prompt
    assert "Lead the profile with the 40 teams." in revise_prompt
    assert copy["_focused_report"]["review_edits_applied"] == 1


def test_the_verify_edits_reach_the_copy(monkeypatch):
    _fake_model(monkeypatch, [])
    copy = _run()
    assert copy["experience"][1]["bullets"] == ["Maintained a SQL reporting database for the reporting team."]
    assert copy["_focused_report"]["verify_edits_applied"] == 1


def test_the_copy_is_our_resume_with_the_resumes_facts(monkeypatch):
    _fake_model(monkeypatch, [])
    copy = _run()
    assert copy["header"]["target_title"] == "Backend Developer specializing in Python"
    assert copy["summary"].startswith("Backend developer with 7+ years")
    assert copy["skills"]["Infrastructure"] == "CloudFormation, conceptually aligned with Terraform."
    assert [role["company"] for role in copy["experience"]] == ["Acme", "Beta"]
    assert " - " in copy["experience"][1]["date"]
    report = copy["_focused_report"]
    assert report["gaps"] == ["Code reviews"] and "stretch_flags" not in report
    assert [r["kind"] for r in report["requirements"]] == ["must", "must", "duty"]


def test_a_revision_that_leaves_a_part_empty_keeps_the_draft_part(monkeypatch):
    """Revise rewrites the whole CV (2026-11-29): as edits it could not move a bullet, and reordering left repeats."""
    seen = []
    _fake_model(monkeypatch, seen, revised={**DRAFT, "core_competencies": [], "profile_statement": ""})
    copy = _run()
    assert '"role_number"' in seen[3]["prompt"] and _name(seen[3]) == "mads_revise"
    assert copy["summary"].startswith("Backend developer with 7+ years")
    assert "Python APIs" in copy["skills"]


def test_with_the_edits_skips_text_found_twice():
    draft = {"headline": "Python", "profile_statement": "Python and Python", "core_competencies": [], "experience": []}
    edited, applied, missed = pipeline.with_the_edits(draft, [{"old": "Python", "new": "Go"}])
    assert applied == 0 and edited == draft
    assert missed == [{"old": "Python", "why": "found more than once in the CV"}]


def test_markdown_bold_in_a_label_is_not_printed(monkeypatch):
    bold = {**DRAFT, "core_competencies": [{"label": "**Python APIs**", "text": "REST APIs in Python."}]}
    _fake_model(monkeypatch, [], revised=bold)
    assert "Python APIs" in _run()["skills"]


def test_an_edit_with_an_empty_replacement_drops_the_bullet():
    draft = {"headline": "", "profile_statement": "", "core_competencies": [],
             "experience": [{"role_number": 1, "bullets": ["Built A.", "Built B."]}]}
    edited, applied, missed = pipeline.with_the_edits(draft, [{"old": "  - Built B.", "new": ""}])
    assert applied == 1 and missed == [] and edited["experience"][0]["bullets"] == ["Built A.", ""]


def test_the_verify_step_checks_repetition_and_verbs_and_leaves_counts_to_the_code(monkeypatch):
    """v15 (2026-11-28): bullet_counts.py counts after this step, so the model no longer does (it miscounted)."""
    seen = []
    _fake_model(monkeypatch, seen)
    _run()
    verify = seen[4]["prompt"]
    assert "Repetition: no two bullets" in verify and "Participated in code reviews" in verify
    assert "Bullet counts and dashes are fixed in code after this step" in verify and "exactly 8" not in verify
    assert "(2 bullets)" in verify


# ── Every step reads the latest CV, and no edit is lost in silence ─────────────

def _marked(text):
    """DRAFT with the latest role's first bullet replaced by a marker, so each version can be traced."""
    return {**DRAFT, "experience": [{"role_number": 1, "bullets": [text, "Provisioned AWS environments with "
                                                                         "CloudFormation templates."]},
                                    DRAFT["experience"][1]]}


def test_each_step_reads_the_latest_cv_and_the_copy_carries_the_last_edit(monkeypatch):
    seen = []
    review = {**REVIEW, "edits": [{"old": "DRAFT-MARK bullet.", "new": "REVIEWED-MARK bullet.",
                                   "reason": "keyword"}]}
    # The last edit is a sentence role 1 states, so the code gate after verify keeps it as written.
    verified = "Built event-driven workers with RabbitMQ in Python."
    verify = {**VERIFY, "edits": [{"old": "REVISED-MARK bullet.", "new": verified, "reason": "keyword"}]}
    _replies_from(monkeypatch, [ANALYSIS, _marked("DRAFT-MARK bullet."), review, _marked("REVISED-MARK bullet."),
                                verify], seen)
    copy = _run()
    review_prompt, revise_prompt, verify_prompt = (call["prompt"] for call in seen[2:5])
    assert "DRAFT-MARK" in review_prompt                                   # the reviewer reads the draft
    assert "REVIEWED-MARK" in revise_prompt and "DRAFT-MARK" not in revise_prompt    # Part A applied before revise
    assert "REVISED-MARK" in verify_prompt and "REVIEWED-MARK" not in verify_prompt  # verify reads the revision
    assert copy["experience"][0]["bullets"][0] == verified                 # the copy carries the last edit
    report = copy["_focused_report"]
    assert report["fact_gate_changes"] == []
    assert report["review_edits_applied"] == 1 and report["verify_edits_applied"] == 1
    assert report["review_edits_missed"] == [] and report["verify_edits_missed"] == []


def test_an_edit_quoting_the_original_resume_is_reported_not_lost(monkeypatch):
    verify = {**VERIFY, "edits": [{"old": "Organised the team's yearly offsite.", "new": "x"},
                                  {"old": "Built REST APIs with Python and FastAPI for 40 internal teams.",
                                   "new": "x"},
                                  {"old": "A sentence nobody wrote.", "new": "x"}]}
    _replies_from(monkeypatch, [ANALYSIS, DRAFT, REVIEW, REVISE, verify])
    base = {**BASE, "experience": [{**BASE["experience"][0], "bullets": BASE["experience"][0]["bullets"]
                                    + ["Organised the team's yearly offsite."]}] + BASE["experience"][1:]}
    missed = _run(base)["_focused_report"]["verify_edits_missed"]
    assert [entry["why"] for entry in missed] == ["quotes the original résumé, not the CV", "not in the CV",
                                                  "not in the CV"]


def test_the_verify_prompt_puts_the_cv_after_the_data_and_names_it_as_the_only_source_of_edits(monkeypatch):
    """The data first and the task last (v15): the résumé, the posting, then the CV under its own heading."""
    seen = []
    _fake_model(monkeypatch, seen)
    _run()
    verify = seen[4]["prompt"]
    heading = verify.index("THE TAILORED CV (the document you are verifying")
    assert heading > verify.index("<<<RESUME>>>") and heading > verify.index("JOB POSTING")
    assert "Maintained a SQL reporting database." in verify[heading:]
    assert verify.index("Verify the tailored CV above") > heading
    assert "never from the resume" in verify


def test_verify_adds_a_missing_skill_only_with_the_resumes_evidence(monkeypatch):
    """v16 (2026-11-28): with a note saying only where a skill would go, verify moved the draft's gaps (OpenID Connect,
    RAG) into the competencies. The note now names where the resume states it; a skill it can't point to is a gap."""
    seen = []
    _fake_model(monkeypatch, seen)
    _run()
    verify = seen[4]["prompt"]
    assert "The note names where the resume states it" in verify
    assert "A keyword you can't point to in the resume is a gap" in verify
    coverage = seen[4]["response_format"]["json_schema"]["schema"]["properties"]["keyword_coverage"]["items"]
    assert "where the resume states it" in coverage["properties"]["note"]["description"]


def test_a_quoted_run_of_a_roles_bullets_under_its_role_line_is_trimmed():
    draft = {"core_competencies": [], "experience": [
        {"role_number": 1, "bullets": ["Built A.", "Built B.", "Built C."]},
        {"role_number": 2, "bullets": ["Built D."]}]}
    old = "Developer | Acme | Jan 2021 - Present (3 bullets)\n  - Built A.\n  - Built B.\n  - Built C."
    new = "Developer | Acme | Jan 2021 - Present (2 bullets)\n  - Built A and B.\n  - Built C."
    edited, applied, missed = pipeline.with_the_edits(draft, [{"old": old, "new": new}])
    assert applied == 1 and missed == []
    assert edited["experience"][0]["bullets"] == ["Built A and B.", "Built C."]
    assert edited["experience"][1]["bullets"] == ["Built D."]


def test_a_competency_quoted_as_the_reader_saw_it_is_edited():
    draft = {"core_competencies": [{"label": "**CI/CD**", "text": "Jenkins pipelines."}], "experience": []}
    edit = {"old": "**CI/CD**: Jenkins pipelines.", "new": "CI/CD Automation: Jenkins and Git pipelines."}
    edited, applied, missed = pipeline.with_the_edits(draft, [edit])
    assert applied == 1 and missed == []
    assert edited["core_competencies"][0] == {"label": "CI/CD Automation", "text": "Jenkins and Git pipelines."}


def test_a_list_marker_the_model_wrote_into_a_bullet_is_never_printed(monkeypatch):
    marked = {**DRAFT, "experience": [{"role_number": 1, "bullets": ["- Built REST APIs.", "• - Provisioned AWS.", "- "]},
                                      DRAFT["experience"][1]]}
    _fake_model(monkeypatch, [], revised=marked)
    copy = _run()
    assert copy["experience"][0]["bullets"] == ["Built REST APIs.", "Provisioned AWS."]


def test_the_cv_is_written_without_pronouns_and_with_a_short_dateless_profile(monkeypatch):
    seen = []
    _fake_model(monkeypatch, seen)
    _run()
    draft, verify = seen[1]["prompt"], seen[4]["prompt"]
    assert 'with no "I", "my", "me" or "we"' in draft
    assert "3-4 lines, at most about 80 words" in draft
    assert "Total years of experience only; dates and the role-by-role timeline belong in the experience section" in draft
    assert "I bring" not in draft and "my daily toolkit" not in draft
    assert "no personal pronouns" in verify and "total years only, with no dates or timeline" in verify


def test_only_the_verify_step_sees_the_bullet_counts(monkeypatch):
    seen = []
    _fake_model(monkeypatch, seen)
    _run()
    assert "bullets)" not in seen[2]["prompt"]       # the reviewer
    assert "(2 bullets)" in seen[4]["prompt"]        # verify


def test_a_replacement_holding_an_editors_note_is_refused_and_reported():
    draft = {"core_competencies": [], "experience": [{"role_number": 1, "bullets": ["Built A.", "Built B."]}]}
    edit = {"old": "  - Built B.",
            "new": "  - Built B.\n\n  [Reduce this role from 10 bullets to no more than 6, keeping React.]"}
    edited, applied, missed = pipeline.with_the_edits(draft, [edit])
    assert applied == 0 and edited["experience"][0]["bullets"] == ["Built A.", "Built B."]
    assert missed[0]["why"] == "the replacement is not CV text (an editor's note)"


def test_one_bullet_replaced_by_several_lines_is_refused():
    draft = {"core_competencies": [], "experience": [{"role_number": 1, "bullets": ["Built A.", "Built B."]}]}
    edit = {"old": "Built B.", "new": "Built B.\nAlso built C."}
    edited, applied, missed = pipeline.with_the_edits(draft, [edit])
    assert applied == 0 and missed[0]["why"] == "the replacement is not CV text (one line replaced by several)"


def test_the_list_marker_comes_off_the_replacement_too():
    draft = {"core_competencies": [], "experience": [{"role_number": 1, "bullets": ["Built A."]}]}
    edited, applied, _ = pipeline.with_the_edits(draft, [{"old": "  - Built A.", "new": "  - Built A in Python."}])
    assert applied == 1 and edited["experience"][0]["bullets"] == ["Built A in Python."]


def test_the_verify_prompt_forbids_notes_in_replacements(monkeypatch):
    seen = []
    _fake_model(monkeypatch, seen)
    _run()
    edits = seen[4]["response_format"]["json_schema"]["schema"]["properties"]["edits"]["items"]["properties"]
    assert "never a note, an instruction or a bracketed comment" in edits["new"]["description"]


# ── Strict response formats ─────────────────────────────────────────────────────

FORMATS = {"analyse": schemas.ANALYSIS_SCHEMA, "draft": schemas.DRAFT_SCHEMA, "review": schemas.REVIEW_SCHEMA,
           "revise": schemas.DRAFT_SCHEMA, "verify": schemas.VERIFY_SCHEMA}


def _nodes(node, path="$"):
    yield path, node
    for name, child in (node.get("properties") or {}).items():
        yield from _nodes(child, f"{path}.{name}")
    if "items" in node:
        yield from _nodes(node["items"], f"{path}[]")


def test_every_format_is_strict_and_every_field_is_described():
    for step, schema in FORMATS.items():
        for path, node in _nodes(schema):
            assert node.get("description"), f"{step} {path} has no description"
            if node.get("type") == "object":
                assert node["additionalProperties"] is False, f"{step} {path} allows extra fields"
                assert node["required"] == list(node["properties"]), f"{step} {path} leaves a field optional"


def test_fixed_values_are_enums():
    requirement = schemas.ANALYSIS_SCHEMA["properties"]["requirements"]["items"]["properties"]
    assert requirement["priority"]["enum"] == ["required", "preferred", "duty"]
    assert requirement["status"]["enum"] == ["matched", "adjacent", "gap"]
    assert schemas.REVIEW_SCHEMA["properties"]["edits"]["items"]["properties"]["reason"]["enum"] == \
        ["keyword", "reframing", "style", "grounding"]
    coverage = schemas.VERIFY_SCHEMA["properties"]["keyword_coverage"]["items"]["properties"]["status"]
    assert coverage["enum"] == ["covered", "synonym-only", "missing (have it)", "missing (gap)"]


def test_each_call_sends_its_strict_format_and_the_prompt_no_longer_lists_the_fields(monkeypatch):
    seen = []
    _fake_model(monkeypatch, seen)
    _run()
    for call, (step, schema) in zip(seen, FORMATS.items()):
        assert _name(call) == f"mads_{step}" and call["response_format"]["json_schema"]["schema"] == schema
        assert "Return:" not in call["prompt"] and "\n- headline:" not in call["prompt"]
    assert "each field's description says what goes in it" in seen[0]["prompt"]


def test_the_cv_never_comments_on_the_resume(monkeypatch):
    seen = []
    _fake_model(monkeypatch, seen)
    _run()
    assert "The CV talks about the candidate's work, not about the resume" in seen[1]["prompt"]
    assert "no line says what the resume lists or doesn't state" in seen[4]["prompt"]
    competency = schemas.DRAFT_SCHEMA["properties"]["core_competencies"]["items"]["properties"]["text"]
    assert "never commentary about the resume" in competency["description"]


def test_the_skills_heading_says_the_list_is_names_not_work():
    labelled = pipeline.with_the_skills_list_labelled("Name: Candidate\n\nSKILLS\n  1. Cloud: AWS\n\nROLE 1: Developer")
    assert labelled.split("\n")[2] == pipeline.SKILLS_LIST_HEADING
    assert "SKILLS\n" not in labelled


# ── Failures (decided 2026-11-12, Q8): a failed step fails the run, with a reason class ──────────────────────────────

def test_a_model_that_fails_every_attempt_fails_the_run_naming_the_step(monkeypatch):
    _replies_from(monkeypatch, [ANALYSIS, RuntimeError("502 from the provider")])
    with pytest.raises(pipeline.TailorFailed) as failed:
        _run()
    assert (failed.value.code, failed.value.step) == (pipeline.PROVIDER_FAILED, "draft")


def test_a_reply_that_is_not_json_is_asked_for_once_more(monkeypatch):
    seen = []
    _replies_from(monkeypatch, ["Sure! Here is the analysis.", ANALYSIS, DRAFT, REVIEW, REVISE, VERIFY], seen)
    copy = _run()
    assert len(seen) == 6 and copy["experience"]
    assert seen[1]["prompt"].endswith("Reply with the JSON object only, nothing before or after it.")
    assert not seen[0]["prompt"].endswith("nothing before or after it.")


def test_a_second_unreadable_reply_fails_the_run(monkeypatch):
    _replies_from(monkeypatch, [ANALYSIS, "no json", "still no json"])
    with pytest.raises(pipeline.TailorFailed) as failed:
        _run()
    assert (failed.value.code, failed.value.step) == (pipeline.UNREADABLE_REPLY, "draft")


# ── Replay (§13): the same replies give the same copy and report every time ──────────────────────────────────────────

def test_a_replay_gives_the_same_copy_and_report(monkeypatch):
    def once():
        _fake_model(monkeypatch, [])
        copy = _run()
        copy["_focused_report"].pop("seconds")
        return copy
    first, second = once(), once()
    assert first == second
    # The latest role gets a third bullet from its own résumé lines: it holds 3, under the 6 asked (2026-11-17).
    assert first["experience"][0]["bullets"] == ["Built REST APIs with Python on AWS for 40 internal teams.",
                                                 "Provisioned AWS environments with CloudFormation templates.",
                                                 "Built event-driven workers with RabbitMQ."]


# ── No contact detail reaches the model (Zuhair 2026-12-01; backend/candidates/pii.py) ───────────────────────────────

PRIVATE_BASE = {**BASE, "header": {
    "name": "Asha Verma", "title": "Backend Developer",
    "contact_items": [{"text": "Austin, TX", "url": ""}, {"text": "asha.verma@example.test", "url": "mailto:asha.verma@example.test"},
                      {"text": "+1 (512) 555-0147", "url": ""}, {"text": "H-1B", "url": ""},
                      {"text": "github.com/ashav0", "url": "https://github.com/ashav0"},
                      {"text": "linkedin.com/in/asha-verma-0", "url": "https://linkedin.com/in/asha-verma-0"}],
    "contact": {"location": "Austin, TX", "email": "asha.verma@example.test", "phone": "+1 (512) 555-0147",
                "github": "https://github.com/ashav0", "linkedin": "https://linkedin.com/in/asha-verma-0"}},
    "summary": "Asha Verma: backend developer with 7+ years in Python and AWS.",
    "experience": [{**BASE["experience"][0], "bullets": BASE["experience"][0]["bullets"] + [
        "Published the SDK at github.com/ashav0/sdk."]}, BASE["experience"][1]]}
PRIVATE = ("asha verma", "asha.verma@example.test", "555-0147", "linkedin.com/in/asha", "github.com/ashav0", "ashav0")


def test_no_contact_detail_appears_in_any_tailoring_prompt(monkeypatch):
    """The name, email, phone, GitHub and LinkedIn never leave for OpenRouter, in any of the five steps; the location
    and work authorization do. A link in a bullet goes as a code and comes back in the copy."""
    seen = []
    with_link = {**DRAFT, "experience": [{"role_number": 1, "bullets": [
        "Built REST APIs with Python on AWS for 40 internal teams.", "Published the SDK at [GITHUB_1]."]},
        DRAFT["experience"][1]]}
    _replies_from(monkeypatch, [ANALYSIS, with_link, REVIEW, with_link, VERIFY], seen)
    copy = _run(PRIVATE_BASE)
    assert len(seen) == 5
    for call in seen:
        sent = (call["prompt"] + call["system"]).lower()
        assert not [value for value in PRIVATE if value in sent], [value for value in PRIVATE if value in sent]
    first = seen[0]["prompt"]
    assert "Contact line: Austin, TX | H-1B" in first and "Name:" not in first
    assert "Published the SDK at github.com/ashav0/sdk." in copy["experience"][0]["bullets"]


def test_review_and_verify_get_the_masked_employer_and_links_too(monkeypatch):
    """Abdul's review (2026-12-02): review and verify read the draft through `cv_as_text`, which writes each role's
    employer from the résumé, so "Asha Verma Consulting" went out whole in those two steps. Every prompt is masked as
    it leaves now; the copy prints the employer and the bare portfolio link as written."""
    seen = []
    first_role = {**BASE["experience"][0], "company": "Asha Verma Consulting",
                  "bullets": BASE["experience"][0]["bullets"] + ["Shipped the demos at ashaverma.dev/projects."]}
    base = {**PRIVATE_BASE, "experience": [first_role, BASE["experience"][1]]}
    with_link = {**DRAFT, "experience": [{"role_number": 1, "bullets": [
        "Built REST APIs with Python on AWS for 40 internal teams.", "Shipped the demos at [LINK_1]."]},
        DRAFT["experience"][1]]}
    _replies_from(monkeypatch, [ANALYSIS, with_link, REVIEW, with_link, VERIFY], seen)
    copy = _run(base)
    assert len(seen) == 5
    for call in seen:
        sent = (call["prompt"] + call["system"]).lower()
        leaked = [value for value in PRIVATE + ("ashaverma.dev",) if value in sent]
        assert not leaked, (_name(call), leaked)
    assert "[NAME] Consulting" in seen[2]["prompt"] and "[NAME] Consulting" in seen[4]["prompt"]
    assert copy["experience"][0]["company"] == "Asha Verma Consulting"
    assert "Shipped the demos at ashaverma.dev/projects." in copy["experience"][0]["bullets"]


def test_the_contact_lines_portfolio_is_masked_and_a_headlines_tools_stay(monkeypatch):
    """Abdul's follow-up review (2026-12-03): a portfolio item reaches the "Contact line:" as written and went out whole;
    tools in the headline must stay, so the tailor never reads its first lines as a header."""
    seen = []
    header = {**PRIVATE_BASE["header"], "title": "Senior Developer | ASP.NET, socket.io",
              "contact_items": PRIVATE_BASE["header"]["contact_items"] + [{"text": "ashbuilds.dev", "url": ""}]}
    _replies_from(monkeypatch, [ANALYSIS, DRAFT, REVIEW, DRAFT, VERIFY], seen)
    _run({**PRIVATE_BASE, "header": header})
    first = seen[0]["prompt"]
    assert "ashbuilds" not in first and "Headline: Senior Developer | ASP.NET, socket.io" in first, first[:400]


def test_a_portfolio_in_the_contact_line_goes_out_masked_in_a_bullet_too(monkeypatch):
    """CodeAnt on #177 (2026-12-08): the contact line's "ashbuilds.dev" was masked, the same site in a bullet wasn't."""
    seen = []
    header = {**PRIVATE_BASE["header"],
              "contact_items": PRIVATE_BASE["header"]["contact_items"] + [{"text": "ashbuilds.dev", "url": ""}]}
    first_role = {**BASE["experience"][0], "bullets": BASE["experience"][0]["bullets"] + ["Shipped ashbuilds.dev/chat."]}
    _replies_from(monkeypatch, [ANALYSIS, DRAFT, REVIEW, DRAFT, VERIFY], seen)
    _run({**PRIVATE_BASE, "header": header, "experience": [first_role, BASE["experience"][1]]})
    for call in seen:
        assert "ashbuilds" not in (call["prompt"] + call["system"]).lower(), _name(call)


def test_a_projects_own_link_goes_out_masked_wherever_a_bullet_mentions_it(monkeypatch):
    """2026-12-08: the stored projects' links are the candidate's own (`pii.Masked.mask`'s `sites`); the numbered text
    never shows them, a bullet may."""
    seen = []
    project = {**BASE["projects"][0], "url": "https://kaggle.com/asha-v",
               "bullets": BASE["projects"][0]["bullets"] + ["Notebooks at Kaggle.com/asha-v/titanic."]}
    _replies_from(monkeypatch, [ANALYSIS, DRAFT, REVIEW, DRAFT, VERIFY], seen)
    _run({**PRIVATE_BASE, "projects": [project]})
    assert "[LINK_1]" in seen[0]["prompt"]
    for call in seen:
        assert "kaggle.com/asha" not in (call["prompt"] + call["system"]).lower(), _name(call)
