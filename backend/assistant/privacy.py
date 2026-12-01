"""What keeps the admin assistant's OpenRouter traffic free of personal data and firm names (docs/02 §3.6).

A firm is a placeholder, FIRM- and six hex digits, the same for that firm on every question (a keyed hash of its id,
so nothing is stored). `Firms` holds one request's placeholders: tools ask it for a firm's placeholder, the model's
tool arguments are turned back into firm ids through it, and `scrub` swaps firm names and slugs, emails and phone
numbers out of any text before it is sent. The reply's placeholders go back to the browser with their names
(`names`), so the names stay between BenchQ's server and the admin's screen.
"""
import difflib
import hashlib
import hmac
import os
import re

from sqlalchemy import text

PREFIX = "FIRM-"
PLACEHOLDER = re.compile(r"\bFIRM-[0-9A-F]{6}\b")
EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
PHONE = re.compile(r"(?<![\w-])\+?\d[\d\s().-]{7,}\d(?![\w-])")
CHUNK = re.compile(r"\S+")
MASKED_DAY = re.compile(r"\x00(\d+)\x00")
DAY = re.compile(r"\d{4}-\d{2}-\d{2}")
SHORTEST_NAME = 3
WORD = re.compile(r"[\w'&.]+")


def _key() -> bytes:
    # No fallback: a key anyone can read in the code would let them work out which firm a placeholder is. The stored
    # AI key is encrypted with this one too, so an assistant that is set up always has it.
    return os.environ["AI_SETTINGS_ENCRYPTION_KEY"].encode()


def firm_placeholder(firm_id) -> str:
    return PREFIX + hmac.new(_key(), str(firm_id).encode(), hashlib.sha256).hexdigest()[:6].upper()


# A firm's name as people shorten it: "Hyderabad Tech Staffing LLC" is also "Hyderabad Tech Staffing".
LEGAL_SUFFIX = re.compile(r"[\s,]+(llc|l\.l\.c\.|inc\.?|incorporated|ltd\.?|limited|pvt\.?\s*ltd\.?|private\s+limited|"
                          r"corp\.?|corporation|co\.?|company|llp|plc|gmbh)$", re.IGNORECASE)


TRAILING_SUFFIX = re.compile(r"(\bFIRM-[0-9A-F]{6}\b)[\s,]+(?:llc|l\.l\.c\.|inc\.?|incorporated|ltd\.?|limited|"
                             r"pvt\.?\s*ltd\.?|private\s+limited|corp\.?|corporation|co\.?|company|llp|plc|gmbh)(?![\w])",
                             re.IGNORECASE)


def name_forms(name: str | None, slug: str | None) -> set[str]:
    """Every form of a firm's name a question may use: the name, the name without its legal suffix, and a slug like
    `hyderabad-tech-staffing` both as it is and as words. A form shorter than three letters is left out."""
    forms = set()
    if name:
        forms.add(name.strip())
        short = name.strip()
        while (cut := LEGAL_SUFFIX.sub("", short).strip()) != short:
            short = cut
        forms.add(short)
    if _is_slug_like(slug):
        forms |= {slug, slug.replace("-", " ")}
    return {form for form in forms if len(form) >= SHORTEST_NAME}


def _same_word(typed: str, name_word: str) -> bool:
    """A typed word and a name's word are the same: equal, or a small typo of a word of four letters or more."""
    typed = typed.strip(".,'")
    return typed == name_word or (len(name_word) >= 4 and difflib.SequenceMatcher(None, typed, name_word).ratio() >= 0.8)


def _typed_name(run, form_words: list[str]) -> bool:
    """A run of typed words is a firm's name with typos: every word the same or a small typo, except that in a name of
    three words or more whose first word matches, one word may be a looser typo ("tek" for "tech"), never a legal suffix
    ("parser" is not "LLC")."""
    typed = [w.group(0).lower().strip(".,'") for w in run]
    loose = 0
    for at, (word, name_word) in enumerate(zip(typed, form_words)):
        if _same_word(word, name_word):
            continue
        if (len(form_words) >= 3 and at > 0 and _same_word(typed[0], form_words[0]) and len(name_word) >= 3
                and not LEGAL_SUFFIX.fullmatch(" " + name_word)
                and difflib.SequenceMatcher(None, word, name_word).ratio() >= 0.5):
            loose += 1
            continue
        return False
    return loose <= 1


def _is_slug_like(slug: str | None) -> bool:
    return bool(slug) and any(ch == "-" or ch.isdigit() for ch in slug)


def _digits(text: str) -> int:
    return sum(ch.isdigit() for ch in text)


def _phones_in(run: str) -> str:
    """A run of digits, spaces and separators with each phone number in it replaced, the rest kept: a number of 10 to
    15 digits, alone or in space-separated parts ("+91 98765 43210"). Two numbers side by side are two phones, so the
    run is taken part by part, longest number first, rather than judged as one (Abdul's review on #175)."""
    chunks = list(CHUNK.finditer(run))
    out, done, at = [], 0, 0
    while at < len(chunks):
        end, total, best = at, 0, None
        while end < len(chunks) and total + _digits(chunks[end].group(0)) <= 15:
            total += _digits(chunks[end].group(0))
            end += 1
            if total >= 10:
                best = end
        if best is None:
            at += 1
            continue
        out += [run[done:chunks[at].start()], "[phone]"]
        done, at = chunks[best - 1].end(), best
    return "".join(out) + run[done:]


