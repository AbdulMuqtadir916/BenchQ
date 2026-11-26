"""match-1.7 (2026-11-25): the fixes measured against AI judges on 51 real jobs (Downloads/match_benchmark).

Each test pins one failure the benchmark found, with the case that showed it."""
from datetime import date
from types import SimpleNamespace

from backend.match import ats_match as m
from backend.match.job_quality import outside_country
from backend.match.main_skills import technologies
from backend.match.work_auth import GREEN_CARD_ONLY

TODAY = date(2026, 11, 25)


def dotnet_resume(**changes) -> dict:
    base = {
        "header": {"name": "Pat Example", "title": "Senior Full Stack .NET Developer"},
        "summary": ".NET developer with 9 years building web applications.",
        "skills": {"Backend": "C#, ASP.NET Core, SQL Server", "Frontend": "Angular, JavaScript"},
        "experience": [{"title": "Senior .NET Developer", "company": "Acme", "start": "2017-01", "current": True,
                        "bullets": ["Built ASP.NET Core Web APIs in C# with SQL Server and Entity Framework",
                                    "Built Angular front ends with JavaScript and jQuery",
                                    "Built REST APIs with secure, consistent API communication"]}],
        "education": [{"degree": "B.S. Computer Science", "school": "UT", "years": "2016"}],
    }
    base.update(changes)
    return base


def score(job: dict, resume=None, **kwargs) -> dict:
    return m.ats_match(resume or dotnet_resume(), job, wanted_titles=["Full Stack .NET Developer"], today=TODAY, **kwargs)


# ── The dictionary's tags ────────────────────────────────────────────────────────

def test_a_tag_written_as_a_product_name_counts_and_an_everyday_word_does_not():
    assert "sitefinity" in technologies("Expert in Progress Sitefinity CMS development")
    assert "crm" in technologies("Connect agents to the CRM and CDP")
    assert "metadata" not in technologies("Store the metadata for each record")   # a lower-case everyday word
    assert "nc" not in technologies("Located in Raleigh, NC")                       # a state, not netcat


def test_the_resume_side_takes_a_tag_however_it_is_written():
    assert "sitefinity" in technologies("built sites in sitefinity", any_tag=True)


def test_a_missing_headline_platform_no_longer_scores_near_100():
    """Spinutech: Sitefinity was invisible, so the job read '7 of 7 technologies' and scored 99 (judges: 41)."""
    job = {"title": "Senior Full Stack .NET Developer (Sitefinity CMS)", "description": (
        "Requirements\n- 5+ years of Progress Sitefinity CMS development\n- Sitefinity widgets and modules\n"
        "- C# and ASP.NET MVC\n- SQL Server\n- JavaScript and jQuery")}
    out = score(job)
    assert "sitefinity" in out["keywords"]["missing"]
    assert out["score"] < 80, out["parts"]


# ── Eligibility and place ────────────────────────────────────────────────────────

def test_citizen_or_green_card_holder_required_is_read():
    assert GREEN_CARD_ONLY.search("US Citizen or Green Card holder (required)")
    assert GREEN_CARD_ONLY.search("USC/GC holders required")
    job = {"title": "Senior Full Stack Developer (.NET)", "description": "US Citizen or Green Card holder (required)\n"
           "- C# and ASP.NET Core"}
    out = score(job, candidate={"work_auth": "H1B", "needs_sponsorship": True})
    assert out["score"] <= m.CAP


def test_a_job_located_abroad_that_takes_us_candidates_is_not_abroad():
    """Jobgether: located in Canada, 'fully remote ... for candidates based in the United States or Canada'."""
    posting = SimpleNamespace(title="Senior Full Stack .NET Developer", location="Canada", description=(
        "Fully remote working arrangement for candidates based in the United States or Canada."))
    assert outside_country(posting, "US") == ""
    abroad = SimpleNamespace(title="Developer", location="Canada", description="Must be based in Toronto.")
    assert outside_country(abroad, "US")


# ── Years, enrollment ────────────────────────────────────────────────────────────

def test_years_of_relevant_work_are_read_as_years_asked():
    job = {"title": "Machine Learning Engineer", "description": "- Typically 2–5 years of relevant work or equivalent"}
    assert score(job)["experience"]["asked"] == 2


def test_holding_under_half_the_years_asked_lowers_the_whole_score():
    job = {"title": "Full Stack .NET Developer", "description": "Requirements\n- 6+ years of experience with C#\n"
           "- ASP.NET Core\n- SQL Server"}
    junior = dotnet_resume(experience=[{**dotnet_resume()["experience"][0], "start": "2025-06"}])
    full, short = score(job), score(job, resume=junior)
    assert short["score"] < full["score"] * 0.8


def test_a_role_for_enrolled_students_is_held_at_the_cap():
    job = {"title": "Software Engineer Intern (.NET)", "description": "Requirements\n"
           "- Currently enrolled in a Bachelor's or Master's program\n- C# and ASP.NET Core"}
    out = score(job)
    assert out["score"] <= m.CAP and any("enrolled" in cap for cap in out["caps"])


def test_an_internship_that_does_not_require_enrollment_is_not_capped_for_it():
    job = {"title": "Full Stack .NET Developer Intern", "description": "Requirements\n- C# and ASP.NET Core"}
    assert not any("enrolled" in cap for cap in score(job)["caps"])


# ── Soft skills, title ───────────────────────────────────────────────────────────

def test_api_communication_is_not_the_communication_skill():
    """The tailored copy scored 89 against its base's 90 only because the base said 'API communication'."""
    job = {"title": "Full Stack .NET Developer", "description": "Requirements\n- C#\n- Excellent communication skills"}
    soft = next(p for p in score(job)["parts"] if p["part"] == "soft_skills")
    assert "communication" in soft["detail"] and "missing" in soft["detail"]


def test_other_keywords_are_not_soft_skills():
    job = {"title": "Full Stack .NET Developer", "description": "Requirements\n- C#\n- Build data pipelines and monitoring"}
    soft = next(p for p in score(job)["parts"] if p["part"] == "soft_skills")
    assert soft["points"] is None                      # no soft skill asked: the part is left out


def test_a_title_with_a_subject_of_its_own_fits_less_than_the_same_title_alone():
    plain = score({"title": "Full Stack .NET Developer", "description": "- C#"})
    other = score({"title": "Full Stack .NET Developer (Sitefinity CMS)", "description": "- C#"})
    title = lambda out: next(p for p in out["parts"] if p["part"] == "title")["share"]
    assert title(other) < title(plain) == 1.0


# ── Thin evidence ────────────────────────────────────────────────────────────────

def test_one_recognised_technology_is_not_read_as_certain():
    """micro1: 1 of 1 technology recognised read as a 96."""
    out = score({"title": "Full Stack .NET Developer", "description": "Requirements\n- C#"})
    hard = next(p for p in out["parts"] if p["part"] == "hard_skills")
    assert hard["share"] < 1.0


def test_thin_evidence_never_gives_credit_for_what_the_resume_lacks():
    accountant = dotnet_resume(header={"title": "Accountant"}, skills={"Tools": "Excel"},
                               experience=[{"title": "Accountant", "company": "Ledger", "start": "2018-01",
                                            "current": True, "bullets": ["Closed the books monthly in Excel"]}])
    out = score({"title": "Full Stack .NET Developer", "description": "Requirements\n- C#"}, resume=accountant)
    assert next(p for p in out["parts"] if p["part"] == "hard_skills")["share"] == 0
