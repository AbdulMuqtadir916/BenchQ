"""The core competencies checked against the résumé (Zuhair 2026-11-29): a skill the résumé never names is taken out,
as `fact_gate` does for a role's bullets.

The prompts ask for this (truth is priority 1), yet "Azure SQL", "OAuth 2.0" and "LLM APIs" reached tailored copies
through the steps' edits. So each comma-separated item of a competency line is checked here: every run of named words
in it (a word with a capital, a digit or one of # + . /, such as "Azure SQL" or "OAuth 2.0") must appear in the résumé
as written, in any case. A version belongs to its skill, after it or in a bracket after it ("OAuth 2.0",
"OAuth (2.0)"), and counts only where the résumé prints it after that skill ("SQL Server 2022/2019"), never when it
stands beside another one ("SAML 2.0" gives OAuth no 2.0). A version the résumé doesn't state is cut out ("OAuth 2.0"
is "OAuth", "SQL Server (2019, 2025)" is "SQL Server (2019)");
an item with any other unstated name goes. Lowercase words ("payment processing") aren't checked: they describe
rather than name. The same item twice across the lines is kept once (the CV rules' "each skill appears once").
A line left empty goes. Nothing here writes a word the résumé doesn't.
"""
import re

from backend.resume_tailor import resume_bits as rs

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


# A piece of an item: a word, or one of the marks that end a run of names.
_PIECE = re.compile(r"[^\s,;:()\[\]{}]+|[,;:()\[\]{}]")
# The versions printed right after a skill in the résumé: "SQL Server 2022/2019", ".NET 8/7/6", "Java 8, 11 and 17".
_LISTED = re.compile(r"[\s(]*(v?\d[\w.]*(?:\s*(?:[/,&]|\band\b)\s*v?\d[\w.]*)*)")
_ONE = re.compile(r"v?\d[\w.]*")


class _Run:
    """Consecutive named words, and the versions that belong to them, however they are joined: "OAuth 2.0",
    "OAuth (2.0)", "SQL Server (2019 and 2022)", "Java 8, 11 & 17". Each word and version keeps its place in the
    item."""

    def __init__(self):
        self.words: list = []          # (word, start, end)
        self.versions: list = []       # (version, start, end)

    def closed(self) -> "_Run":
        """Its trailing versions apart from its name ("OAuth 2.0" is OAuth, version 2.0)."""
        while len(self.words) > 1 and _VERSION.match(self.words[-1][0]):
            self.versions.insert(0, self.words.pop())
        return self


def _word(match) -> tuple:
    """A piece as a word: quotes and a closing full stop off ("Kafka."), never ".NET"'s leading one."""
    piece, start = match.group(0), match.start()
    lead = len(piece) - len(piece.lstrip(_EDGE))
    word = piece[lead:].rstrip(_EDGE).rstrip(".")
    return word, start + lead, start + lead + len(word)


# Words and marks that join a skill's versions ("Java 8, 11 and 17", "SQL Server 2019 & 2022", ".NET 8 / 6").
_JOINS = {"and", "or", "&", "/"}


def _runs(item: str) -> tuple:
    """(the runs of named words in `item`, the versions that belong to no skill). Punctuation and lowercase words end
    a run, so "AWS (EC2, S3)" is AWS, EC2 and S3, never "AWS EC2 S3". A version never stands alone: one after a run,
    with nothing but joins between ("8, 11 and 17", "(8 & 11)", "/", brackets), is that run's ("Java (8 and 11)" is
    Java 8 and Java 11), however it is written; one with no skill before it proves nothing (Abdul's review on #175,
    three times)."""
    runs, orphans, current = [], [], _Run()
    owner = None                       # the last run, while only joins have come since

    def close():
        nonlocal current, owner
        if current.words:
            runs.append(current.closed())
            owner = runs[-1]
        current = _Run()

    for match in _PIECE.finditer(item):
        piece = match.group(0)
        if piece in ("(", ")", "[", "]", "{", "}", ","):
            close()                    # a bracket or a comma: a version after it is still the run's
            continue
        if piece in (";", ":"):
            close()
            owner = None
            continue
        word = _word(match)
        if word[0].lower() in _JOINS:
            close()
        elif _VERSION.match(word[0]) and not current.words:
            (owner.versions if owner is not None else orphans).append(word)
        elif word[0] and _NAMED.search(word[0]):
            current.words.append(word)
        else:                          # a describing word ("on", "with"): what follows isn't the run's
            close()
            owner = None
    close()
    return runs, orphans


