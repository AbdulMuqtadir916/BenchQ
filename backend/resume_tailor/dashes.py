"""No em dash in a tailored résumé (Zuhair 2026-11-26): the writing style's rule 1, kept in code, since the model
breaks it now and then. An em dash, and an en dash with a space on each side (the same pause, typed differently),
become a comma; an en dash between two words or numbers ("2019\u20132021") is a range and stays. Only the text the tailor
writes: the headline, the profile statement, the competencies and the bullets (a short role's own résumé bullets the
count step put back included). Names copied from the résumé (employers, titles, certifications) print as it has them.
"""
import re

from backend.resume_tailor import resume_bits as rs

_PAUSE = re.compile(r"\s*\u2014\s*|\s+\u2013\s+")
_DOUBLED = re.compile(r",\s*([,.;:!?])")


def without_dashes(text: str) -> str:
    """`text` with each em dash (and spaced en dash) as a comma."""
    if "\u2014" not in text and "\u2013" not in text:
        return text
    text = _PAUSE.sub(", ", text)
    return _DOUBLED.sub(r"\1", text).strip(" ,")


def draft_without_dashes(draft: dict) -> tuple:
    """(the draft with no em dash in what the tailor wrote, how many texts changed)."""
    changed = 0

    def clean(value):
        nonlocal changed
        if not isinstance(value, str):
            return value
        cleaned = without_dashes(value)
        changed += cleaned != value
        return cleaned

    for key in ("headline", "profile_statement"):
        if key in draft:
            draft[key] = clean(draft[key])
    for competency in draft.get("core_competencies") or []:
        if isinstance(competency, dict):
            for key in ("label", "text"):
                if key in competency:
                    competency[key] = clean(competency[key])
    for section in ("experience", "projects"):
        for entry in draft.get(section) or []:
            if isinstance(entry, dict) and isinstance(entry.get("bullets"), list):
                entry["bullets"] = [clean(rs._text(b)) if isinstance(b, (str, dict)) else b for b in entry["bullets"]]
    return draft, changed
