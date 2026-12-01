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
_OPENER = {")": "(", "]": "[", "}": "{"}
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


# What joins a skill's versions, on both sides alike: the tailored item ("Java (8 or 11)") and the résumé it is checked
# against ("Java 8 or 11"). One definition, so the two can't read a list differently (Abdul's fourth review on #175).
_JOIN_WORDS = ("and", "or")
_JOIN_MARKS = (",", "&", "/")
_JOIN = r"(?:[,&/]|\band\b|\bor\b)"
_A_VERSION = r"v?\d[\w.]*"
# A piece of an item: a word (a bracket glued inside one stays in it: "401(k)"), or a mark that ends a run of names.
_PIECE = re.compile(r"[^\s,;:()\[\]{}]+(?:\([^\s(),\[\]{}]*[A-Za-z][^\s(),\[\]{}]*\)[^\s,;:()\[\]{}]*)*"
                    r"|[,;:()\[\]{}]")
# The versions printed right after a skill in the résumé: "SQL Server 2022/2019", ".NET 8/7/6", "Java 8, 11 or 17".
_LISTED = re.compile(rf"[\s(]*({_A_VERSION}(?:\s*{_JOIN}\s*{_A_VERSION})*)", re.IGNORECASE)
_ONE = re.compile(_A_VERSION)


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

    @property
    def end(self) -> int:
        return max(end for _, _, end in self.words + self.versions)


def _word(match) -> tuple:
    """A piece as a word: quotes and a closing full stop off ("Kafka."), never ".NET"'s leading one."""
    piece, start = match.group(0), match.start()
    lead = len(piece) - len(piece.lstrip(_EDGE))
    word = piece[lead:]
    # Edge marks off the end, but a bracket the word itself opened stays: "401(k)".
    while word and word[-1] in _EDGE:
        closer = word[-1]
        if closer in _OPENER and word.count(_OPENER[closer]) >= word.count(closer):
            break
        word = word[:-1]
    word = word.rstrip(".")
    return word, start + lead, start + lead + len(word)


def _is_join(word: str) -> bool:
    return word.lower() in _JOIN_WORDS or word in _JOIN_MARKS


def _starts_a_name(pieces: list, at: int) -> bool:
    """The piece after `at` is a named word, not a join or a version: "360 Feedback", "24/7 Support"."""
    if at + 1 >= len(pieces):
        return False
    word = _word(pieces[at + 1])[0]
    return bool(word) and not _is_join(word) and not _VERSION.match(word) and bool(_NAMED.search(word))


def _describes(pieces: list, at: int) -> bool:
    """The piece after `at` is a describing word: "3" in "Kafka on 3 clusters" counts, it isn't a version."""
    if at + 1 >= len(pieces):
        return False
    word = _word(pieces[at + 1])[0]
    return bool(word) and not _is_join(word) and not _NAMED.search(word)


def _runs(item: str) -> tuple:
    """(the runs of named words in `item`, where the item stops being supported). Punctuation and lowercase words end
    a run, so "AWS (EC2, S3)" is AWS, EC2 and S3, never "AWS EC2 S3". A number followed by a named word starts that
    name ("360 Feedback", "24/7 Support"), and one followed by a describing word is a count in that description ("on
    3 clusters"), unchecked as its words are. Any other number is a version, and never stands alone: after a run, with
    nothing but joins between ("8, 11 or 17", "(8 & 11)", "/", brackets), it is that run's, however it is written. A
    version that follows a describing word ("Java with 11") or no skill at all ("11") belongs to nothing, and what
    the item says from there on isn't checked, so it goes: the item is supported up to the end of the run before it,
    or not at all (Abdul's reviews on #175)."""
    pieces = list(_PIECE.finditer(item))
    runs, current = [], _Run()
    owner, stop = None, None            # the last run, while only joins have come since; where the support ends

    def close():
        nonlocal current, owner
        if current.words:
            runs.append(current.closed())
            owner = runs[-1]
        current = _Run()

    for at, match in enumerate(pieces):
        piece = match.group(0)
        if piece in ("(", ")", "[", "]", "{", "}", ","):
            close()                     # a bracket or a comma: a version after it is still the run's
            continue
        if piece in (";", ":"):
            close()
            owner = None
            continue
        word = _word(match)
        if _is_join(word[0]):
            close()
        elif _VERSION.match(word[0]) and not current.words and not _starts_a_name(pieces, at):
            if owner is not None:
                owner.versions.append(word)
            elif _describes(pieces, at):
                continue                # a count in a description ("on 3 clusters"): not checked, as its words aren't
            else:
                stop = runs[-1].end if runs else 0
                break
        elif word[0] and _NAMED.search(word[0]):
            current.words.append(word)
        else:                           # a describing word ("on", "with"): what follows isn't the run's
            close()
            owner = None
    close()
    return runs, stop


