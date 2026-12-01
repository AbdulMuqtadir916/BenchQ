"""The core competencies checked against the résumé (Zuhair 2026-11-29): a skill the résumé never names is taken out,
as `fact_gate` does for a role's bullets.

The prompts ask for this (truth is priority 1), yet "Azure SQL", "OAuth 2.0" and "LLM APIs" reached tailored copies
through the steps' edits. So each comma-separated item of a competency line is checked here: every run of named words
in it (a word with a capital, a digit or one of # + . /, such as "Azure SQL" or "OAuth 2.0") must appear in the résumé
as written, in any case. A version the résumé doesn't state is cut back to the name it does ("OAuth 2.0" is "OAuth");
an item with any other unstated name goes. Lowercase words ("payment processing") aren't checked: they describe
rather than name. The same item twice across the lines is kept once (the CV rules' "each skill appears once").
A line left empty goes. Nothing here writes a word the résumé doesn't.
"""
import re

from backend.resume_tailor import resume_bits as rs

_TOKEN = re.compile(r"\S+")
_NAMED = re.compile(r"[A-Z0-9#+./]")
_VERSION = re.compile(r"^v?\d[\d./x]*$", re.IGNORECASE)
_EDGE = "()[]{},;:\"'"
# The CV rules' honest adjacency ("CloudFormation, conceptually aligned with Terraform") names a tool the candidate
# hasn't used on purpose: only what comes before it is checked.
_ADJACENT = re.compile(r"\b(?:conceptually\s+)?aligned\s+with\b", re.IGNORECASE)


def _plain(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").lower()).strip()


# What may follow a name in the résumé and still be that name: a plural or a version ("CSS" in "CSS3", "App Service"
# in "App Services").
_SUFFIX = re.compile(r"(?:e?s|\d[\d.]*)?")


def _states(resume: str, phrase: str) -> bool:
    """`phrase` appears in `resume` as written, not inside a longer word; a plural or a version on either side is the
    same name ("Web APIs" for "Web API", "HTML" for "HTML5")."""
    for wanted in {phrase, phrase[:-1] if phrase.endswith("s") and len(phrase) > 3 else phrase}:
        start = 0
        while (at := resume.find(wanted, start)) >= 0:
            end = at + len(wanted)
            end += len(_SUFFIX.match(resume, end).group(0))
            before = resume[at - 1] if at else " "
            after = resume[end] if end < len(resume) else " "
            if not before.isalnum() and not after.isalnum():
                return True
            start = at + 1
    return False


def _runs(item: str) -> list:
    """The runs of consecutive named words in `item`, each as a list of words. Punctuation ends a run: "AWS (EC2, S3)"
    is AWS, EC2 and S3, each as the résumé may print it, never "AWS EC2 S3" (Abdul's review on #175)."""
    runs, current = [], []

    def close():
        nonlocal current
        if current:
            runs.append(current)
        current = []

    for token in _TOKEN.findall(item):
        if token[:1] in "([{":
            close()
        word = token.strip(_EDGE).rstrip(".")      # a line's closing full stop, never ".NET"'s leading one
        if word and _NAMED.search(word):
            current.append(word)
        else:
            close()
        if token.rstrip(".")[-1:] in ",;:)]}":
            close()
    close()
    return runs


def checked_item(item: str, resume: str) -> str:
    """`item` as the résumé supports it: as is, with an unstated version cut off, or "" when it names what the résumé
    doesn't. `resume` is `_plain` text."""
    for run in _runs(_ADJACENT.split(item, 1)[0]):
        if _states(resume, _plain(" ".join(run))):
            continue
        words = list(run)
        while len(words) > 1 and _VERSION.match(words[-1]):
            words.pop()
            if _states(resume, _plain(" ".join(words))):
                item = item.replace(" ".join(run), " ".join(words))
                break
        else:
            return ""
    return item.strip()


def _items(text: str) -> list:
    """A competency line's comma-separated items, keeping a bracket's own commas inside it."""
    items, depth, current = [], 0, []
    for char in text or "":
        depth += char in "([{"
        depth -= char in ")]}" and depth > 0
        if char == "," and depth == 0:
            items.append("".join(current).strip())
            current = []
        else:
            current.append(char)
    items.append("".join(current).strip())
    return [item for item in items if item]


def checked_competencies(draft: dict, resume: str) -> tuple:
    """(the draft with each competency line holding only what the résumé names, each item once, and the changes as
    [{"item", "now"}]: "now" is the cut-back item or "" when it went). `resume` is the résumé as the model read it."""
    plain = _plain(resume)
    seen, changes, lines = set(), [], []
    for competency in draft.get("core_competencies") or []:
        if not isinstance(competency, dict):
            continue
        kept = []
        for item in _items(rs._text(competency.get("text"))):
            now = checked_item(item, plain)
            if now != item:
                changes.append({"item": item, "now": now})
            if now and _plain(now) not in seen:
                seen.add(_plain(now))
                kept.append(now)
        if kept:
            lines.append({**competency, "text": ", ".join(kept)})
    draft["core_competencies"] = lines
    return draft, changes
