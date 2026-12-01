"""No em dash in a tailored résumé (backend/resume_tailor/dashes.py; Zuhair 2026-11-26): an em dash or a spaced en dash
becomes a spaced hyphen in what the tailor writes (2026-11-28; a comma before); a range keeps its en dash; names copied from the résumé are left alone.
Every résumé line is made up."""
from backend.resume_tailor.dashes import draft_without_dashes, without_dashes


def test_an_em_dash_becomes_a_spaced_hyphen():
    assert without_dashes("Cut claim errors by 30% — by automating EDI checks") == \
        "Cut claim errors by 30% - by automating EDI checks"
    assert without_dashes("HIPAA—compliant pipelines") == "HIPAA - compliant pipelines"
    assert without_dashes("Python — Django — Flask") == "Python - Django - Flask"


def test_a_spaced_en_dash_is_the_same_pause_but_a_range_stays():
    assert without_dashes("Built HL7 feeds – for 12 clinics") == "Built HL7 feeds - for 12 clinics"
    assert without_dashes("Led releases 2019–2021 across pages 3–5") == "Led releases 2019–2021 across pages 3–5"


def test_no_doubled_or_dangling_punctuation():
    assert without_dashes("Shipped the EHR module —.") == "Shipped the EHR module."
    assert without_dashes("— Owned the release") == "Owned the release"
    assert without_dashes("Tuned queries, — halving load") == "Tuned queries - halving load"


def test_a_name_that_starts_with_a_dot_keeps_its_dash():
    """His title "Sr. Full Stack Software Engineer \u2013 .NET" printed as "Engineer.NET" (2026-11-28)."""
    assert without_dashes("Sr. Full Stack Software Engineer \u2013 .NET") == "Sr. Full Stack Software Engineer - .NET"


def test_text_without_a_dash_is_untouched():
    assert without_dashes("Plain bullet - with a hyphen.") == "Plain bullet - with a hyphen."


def test_every_text_the_tailor_writes_is_cleaned_and_the_rest_is_left_alone():
    draft = {
        "header": {"location": "Austin — TX", "work_authorization": ""},
        "headline": "Data Engineer — Healthcare Analytics",
        "profile_statement": "Data engineer with 8 years — most in healthcare.",
        "core_competencies": [{"label": "Healthcare — Data", "text": "HL7, FHIR — EHR integration"}],
        "experience": [{"role_number": 1, "bullets": ["Built FHIR APIs — for 40 clinics.", "Plain bullet."]}],
        "projects": [{"project_number": 1, "bullets": ["Claims tracker – Python and AWS."]}],
        "certifications": ["AWS Certified — Data Engineer"],
    }
    cleaned, changed = draft_without_dashes(draft)
    assert changed == 6
    assert cleaned["headline"] == "Data Engineer - Healthcare Analytics"
    assert cleaned["profile_statement"] == "Data engineer with 8 years - most in healthcare."
    assert cleaned["core_competencies"][0] == {"label": "Healthcare - Data", "text": "HL7, FHIR - EHR integration"}
    assert cleaned["experience"][0]["bullets"] == ["Built FHIR APIs - for 40 clinics.", "Plain bullet."]
    assert cleaned["projects"][0]["bullets"] == ["Claims tracker - Python and AWS."]
    # Copied from the résumé, so printed as it has them.
    assert cleaned["header"]["location"] == "Austin — TX"
    assert cleaned["certifications"] == ["AWS Certified — Data Engineer"]