def _version(text: str) -> str:
    """A version as compared: "v2.0." and "2" are the same."""
    return re.sub(r"(?:\.0)+$", "", text.lower().lstrip("v").rstrip("."))


def _versions_after(resume: str, name: str) -> set:
    """Every version the résumé prints right after `name` ("CSS3", "SQL Server 2022/2019", "Java 8 or 11"), and never
    one printed after something else: "OAuth, SAML 2.0" gives OAuth no version. `resume` and `name` are `_plain`
    text."""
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


def _version_cuts(run: _Run, name: str, resume: str) -> list:
    """[(start, end, replacement)] taking out each version of `run` the résumé doesn't state for it, with the join
    beside it: the one before it when a version before it stays ("Java (8 and 11)" is "Java (8)"), else the one after
    it ("Java 8, 11" is "Java 11", never "Java, 11")."""
    stated = _versions_after(resume, name)
    cuts, kept_end, leading = [], None, None
    for version, start, end in run.versions:
        parts = version.split("/")
        kept = [p for p in parts if _version(p) in stated or _states(resume, f"{name} {_plain(p)}")]
        if not kept:
            if kept_end is not None:
                cuts.append((kept_end, end, ""))            # ", 11" after a kept 8
            elif leading is None:
                leading = start
            continue
        if leading is not None:
            cuts.append((leading, start, ""))                # "8, " before a kept 11
            leading = None
        if len(kept) < len(parts):
            cuts.append((start, end, "/".join(kept)))        # ".NET 9/8" is ".NET 8"
        kept_end = end
    if leading is not None:
        cuts.append((leading, run.versions[-1][2], ""))      # none kept: "Java (8 and 11)" is "Java ()", then "Java"
    return cuts


def _merged(cuts: list) -> list:
    """`cuts` with overlapping removals as one ("8, 11, 17" keeping 8 cuts ", 11" and ", 11, 17")."""
    out: list = []
    for start, end, kept in sorted(cuts):
        if out and not kept and not out[-1][2] and start <= out[-1][1]:
            out[-1] = (out[-1][0], max(end, out[-1][1]), "")
        else:
            out.append((start, end, kept))
    return out


def checked_item(item: str, resume: str) -> str:
    """`item` as the résumé supports it: as is, with each version it doesn't state for that skill cut out (wherever
    the item prints it), cut back to its last supported skill when a number follows no skill, or "" when it names
    what the résumé doesn't. `resume` is `_plain` text."""
    runs, stop = _runs(_ADJACENT.split(item, 1)[0])
    cuts = []
    for run in runs:
        name = _plain(" ".join(word for word, _, _ in run.words))
        if not _states(resume, name):
            return ""
        cuts += _version_cuts(run, name, resume)
    edited = item if stop is None else item[:stop]
    for start, end, kept in sorted(_merged(c for c in cuts if c[1] <= len(edited)), reverse=True):
        edited = edited[:start] + kept + edited[end:]
    return _tidied(edited) if edited != item else item.strip()


def _balanced(item: str) -> str:
    """`item` without a bracket a cut left unmatched."""
    pairs, stack, drop = {")": "(", "]": "[", "}": "{"}, [], set()
    for at, char in enumerate(item):
        if char in "([{":
            stack.append(at)
        elif char in pairs:
            if stack and item[stack[-1]] == pairs[char]:
                stack.pop()
            else:
                drop.add(at)
    drop.update(stack)
    return "".join(char for at, char in enumerate(item) if at not in drop)


def _tidied(item: str) -> str:
    """`item` after cuts, without what they left: an unmatched or empty bracket ("Java ()" is "Java"), a join with
    nothing after it ("Java 8 and" is "Java 8"), and stray spaces."""
    item = _balanced(item)
    for _ in range(3):
        item = re.sub(rf"([(\[{{])(?:\s*{_JOIN})+\s*", r"\1", item)               # "( and 2019"
        item = re.sub(rf"(?:\s*{_JOIN})+\s*([)\]}}])", r"\1", item)              # "8 and )"
        item = re.sub(rf"(?:\s*(?:{_JOIN}|;))+\s*$", "", item)                    # "Java 8 and"
        item = re.sub(r"\(\s*\)|\[\s*\]|\{\s*\}", "", item)                        # a bracket left empty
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


_ONLY_VERSIONS = re.compile(rf"(?i)^(?:{_JOIN}\s*)?{_A_VERSION}(?:\s*{_JOIN}\s*{_A_VERSION})*$")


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
