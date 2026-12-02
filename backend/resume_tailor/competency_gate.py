"""The core competencies checked against the résumé (Zuhair 2026-11-29; redesigned 2026-12-02 after four review
rounds on #175): a skill the résumé never names is taken out, as `fact_gate` does for a role's bullets.

The prompts ask for this (truth is priority 1), yet "Azure SQL", "OAuth 2.0" and "LLM APIs" reached tailored copies
through the steps' edits. Each comma-separated item of a competency line is checked here, in three steps.

1. **Every piece gets one label** before any rule runs:

   | Label     | What it is                                                                 | Examples               |
   |-----------|----------------------------------------------------------------------------|------------------------|
   | open/close| a bracket                                                                  | ( ) [ ] { }            |
   | comma     | a comma (not one inside a number: "1,000" is one piece)                    | ,                      |
   | colon     | a colon: after a skill, its versions follow ("Java: 8, 11")                | :                      |
   | stop      | a mark that ends what came before                                          | ;                      |
   | join      | a word or mark that joins a list                                           | and, or, & or / alone  |
   | count     | a number followed by a describing word                                     | 3 clusters, 2 years    |
   | name      | a word with a capital, a digit or # + . /; a number followed by a name      | Java, S3, 5G, 360 Feedback, 401(k) |
   | version   | any other number of a version's shape                                      | 8, 2.0, v3.11, 8/7/6   |
   | word      | a lowercase word                                                           | on, with, processing   |

   A bracket glued inside a word with one to three lowercase letters stays in it ("401(k)", "API(s)", read as a plural);
   any other glued bracket is a bracket ("AWS(EC2)" is AWS and EC2). A name match is whole: # + & continue a name,
   so "C" isn't in "C#" nor "R" in "R&D", and a name ending in a digit isn't in a longer one ("S3" isn't S30).

2. **Structure, from the labels alone.** Consecutive names and versions are a phrase; its trailing versions are
   versions, the rest is a skill's name ("Java 8" is Java, version 8; "360 Feedback" is a name). A version belongs to
   the skill before it while only joins and commas come between ("Java 8, 11 and 17"), or inside that skill's own
   bracket right after it ("Java (8 & 11)"), or after its colon ("Java: 8, 11"). A version anywhere else belongs to no
   skill.

3. **Rules.** A version counts only where the résumé prints it right after that same skill ("SQL Server 2022/2019",
   ".NET 8/7/6", "Java 8 or 11", "Java versions 8 and 11", "Java: 8", "CSS3"); "SAML 2.0" gives OAuth no 2.0. It counts
   whole, or as the stated one's first whole parts, part by part, with "x" for any part and leading zeros ignored
   ("Python 3" and "3.x" for 3.11, "08" for 8), never as its start: "Angular 1" isn't "Angular 17", nor "3.1" 3.10.
   Nothing here writes a claim the résumé doesn't make, so where a clean cut isn't possible the item goes: dropping is
   safe, rewriting its meaning is not.
   - A name the résumé never states: the item goes.
   - An unstated version in a skill's own list: cut, with one join beside it ("Java (8 and 11)" is "Java (8)", "Java 8,
     11" is "Java 11"). A skill's own bracket that loses every version goes with them ("OAuth (2.0)" is "OAuth").
   - An unstated version in a bracket that holds more than versions ("Java (11, Spring 6)"), in a list that runs on
     into words ("Java 8 or later"), or in an item whose brackets don't match ("Java 8 and 11)"): the item goes.
   - A version that belongs to no skill ("Java with 11", "AWS (EC2 with 2, S3)", "11"): the item goes.
   - A count is a claim: an item with one stays only when the résumé says the item word for word ("Kafka on 3
     clusters"); otherwise it goes ("Java 8 (2 years)").
   - Lowercase words aren't checked: they describe rather than name ("payment processing"). So a skill written all in
     lowercase ("azure sql"), or in a script with no capitals, passes unchecked: a known limit of this rule.
   A cut never leaves a join at either end ("Java 8 and" is "Java"). After a cut, the result is read again: it must name
   the same skills in the same order and need no further cut, or the item goes. So a cut can never merge two skills or
   leave an unsupported version, whatever the item looks like.

The same item twice across the lines is kept once (the CV rules' "each skill appears once"); a line left empty goes.
"conceptually aligned with <tool>" (the CV rules' honest adjacency) names a tool on purpose: only what comes before it
is checked; an item that is only that, or only versions ("Java 8, 11" split at its comma), stays with the item before it.
Every case the reviews raised, a fixed grid and an edge-case sweep are in `backend/tests/competency_gate_cases.py`; a
generated and a random test hold the two rules on items nobody wrote down.
"""
import re
from dataclasses import dataclass, field

