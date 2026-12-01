"""Where the phone numbers are in a text, for what is sent to an AI model (docs/02 §3.6: phone numbers are replaced
before sending). Used by the assistant (`backend.assistant.privacy`) and the résumé masking (`backend.candidates.pii`).

It fails closed: digits that might be a phone go, digits that are clearly something else stay.

- A **run** is digits with the separators phones use between them (spaces, ( ) . - +), letters allowed on either
  side ("x4155550199ext"). Dates (2026-11-01, 01.12.2026, 12/01/2026, 2018-2020, 06.2018) and ids (UUIDs) are set
  aside first, so a date beside a number is neither part of it nor a reason to keep it, and an id the model must copy
  back stays whole.
- In a run, a **phone** is consecutive digit groups adding up to 10 to 15 digits. The run is split into phones so
  that as many of its digits as possible are inside one: "(415) 555-0199 (650) 555-0123" is two phones, never one
  of 13 digits and a "555-0123" left over; "4155550199-6505550123" is two phones as well.
- What a run keeps outside its phones still goes when it could be part of one: 3 digits or more beside a phone (an
  area code, a local number: "(415) 555-01994155550199" leaves no "(415) 555"), or 10 or more anywhere (a number
  too long to be one phone, "41555501996505550123"). Digits that fit in a phone of 15 go with it ("4155550199 12").
- A phone's brackets go with it: "(415) 555-0199" is replaced whole, never leaving "(".

Abdul's review on #175: the earlier version judged each run whole, or split it only at spaces, and let numbers joined
by "-" or "." and the tail of a second bracketed number through.
"""
import re

# The date shapes set aside: a day with its year first or last, a range of years ("2018-2020") and a month with its
# year ("06.2018"), as a résumé prints its jobs; never a run of digits that only looks like one ("01.23.45.67.89").
DAY = re.compile(r"(?<![\d.-])(?:\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}[-./]\d{1,2}[-./]\d{4}"
                 r"|(?:19|20)\d{2} ?- ?(?:19|20)\d{2}|\d{1,2}[-./](?:19|20)\d{2})(?![\d]|[-./]\d)")
UUID = re.compile(r"(?i)\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b")
RUN = re.compile(r"(?<![\d-])\+?\(?\d[\d\s().+-]{7,}\d\)?(?!\d)")
_GROUP = re.compile(r"\d+")
_SHORTEST, _LONGEST = 10, 15     # a phone's digits, with its country code (E.164 allows 15)
_TAIL, _TOO_LONG = 3, 10         # digits kept beside a phone, and anywhere, at most one less than these


def _phones_in(groups: list) -> list:
    """The split of a run's digit groups into phones that covers the most digits: [(first, last)] group indexes."""
    n = len(groups)
    best = [(0, [])] * (n + 1)          # best[i]: (digits covered, phones) for groups i..n-1
    for i in range(n - 1, -1, -1):
        choice = best[i + 1]            # group i outside any phone
        total = 0
        for j in range(i, n):
            total += groups[j][2]
            if total > _LONGEST:
                break
            if total >= _SHORTEST and total + best[j + 1][0] > choice[0]:
                choice = (total + best[j + 1][0], [(i, j)] + best[j + 1][1])
        best[i] = choice
    return best[0][1]


def _with_brackets(run: str, start: int, end: int) -> tuple:
    """(start, end) widened over the "+" or "(" before it and a ")" it opened, so no bracket is left behind."""
    while start > 0 and run[start - 1] in "+(":
        start -= 1
    if run[start:end].count("(") > run[start:end].count(")") and run[end:end + 1] == ")":
        end += 1
    return start, end


def _spans_in(run: str) -> list:
    """(start, end) of what goes in `run`: each phone, and the digits beside them that could be part of one."""
    groups = [(m.start(), m.end(), m.end() - m.start()) for m in _GROUP.finditer(run)]
    phones = _phones_in(groups)
    spans, taken = [], set()
    for first, last in phones:
        spans.append(_with_brackets(run, groups[first][0], groups[last][1]))
        taken.update(range(first, last + 1))
    # What's left between and around the phones, as stretches of consecutive groups.
    stretch: list = []
    for index in range(len(groups) + 1):
        if index < len(groups) and index not in taken:
            stretch.append(groups[index])
            continue
        digits = sum(group[2] for group in stretch)
        if stretch and (digits >= _TOO_LONG or (phones and digits >= _TAIL)):
            spans.append(_with_brackets(run, stretch[0][0], stretch[-1][1]))
        stretch = []
    return sorted(spans)


def phone_spans(text: str) -> list:
    """(start, end) of every phone number in `text`, and of every digit run that could be part of one, in order."""
    text = text or ""
    aside = [m.span() for pattern in (UUID, DAY) for m in pattern.finditer(text)]
    # Dates and ids as letters for the search, so a run never reaches into one; the positions stay the text's own.
    hidden = list(text)
    for start, end in aside:
        hidden[start:end] = "D" * (end - start)
    hidden = "".join(hidden)
    spans = []
    for run in RUN.finditer(hidden):
        spans += [(run.start() + start, run.start() + end) for start, end in _spans_in(run.group(0))]
    return spans


def replace_phones(text: str, code) -> str:
    """`text` with each span `phone_spans` finds replaced by `code(value)`."""
    text = text or ""
    out, done = [], 0
    for start, end in phone_spans(text):
        out += [text[done:start], code(text[start:end])]
        done = end
    return "".join(out) + text[done:]
