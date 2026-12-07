"""Professional facts for the selected version. A job's dates alone never date a skill."""
import re
from functools import lru_cache

from backend.match.keyword_match import HARD_SKILL, skills_in, _dictionary


@lru_cache(maxsize=1)
def _aliases():
    aliases = {}
    for spelling, (standard, _, _) in _dictionary().items():
        aliases.setdefault(standard, []).append(spelling)
    return aliases


def skill_index(content):
    found = {}

    def record(passage, scope):
        if not isinstance(passage, str):
            return
        for name, hit in skills_in(passage).items():
            if hit["type"] != HARD_SKILL:
                continue
            written = re.escape(hit["as_written"])
            if re.search(r"\b(?:no|without|never used|did not use|not responsible for|learning|studying|"
                         r"trained in|training (?:in|on)|course (?:in|on)|interested in|evaluated alternatives to)"
                         r"\s+(?:(?:professional|previous|prior)\s+)?(?:experience (?:in|with|using) )?" + written + r"(?!\w)", passage, re.I):
                continue
            item = found.setdefault(name, {"name": name, "aliases": _aliases().get(name, []),
                                          "professional": False, "years": None, "professional_years": None})
            item["professional"] |= scope == "work"
            # A duration attached directly to this skill. Repeated claims can describe overlapping work.
            duration = re.search(r"\b(\d+(?:\.\d+)?)\s+years?\s+(?:of\s+)?(?:experience\s+(?:with|in)\s+)?" + written + r"(?!\w)", passage, re.I)
            if duration:
                years = float(duration[1])
                if 0 <= years <= 70:
                    item["years"] = max(item["years"] or 0, years)
                    if scope == "work":
                        item["professional_years"] = max(item["professional_years"] or 0, years)

    for skill in content.get("skills") or []:
        record(skill.get("name"), "listed")
    for section, scope in (("experiences", "work"), ("projects", "project")):
        for entry in content.get(section) or []:
            record(entry.get("job_title"), scope)
            record(entry.get("technologies"), scope)
            for bullet in entry.get("bullets") or []:
                record(bullet.get("text") if isinstance(bullet, dict) else bullet, scope)
    return list(found.values())