from backend.resume_tailor import resume_bits as rs

# The CV rules' honest adjacency ("CloudFormation, conceptually aligned with Terraform") names a tool the candidate
# hasn't used on purpose: only what comes before it is checked.
_ADJACENT = re.compile(r"\b(?:conceptually\s+)?aligned\s+with\b", re.IGNORECASE)


def _plain(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").lower()).strip()


# What may follow a name in the résumé and still be that name: a plural or a version ("CSS" in "CSS3", "App Service"
# in "App Services").
_SUFFIX = re.compile(r"(?:e?s|\d[\d.]*)?")


def _in_name(char: str) -> bool:
    """`char` continues a name: a letter or digit, or # + & ("C" is not in "C#" or "C++", "R" is not in "R&D")."""
    return char.isalnum() or char in "#+&"


def _states(resume: str, phrase: str) -> bool:
    """`phrase` appears in `resume` as written, not inside a longer word; a plural or a version on either side is the
    same name ("Web APIs" for "Web API", "HTML" for "HTML5"). A version glued on counts only after a letter: "S3" is
    not in "S30", nor "EC2" in "EC20"."""
    for wanted in {phrase, phrase[:-1] if phrase.endswith("s") and len(phrase) > 3 else phrase}:
        start = 0
        while (at := resume.find(wanted, start)) >= 0:
            end = at + len(wanted)
            suffix = _SUFFIX.match(resume, end).group(0)
            end += 0 if wanted[-1:].isdigit() and suffix[:1].isdigit() else len(suffix)
            before = resume[at - 1] if at else " "
            after = resume[end] if end < len(resume) else " "
            if not _in_name(before) and not _in_name(after):
                return True
            start = at + 1
    return False


# ---- What a list of versions is, on both sides alike: the item ("Java (8 or 11)") and the résumé ("Java 8 or 11").
_JOIN_WORDS = ("and", "or")
_JOIN_MARKS = ("&", "/")
_JOIN = r"(?:[,&/]|\band\b|\bor\b)"
_A_VERSION = r"v?\d+(?:\.\d+)*(?:\.x)?"                     # 8, 2.0, v3.11, 3.x; never 5G or 3D
_VERSION = re.compile(rf"(?i)^{_A_VERSION}(?:/{_A_VERSION})*$")    # one, or a slash list: 8/7/6, 2019/2022
_LISTED = re.compile(rf"(?i)[\s(:]*(?:versions?\s+)?({_A_VERSION}(?:\s*{_JOIN}\s*{_A_VERSION})*)")
_ONE = re.compile(rf"(?i){_A_VERSION}")
_NUMBER = re.compile(r"(?i)^v?\d[\d.,/]*(?:\.x)?[+%]?$")     # a number of any use: 8, 2.0, 24/7, 99.9%, 5+
_NAMED = re.compile(r"[A-Z0-9#+./]")

# ---- Pieces and their labels.
OPEN, CLOSE, COMMA, COLON, STOP, JOIN, COUNT, NAME, VERSION, WORD = (
    "open", "close", "comma", "colon", "stop", "join", "count", "name", "version", "word")
# A comma between a digit and exactly three more is a thousands separator, part of the number: "1,000".
_THOUSANDS = r"(?<=\d),(?=\d{3}(?!\d))"
_WORD_CHAR = rf"(?:[^\s,;:()\[\]{{}}]|{_THOUSANDS})"
_PIECE = re.compile(rf"{_WORD_CHAR}+(?:\([a-z]{{1,3}}\){_WORD_CHAR}*)*|[,;:()\[\]{{}}]")
_QUOTES = "\"'“”‘’"


@dataclass
class _Piece:
    text: str
    start: int
    end: int
    label: str = ""


def _pieces(item: str) -> list:
    """`item` as labelled pieces (the table in the module's docstring)."""
    pieces = []
    for match in _PIECE.finditer(item):
        text, start = match.group(0), match.start()
        if text in "([{" and len(text) == 1:
            pieces.append(_Piece(text, start, start + 1, OPEN))
            continue
        if text in ")]}" and len(text) == 1:
            pieces.append(_Piece(text, start, start + 1, CLOSE))
            continue
        if text == ",":
            pieces.append(_Piece(text, start, start + 1, COMMA))
            continue
        if text == ":":
            pieces.append(_Piece(text, start, start + 1, COLON))
            continue
        if text == ";":
            pieces.append(_Piece(text, start, start + 1, STOP))
            continue
        lead = len(text) - len(text.lstrip(_QUOTES))
        word = text[lead:].rstrip(_QUOTES).rstrip(".") or text[lead:].rstrip(_QUOTES)   # "Kafka." is Kafka; ".NET" stays
        if not word:
            continue
        start += lead
        piece = _Piece(word, start, start + len(word))
        if word in _JOIN_MARKS or word in _JOIN_WORDS:
            piece.label = JOIN
        elif _NUMBER.match(word):
            piece.label = "number"                  # settled below, from the piece after it
        elif _NAMED.search(word):
            piece.label = NAME
        else:
            piece.label = WORD
        pieces.append(piece)
    for at, piece in enumerate(pieces):
        if piece.label != "number":
            continue
        after = pieces[at + 1].label if at + 1 < len(pieces) else None
        if after == WORD:
            piece.label = COUNT                     # "3 clusters", "2 years", "99.9% uptime"
        elif after == NAME:
            piece.label = NAME                      # "360 Feedback", "24/7 Support"
        elif _VERSION.match(piece.text):
            piece.label = VERSION
        else:
            piece.label = COUNT                     # a number no version is shaped like: "99.9%", "5+"
    return pieces


# ---- Structure.
@dataclass
class _Skill:
    name: list                                       # its name's pieces
    inline: list = field(default_factory=list)       # versions after it: "Java 8, 11 and 17"
    opened: object = None                            # its own bracket, right after it
    closed: object = None
    bracketed: list = field(default_factory=list)    # versions in that bracket: "Java (8 & 11)"
    mixed: bool = False                              # that bracket holds more than versions: "Java (8, Spring 5)"
    described: bool = False                          # its list runs on into words: "Java 8 or later"

    @property
    def text(self) -> str:
        return " ".join(piece.text for piece in self.name)


@dataclass
class _Frame:
    skill: object                                    # whose bracket this is, or None


def _read(item: str) -> tuple:
    """(the item's skills, whether it holds a count, whether a version in it belongs to no skill)."""
    pieces = _pieces(item)
    skills, stack, has_count = [], [], False
    owner, mode = None, None                         # the skill a version would belong to, and how: inline, bracket
    at = 0
    while at < len(pieces):
        piece = pieces[at]
        if piece.label in (NAME, VERSION):
            end = at
            while end < len(pieces) and pieces[end].label in (NAME, VERSION):
                end += 1
            phrase = pieces[at:end]
            last_name = max((i for i, p in enumerate(phrase) if p.label == NAME), default=-1)
            if last_name >= 0:
                skill = _Skill(name=phrase[:last_name + 1], inline=phrase[last_name + 1:])
                for frame in stack:
                    if frame.skill is not None:
                        frame.skill.mixed = True     # a skill inside another's bracket: "AWS (EC2, S3)"
                skills.append(skill)
                owner, mode = skill, "inline"
            elif owner is not None and mode == "inline":
                owner.inline += phrase
            elif owner is not None and mode == "bracket":
                owner.bracketed += phrase
            else:
                return skills, has_count, True       # a version of no skill: "Java with 11", "11"
            at = end
            continue
        if piece.label == OPEN:
            if owner is not None and mode == "inline":
                stack.append(_Frame(owner))
                owner.opened, mode = piece, "bracket"
            else:
                for frame in stack:
                    if frame.skill is not None:
                        frame.skill.mixed = True
                stack.append(_Frame(None))
                owner, mode = None, None
        elif piece.label == CLOSE:
            frame = stack.pop() if stack else None
            if frame is not None and frame.skill is not None:
                frame.skill.closed = piece
            owner, mode = None, None
        elif piece.label in (JOIN, COMMA):
            pass                                     # a list goes on: "8, 11 and 17"
        elif piece.label == COLON and owner is not None and mode == "inline":
            pass                                     # a skill's versions after a colon: "Java: 8, 11"
        else:                                        # a count, a describing word or a stop ends the list
            has_count = has_count or piece.label == COUNT
            if owner is not None and mode == "inline" and at and pieces[at - 1].label == JOIN:
                owner.described = True               # "8 or later": the words are about the version
            for frame in stack:
                if frame.skill is not None:
                    frame.skill.mixed = True         # "Java (8 or later)", "Java 8 (2 years)"
            owner, mode = None, None
        at += 1
    return skills, has_count, False


# ---- Rules.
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
            if _in_name(resume[at - 1] if at else " "):
                continue
            glued = _SUFFIX.match(resume, end).group(0)
            if wanted[-1:].isdigit() and glued[:1].isdigit():
                continue                              # "s30" is another name than "s3"
            if _in_name(resume[end + len(glued)] if end + len(glued) < len(resume) else " "):
                continue
            if glued[:1].isdigit():
                found.add(_version(glued))
            listed = _LISTED.match(resume, end + len(glued))
            if listed and listed.group(1):
                found.update(_version(v) for v in _ONE.findall(listed.group(1)))
    return found


def _parts(version: str) -> list:
    """A version's whole parts, as compared: "08.0" is ["8"], "3.x" is ["3", "x"]."""
    return [str(int(part)) if part.isdigit() else part for part in _version(version).split(".")]


def _covered(version: str, stated: set) -> bool:
    """`version` is one the résumé states for the skill, or its first whole parts, part by part: "3" is Python 3.11's
    major version, so it is stated, and "8.x" is any Java 8; "3.1" is not 3.10, "1" is not 11, "201" is not 2019, and
    "17.1" says more than 17 (Abdul's sixth review: a version that is only the start of a stated one claimed another
    release)."""
    want = _parts(version)
    for known in map(_parts, stated):
        if any(part != "x" for part in want[len(known):]):
            continue                                  # says more than the résumé: "17.1" against 17
        if all(part in ("x", have) for part, have in zip(want, known)):
            return True
    return False


class _Drop(Exception):
    """No clean cut: the item goes."""


def _list_cuts(versions: list, kept_of, before_end: int) -> list:
    """[(start, end, text)] taking each unstated version out of one list with one join beside it: the join before it
    when a version before it stays ("Java (8 and 11)" is "Java (8)"), else the one after it ("Java 8, 11" is "Java 11").
    A list that loses every version goes from `before_end` (the end of what precedes the list) to its last version."""
    cuts, kept_end, leading = [], None, None
    for piece in versions:
        parts = piece.text.split("/")
        kept = [part for part in parts if kept_of(part)]
        if not kept:
            if kept_end is not None:
                cuts.append((kept_end, piece.end, ""))
            elif leading is None:
                leading = piece.start
            continue
        if leading is not None:
            cuts.append((leading, piece.start, ""))
            leading = None
        if len(kept) < len(parts):
            cuts.append((piece.start, piece.end, "/".join(kept)))     # ".NET 9/8" is ".NET 8"
        kept_end = piece.end
    if leading is not None:
        cuts.append((before_end, versions[-1].end, ""))
    return cuts


def _cuts(skill: _Skill, resume: str) -> list:
    """The cuts that leave `skill` holding only what the résumé states for it; raises `_Drop` when there is none."""
    # A glued plural reads as one: "API(s)" is "APIs" or "API" (either way `_states` takes a plural).
    names = [_plain(skill.text)] + ([re.sub(r"\((e?s)\)", r"\1", _plain(skill.text))] if "(" in skill.text else [])
    named = [name for name in names if _states(resume, name)]
    if not named:
        raise _Drop
    name = named[0]
    stated = _versions_after(resume, name)

    def kept_of(part: str) -> bool:
        return _covered(part, stated)

    cuts = []
    if skill.inline:
        inline_cuts = _list_cuts(skill.inline, kept_of, skill.name[-1].end)
        if inline_cuts and skill.described:
            raise _Drop                               # "Java 8 or later" without 8 would be "Java or later"
        cuts += inline_cuts
    if skill.bracketed:
        bracket_cuts = _list_cuts(skill.bracketed, kept_of, skill.opened.end)
        if bracket_cuts and skill.mixed:
            raise _Drop                               # "Java (11, Spring 6)": no clean cut in a mixed bracket
        if bracket_cuts and all(not _kept_any(v, kept_of) for v in skill.bracketed):
            if skill.closed is None:
                raise _Drop
            before = (skill.inline[-1].end if skill.inline else skill.name[-1].end)
            bracket_cuts = [(before, skill.closed.end, "")]     # the skill's own bracket, now empty, goes
        cuts += bracket_cuts
    return cuts


def _kept_any(piece: _Piece, kept_of) -> bool:
    return any(kept_of(part) for part in piece.text.split("/"))


def _applied(item: str, cuts: list) -> str:
    merged: list = []
    for start, end, text in sorted(cuts):
        if merged and not text and not merged[-1][2] and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]), "")
        elif merged and start < merged[-1][1]:
            raise _Drop                               # overlapping edits: not a clean cut
        else:
            merged.append((start, end, text))
    for start, end, text in reversed(merged):
        item = item[:start] + text + item[end:]
    item = re.sub(rf"^(?:\s*{_JOIN})+|(?:\s*{_JOIN})+\s*$", "", item)    # "Java 8 and" cut to "Java", not "Java and"
    return re.sub(r"\s+([,;:)\]}])", r"\1", re.sub(r"\s{2,}", " ", item)).strip()