def redact_phones(content: str) -> str:
    """`content` with every phone number as "[phone]". Dates are set aside first, so a date beside a number is neither
    taken for part of it nor makes the number look like a date."""
    days: list[str] = []

    def aside(match) -> str:
        days.append(match.group(0))
        return f"\x00{len(days) - 1}\x00"

    masked = PHONE.sub(lambda m: _phones_in(m.group(0)), DAY.sub(aside, content))
    return MASKED_DAY.sub(lambda m: days[int(m.group(1))], masked)


class Firms:
    """Every firm's placeholder for one question; the firms' ids, names and slugs never leave this object."""

    def __init__(self, db):
        rows = db.execute(text("SELECT id, name, slug FROM firms")).mappings().all()
        self._by_placeholder = {firm_placeholder(row["id"]): row for row in rows}
        # Each firm's name as words, without its legal suffix, for a shortened mention ("hyderabad tech llc").
        # A firm whose name has no form of three letters ("AB") has no words here: it is swapped exactly (`_short`).
        self._name_words = [(placeholder, [w.lower() for w in WORD.findall(min(forms, key=len))])
                            for placeholder, row in self._by_placeholder.items()
                            if (forms := name_forms(row["name"], None))]
        # A name too short for the forms (a valid firm may be named "AB"): swapped only as itself, case and all, as a
        # whole word, so its letters inside other words are left alone.
        self._short = [((row["name"] or "").strip(), placeholder) for placeholder, row in self._by_placeholder.items()
                       if (row["name"] or "").strip() and len((row["name"] or "").strip()) < SHORTEST_NAME]
        # Longest first, so "Acme Staffing" is swapped before "Acme".
        # A name in every form people write it (name_forms); a slug only when it is plainly a slug (a hyphen or a
        # digit), so a firm whose slug is an everyday word ("default") doesn't turn that word into its placeholder.
        self._words = sorted(((word, placeholder) for placeholder, row in self._by_placeholder.items()
                              for word in name_forms(row["name"], row["slug"])),
                             key=lambda pair: -len(pair[0]))

    def placeholder(self, firm_id) -> str | None:
        if firm_id is None:
            return None
        return firm_placeholder(firm_id)

    def resolve(self, placeholder) -> object | None:
        """The firm id behind a placeholder the model passed, or None for one that isn't a firm's."""
        row = self._by_placeholder.get(str(placeholder or "").strip().upper())
        return row["id"] if row is not None else None

    def names_in(self, content: str) -> dict[str, str]:
        """Placeholder -> firm name for each firm `content` names, for the browser only."""
        return {p: self._by_placeholder[p]["name"] for p in sorted(set(PLACEHOLDER.findall(content or "")))
                if p in self._by_placeholder}

    def scrub(self, content: str) -> str:
        """`content` with firm names and slugs as placeholders and emails and phone numbers removed."""
        content = redact_phones(EMAIL.sub("[email]", content or ""))
        for word, placeholder in self._words:
            pattern = re.compile(rf"(?<![\w-]){re.escape(word)}(?![\w-])", re.IGNORECASE)
            content = pattern.sub(placeholder, content)
        for word, placeholder in self._short:
            content = re.sub(rf"(?<![\w-]){re.escape(word)}(?![\w-])", placeholder, content)
        content = self._shortened(self._misspellings(content))
        return TRAILING_SUFFIX.sub(r"\1", content)          # "FIRM-3A9B1C llc" is the firm: its suffix goes with it

    def _shortened(self, content: str) -> str:
        """A firm named by its first word and some of its other words in order ("hyderabad tech", "hyderabad tech llc"
        for "Hyderabad Tech Staffing LLC"), each word allowed a small typo: two words at least, and only when exactly
        one firm fits, so an everyday word or an unclear mention is never turned into a firm."""
        words = list(WORD.finditer(content))
        for start in range(len(words)):
            if PLACEHOLDER.fullmatch(words[start].group(0)):
                continue
            fits = []
            for placeholder, name in self._name_words:
                end, at, matched = start, 0, 0
                while end < len(words) and at < len(name):
                    word = words[end].group(0).lower()
                    hit = next((k for k in range(at, len(name)) if _same_word(word, name[k])), None)
                    if hit is None or (matched == 0 and hit != 0):
                        break
                    matched, at, end = matched + 1, hit + 1, end + 1
                named = end
                while end < len(words) and LEGAL_SUFFIX.fullmatch(" " + words[end].group(0)):   # "llc", "inc." …
                    end += 1
                # Two of its words, or its first word with a legal suffix ("gachibowli co"): plainly a company.
                if matched >= 2 or (matched == 1 and end > named):
                    fits.append((placeholder, end))
            if len(fits) == 1:
                placeholder, end = fits[0]
                content = content[:words[start].start()] + placeholder + content[words[end - 1].end():]
                return self._shortened(content)                 # the words moved: look again
        return content

    def _misspellings(self, content: str) -> str:
        """A firm's name of two words or more typed with typos ("Hydrabad Tek Staffing"), matched word by word: each
        word the same or a small typo of the name's (_same_word), so a following word ("parser" after "Staffing") is
        never taken for "LLC". One-word names are only swapped exactly (too many everyday words look alike)."""
        for form, placeholder in self._words:
            form_words = [w.lower() for w in WORD.findall(form)]
            if len(form_words) < 2:
                continue
            words = list(WORD.finditer(content))
            for start in range(len(words) - len(form_words) + 1):
                run = words[start:start + len(form_words)]
                if any(PLACEHOLDER.fullmatch(w.group(0)) for w in run):
                    continue
                if _typed_name(run, form_words):
                    content = content[:run[0].start()] + placeholder + content[run[-1].end():]
                    return self._misspellings(content)          # the words moved: look again from the start
        return content