def _version(text: str) -> str:
    """A version as compared: "v2.0." and "2" are the same."""
    return re.sub(r"(?:\.0)+$", "", text.lower().lstrip("v").rstrip("."))


def _versions_after(resume: str, name: str) -> set:
    """Every version the résumé prints right after `name` ("CSS3", "SQL Server 2022/2019"), and never one printed
    after something else: "OAuth, SAML 2.0" gives OAuth no version. `resume` and `name` are `_plain` text."""
    found = set()
    for wanted in {name, name[:-1] if name.endswith("s") and len(name) > 3 else name}:
        start = 0
        while (at := resume.find(wanted, start)) >= 0:
            start = at + 1
            end = at + len(wanted)
            if (resume[at - 1] if at else " ").isalnum():
                continue
            glued = _SUFFIX.match(resume, end).group(0)
            if (resume[end + len(glued)] if end + len(glued) < len(resume) else " ").isalnum():
                continue
            if glued[:1].isdigit():
                found.add(_version(glued))
            listed = _LISTED.match(resume, end + len(glued))
            if listed and listed.group(1):
                found.update(_version(v) for v in _ONE.findall(listed.group(1)))
    return found


def checked_item(item: str, resume: str) -> str:
    """`item` as the résumé supports it: as is, with each version it doesn't state for that skill cut out (wherever
    the item prints it), or "" when it names what the résumé doesn't. `resume` is `_plain` text."""
    runs, orphans = _runs(_ADJACENT.split(item, 1)[0])
    cuts = [(start, end, "") for _, start, end in orphans]          # a version of no skill names nothing
    for run in runs:
        name = _plain(" ".join(word for word, _, _ in run.words))
        if not _states(resume, name):
            return ""
        stated = _versions_after(resume, name)
        for version, start, end in run.versions:
            parts = version.split("/")
            kept = [p for p in parts if _version(p) in stated or _states(resume, f"{name} {_plain(p)}")]
            if len(kept) < len(parts):
                cuts.append((start, end, "/".join(kept)))
    for start, end, kept in sorted(cuts, reverse=True):
        item = item[:start] + kept + item[end:]
    return _tidied(item) if cuts else item.strip()


_JOIN = r"(?:,|;|&|/|\band\b|\bor\b)"


def _tidied(item: str) -> str:
    """`item` after cuts, without the joins and brackets they left: "Java (8 and )" is "Java (8)", "SQL Server (,
    2019)" is "SQL Server (2019)", "8, and 17" is "8 and 17", and "Java ()" is "Java"."""
    for _ in range(3):
        item = re.sub(rf"([(\[{{])(?:\s*{_JOIN})+\s*", r"\1", item)              # "( and 2019"
        item = re.sub(rf"(?:\s*{_JOIN})+\s*([)\]}}])", r"\1", item)             # "8 and )"
        item = re.sub(rf"(?:\s*{_JOIN})+\s*$", "", item)                       # "Java 8 and"
        item = re.sub(rf"^\s*(?:{_JOIN}\s*)+", "", item)                       # "and 8"
        item = re.sub(rf"\s*{_JOIN}\s*(?={_JOIN})", " ", item)                  # "8, and 17"
        item = re.sub(r"\(\s*\)|\[\s*\]|\{\s*\}", "", item)                   # a bracket left empty
    return re.sub(r"\s+([.,;:)\]}])", r"\1", re.sub(r"\s{2,}", " ", item)).strip()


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


_ONLY_VERSIONS = re.compile(r"(?i)^(?:(?:and|or|&|/)\s+)?v?\d[\d./x]*(?:\s*(?:,|&|/|\band\b|\bor\b)\s*v?\d[\d./x]*)*$")


def _with_their_versions(items: list) -> list:
    """`items` with an item of versions alone put back on the item before it: "Java 8, 11, 17" was split at its
    commas into "Java 8", "11" and "17", and "11" checked alone matched any 11 in the résumé."""
    joined: list = []
    for item in items:
        if joined and _ONLY_VERSIONS.match(item):
            joined[-1] = f"{joined[-1]}, {item}"
        else:
            joined.append(item)
    return joined


def checked_competencies(draft: dict, resume: str) -> tuple:
    """(the draft with each competency line holding only what the résumé names, each item once, and the changes as
    [{"item", "now"}]: "now" is the cut-back item or "" when it went). `resume` is the résumé as the model read it."""
    plain = _plain(resume)
    seen, changes, lines = set(), [], []
    for competency in draft.get("core_competencies") or []:
        if not isinstance(competency, dict):
            continue
        kept = []
        for item in _with_their_versions(_items(rs._text(competency.get("text")))):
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