def _matched(text: str) -> bool:
    """Every bracket in `text` is closed by its own kind, in order."""
    pairs, stack = {")": "(", "]": "[", "}": "{"}, []
    for char in text:
        if char in "([{":
            stack.append(char)
        elif char in pairs and (not stack or stack.pop() != pairs[char]):
            return False
    return not stack


def _checked(part: str, resume: str) -> str:
    skills, has_count, orphan = _read(part)
    if orphan:
        raise _Drop
    if has_count:
        if _states(resume, _plain(part)):
            return part.strip()                       # the résumé says it word for word: "Kafka on 3 clusters"
        raise _Drop                                   # a count the résumé doesn't make: "Java 8 (2 years)"
    cuts = [cut for skill in skills for cut in _cuts(skill, resume)]
    if not cuts:
        return part.strip()
    if not _matched(part):
        raise _Drop                                   # "Java 8 and 11)": no structure to cut by
    now = _applied(part, cuts)
    # Read again: the same skills, in the same order, and nothing more to cut; else no clean cut was made.
    again, again_count, again_orphan = _read(now)
    if again_orphan or again_count or [s.text for s in again] != [s.text for s in skills]:
        raise _Drop
    if any(_cuts(skill, resume) for skill in again):
        raise _Drop
    return now


def checked_item(item: str, resume: str) -> str:
    """`item` as the résumé supports it: as is, with each version it doesn't state for that skill cut cleanly out of
    that skill's own list, or "" when that can't be done (module docstring). `resume` is `_plain` text."""
    head = _ADJACENT.split(item, 1)[0]
    core = re.sub(r"[\s,]+$", "", head)              # the skills; what joins them to an alignment is kept as written
    if not core.strip():
        return item.strip()                           # "conceptually aligned with Terraform" alone: nothing to check
    try:
        now = _checked(core, resume)
    except _Drop:
        return ""
    return item.strip() if now == core.strip() else f"{now}{item[len(core):]}".strip()


