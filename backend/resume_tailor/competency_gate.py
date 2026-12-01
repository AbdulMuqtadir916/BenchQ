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
    """Consecutive named words, and the versions that belong to them: after them ("OAuth 2.0") or alone in a bracket
    after them ("OAuth (2.0)", "SQL Server (2019, 2022)"). Each word and version keeps its place in the item."""

    def __init__(self):
        self.words: list = []          # (word, start, end)
        self.versions: list = []       # (version, start, end)

    def closed(self) -> "_Run":
        """Its trailing versions apart from its name ("OAuth 2.0" is OAuth, version 2.0); a run of versions alone
        ("2019") stays a name."""
        while len(self.words) > 1 and _VERSION.match(self.words[-1][0]):
            self.versions.insert(0, self.words.pop())
        return self


def _word(match) -> tuple:
    """A piece as a word: quotes and a closing full stop off ("Kafka."), never ".NET"'s leading one."""
    piece, start = match.group(0), match.start()
    lead = len(piece) - len(piece.lstrip(_EDGE))
    word = piece[lead:].rstrip(_EDGE).rstrip(".")
    return word, start + lead, start + lead + len(word)


def _runs(item: str) -> list:
    """The runs of named words in `item`. Punctuation and lowercase words end a run. A bracket's part made only of
    versions belongs to the run before the bracket ("OAuth (2.0)"); any other part is its own runs, so "AWS (EC2, S3)"
    is AWS, EC2 and S3, never "AWS EC2 S3" (Abdul's review on #175, both times)."""
    runs, current = [], _Run()
    owner, part = None, []             # the run before an open bracket, and the bracket's current part

    def close():
        nonlocal current
        if current.words:
            runs.append(current.closed())
        current = _Run()

    def end_part():
        if part and owner is not None and all(_VERSION.match(word) for word, _, _ in part):
            owner.versions += part     # "(2.0)", "(2019, 2022)": the skill's versions
        else:
            for word, start, end in part:
                if word and _NAMED.search(word):
                    current.words.append((word, start, end))
                else:
                    close()
            close()
        part.clear()

    depth = 0
    for match in _PIECE.finditer(item):
        piece = match.group(0)
        if piece in "([{":
            had = bool(current.words)
            close()
            if depth == 0:
                owner = runs[-1] if had else None
            depth += 1
        elif piece in ")]}":
            if depth:
                end_part()
                depth -= 1
                owner = owner if depth else None
            close()
        elif piece in ",;:":
            if depth:
                end_part()
            else:
                close()
        elif depth:
            part.append(_word(match))
        else:
            word = _word(match)
            if word[0] and _NAMED.search(word[0]):
                current.words.append(word)
            else:
                close()
    if depth:
        end_part()
    close()
    return runs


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
    cuts = []
    for run in _runs(_ADJACENT.split(item, 1)[0]):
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
    if cuts:
        item = re.sub(r"\(\s*\)|\[\s*\]|\{\s*\}", "", item)              # a bracket left empty
        item = re.sub(r"([(\[{])\s*[,;]\s*", r"\1", item)                    # "(, 2019)"
        item = re.sub(r"\s*[,;]\s*([)\]}])", r"\1", item)                    # "(2019, )"
        item = re.sub(r"[,;]\s*(?=[,;])", "", item)                          # "2019, , 2022"
        item = re.sub(r"\s+([.,;:)\]}])", r"\1", re.sub(r"\s{2,}", " ", item))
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