# ---- A line.
def _items(text: str) -> list:
    """A competency line's comma-separated items as (start, end) in it, keeping a bracket's own commas inside it and a
    number's thousands separator ("1,000") inside the number."""
    text = text or ""
    spans, depth, start = [], 0, 0
    for at, char in enumerate(text):
        depth += char in "([{"
        depth -= char in ")]}" and depth > 0
        thousands = at > 0 and text[at - 1].isdigit() and re.match(r"\d{3}(?!\d)", text[at + 1:])
        if char == "," and depth == 0 and not thousands:
            spans.append((start, at))
            start = at + 1
    spans.append((start, len(text)))
    return [(a, b) for a, b in spans if text[a:b].strip()]


_ONLY_VERSIONS = re.compile(
    rf"(?i)^(?:{_JOIN}\s*)?{_A_VERSION}(?:/{_A_VERSION})*(?:\s*{_JOIN}\s*{_A_VERSION}(?:/{_A_VERSION})*)*$")


def _with_their_versions(text: str, items: list) -> list:
    """`items` with an item that can't stand alone put back on the item before it, to be kept or dropped with it:
    versions alone ("Java 8, 11, 17" is split at its commas into "Java 8", "11" and "17", and "11" checked alone would
    match any 11 in the résumé; only a version's shape counts, so "Kafka, 5G" stays two items) and the CV rules'
    adjacency ("Kafka, conceptually aligned with Azure Event Hubs" loses its alignment when Kafka goes)."""
    joined: list = []
    for start, end in items:
        item = text[start:end].strip()
        if joined and (_ONLY_VERSIONS.match(item) or _ADJACENT.match(item)):
            joined[-1] = (joined[-1][0], end)         # the line's own text between them, as written: "Java 8,11"
        else:
            joined.append((start, end))
    return [text[start:end].strip() for start, end in joined]


def checked_competencies(draft: dict, resume: str) -> tuple:
    """(the draft with each competency line holding only what the résumé names, each item once, and the changes as
    [{"item", "now"}]: "now" is the cut-back item or "" when it went). `resume` is the résumé as the model read it."""
    plain = _plain(resume)
    seen, changes, lines = set(), [], []
    for competency in draft.get("core_competencies") or []:
        if not isinstance(competency, dict):
            continue
        kept = []
        text = rs._text(competency.get("text"))
        for item in _with_their_versions(text, _items(text)):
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
