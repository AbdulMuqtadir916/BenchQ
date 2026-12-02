"""Contact details out of what an AI model reads, and back into what it wrote (Zuhair 2026-12-01).

The résumé parser and the tailor send a résumé's text to OpenRouter. Before they do, `Masked.mask` swaps the
candidate's name, email addresses, phone numbers and links for codes ("[NAME]", "[EMAIL_1]", "[PHONE_1]",
"[LINKEDIN_1]", "[GITHUB_1]", "[LINK_1]"), the same code for the same value; after, `Masked.unmask` puts each value back
wherever the model wrote its code. Nothing is stored: the codes live only for one parse or one tailoring.

- **Emails, links and phone numbers** are found by their shape. Phones as `backend.phone_numbers` finds them (the
  assistant's finder too): 10 to 15 digits, alone or in parts ("+1 (469) 555-0182", "+91 98765 43210"), however two
  are joined, with digits beside them that could be part of one; a date beside one is left alone.
- **Links without "https://" or "www."** are masked when they can't be a tool's name: a lowercase address with a path
  ("ashaverma.dev/projects"; "ASP.NET/MVC" stays), one after a label ("Portfolio: ashaverma.dev"), or one holding the
  candidate's name ("asha-verma.dev"). "Socket.IO" or "Node.js" alone stays (Abdul's review, 2026-12-02).
- **Two links differ** when anything after the site differs, capitals included: only the site part is read without
  them ("HTTPS://Example.test/Portfolio" and "https://example.test/Portfolio" are one link, ".../portfolio" another).
- **The name** is masked when it is known (a later upload, a tailoring) or when the text's first line reads as a name
  (a first upload: "Adnan Khan", "ADNAN KHAN | Java Developer", "Name: Adnan Khan"). A first line that doesn't read as one is left as it
  is: then the name is sent, as before.
- A code the model wrote that isn't one of this text's comes back empty, never as the code.
"""
import re

from backend import phone_numbers

KINDS = ("NAME", "EMAIL", "PHONE", "LINKEDIN", "GITHUB", "LINK")
CODE = re.compile(r"\[(?:NAME|(?:EMAIL|PHONE|LINKEDIN|GITHUB|LINK)_\d{1,3})\]")
# What the model is told, beside the text (the parser's input note; the tailor's system prompt).
NOTE = ("Contact details in the text are replaced by codes: [NAME], [EMAIL_1], [PHONE_1], [LINKEDIN_1], [GITHUB_1], "
        "[LINK_1]. Copy each code exactly as written wherever its value belongs, and never invent one.")

EMAIL = re.compile(r"(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
URL = re.compile(r"(?i)(?<![\w@/])(?:https?://|www\.)[^\s<>\"'|]+"
                 r"|(?<![\w@/.])(?:[\w-]+\.)*(?:linkedin|github)\.com/[^\s<>\"'|]*")
# A link without "https://" or "www.": a lowercase address ending in a web suffix, followed by a path. Lowercase,
# because a tool's name with a path is written in capitals ("ASP.NET/MVC", "Socket.IO/Redis").
_SUFFIX = (r"(?:com|net|org|io|dev|me|app|ai|co|in|us|uk|ca|au|de|tech|site|xyz|page|info|blog|online|cloud|codes|"
           r"design|website|portfolio|space|live|pro|link|bio|so|sh|gg)")
BARE = re.compile(r"(?<![\w@/.\-])(?:[a-z0-9][a-z0-9-]*\.)+" + _SUFFIX + r"/[^\s<>\"'|]*")
# Any address after a label that says it is one ("Portfolio: ashaverma.dev"). Not after "Web:", which heads a skills
# line ("Web: React.js").
LABELLED = re.compile(r"(?i)(\b(?:portfolio|website|web\s*site|personal\s+site|homepage|blog|site|url)\s*[:\-–]\s*)"
                      r"((?:[\w-]+\.)+[a-z]{2,}(?:/[^\s<>\"'|]*)?)")
# Any address at all, for the check that it holds the candidate's name ("asha-verma.dev", "AshaVerma.com").
ADDRESS = re.compile(r"(?i)(?<![\w@/.\-])(?:[\w-]+\.)+[a-z]{2,}(?:/[^\s<>\"'|]*)?")
_TRAILING = ".,;:)]}"
# Words that make a first line a heading or a title, not a name.
_NOT_A_NAME = {
    "resume", "résumé", "curriculum", "vitae", "cv", "profile", "summary", "contact", "objective", "experience",
    "skills", "education", "engineer", "developer", "analyst", "manager", "consultant", "architect", "scientist",
    "specialist", "administrator", "lead", "senior", "sr", "junior", "jr", "designer", "tester", "intern", "director",
    "full", "stack", "software", "data", "java", "python", "net", "devops", "cloud", "qa", "professional",
}
_NAME_WORD = re.compile(r"^[^\W\d_][^\W\d_.'’-]*(?:[.'’-][^\W\d_]*)*\.?$")


def looks_like_a_name(line: str) -> bool:
    """Two to four words of letters (initials and hyphens allowed), none of them a heading's or a job title's."""
    words = line.split()
    return (2 <= len(words) <= 4 and len(line) <= 60 and all(_NAME_WORD.match(w) for w in words)
            and not any(w.strip(".").lower() in _NOT_A_NAME for w in words))


def name_on_top(text: str) -> str | None:
    """The name the text starts with, when its first line (or that line's first part, "Adnan Khan | Java Developer")
    reads as one; None otherwise."""
    first = next((line.strip() for line in (text or "").splitlines() if line.strip()), "")
    labelled = re.match(r"(?i)^(?:full\s+|candidate\s+)?name\s*[:\-–]\s*", first)     # "Name: Adnan Khan"
    first = first[labelled.end():] if labelled else first
    part = re.split(r"\s+[|•·–—-]\s+|\s*\|\s*", first, maxsplit=1)[0].strip()
    # After a "Name:" label, one word is the name too ("Name: Abcdef"); without one, a single word could be anything.
    one_word = bool(labelled) and len(part) >= 3 and looks_like_a_name(f"{part} {part}")
    return part if looks_like_a_name(part) or one_word else None


def _link_key(url: str) -> str:
    """A link as its code is chosen: the scheme and the site without capitals, which don't change where it goes; the
    path and the query as written, where they can ("/Portfolio" and "/portfolio" are two pages)."""
    site = re.match(r"(?i)^(?:[a-z][a-z0-9+.-]*://)?[^/?#]*", url)
    return url[:site.end()].lower() + url[site.end():]


class Masked:
    """One text's codes and the values behind them."""

    def __init__(self):
        self._code_of: dict[tuple[str, str], str] = {}
        self._value_of: dict[str, str] = {}
        self._count = dict.fromkeys(KINDS, 0)

    @property
    def values(self) -> list[str]:
        """Every value masked, for a check that none reached the model."""
        return list(self._value_of.values())

    def _code(self, kind: str, value: str) -> str:
        if kind == "NAME" and "[NAME]" in self._value_of:
            return "[NAME]"                 # one name, every form of it: it comes back as the first form masked
        key = (kind, _link_key(value) if kind in ("LINK", "LINKEDIN", "GITHUB") else value.lower())
        if key not in self._code_of:
            self._count[kind] += 1
            code = "[NAME]" if kind == "NAME" else f"[{kind}_{self._count[kind]}]"
            self._code_of[key], self._value_of[code] = code, value
        return self._code_of[key]

    def _link(self, match, url: str | None = None) -> str:
        url = match.group(0) if url is None else url
        kept = url.rstrip(_TRAILING)
        if not kept:
            return url
        kind = "LINKEDIN" if "linkedin." in kept.lower() else "GITHUB" if "github." in kept.lower() else "LINK"
        return self._code(kind, kept) + url[len(kept):]

    def mask(self, text: str, name: str | None = None) -> str:
        """`text` with its contact details as codes. `name` is the candidate's when known; otherwise the text's own,
        when its first line reads as a name."""
        text = text or ""
        text = URL.sub(self._link, text)
        text = EMAIL.sub(lambda m: self._code("EMAIL", m.group(0)), text)
        text = LABELLED.sub(lambda m: m.group(1) + self._link(m, m.group(2)), text)
        text = BARE.sub(self._link, text)
        text = phone_numbers.replace_phones(text, lambda value: self._code("PHONE", value))
        name = " ".join((name or "").split()) or name_on_top(text)
        if name:
            # An address holding the name, written together ("ashaverma.dev", "asha-verma.dev").
            words = [re.sub(r"[^\w]", "", word).lower() for word in name.split()]
            joined = {"".join(words), words[0] + words[-1]} if words else set()
            joined = {form for form in joined if len(form) >= 5}
            if joined:
                text = ADDRESS.sub(lambda m: self._link(m) if any(form in re.sub(r"[\W_]", "", m.group(0).lower())
                                                                  for form in joined) else m.group(0), text)
        if name and (len(name.split()) >= 2 or len(name) >= 3):
            # The name as given, and its first and last words alone ("Ravi Reddy" for "Ravi Kumar Reddy"). Every mention
            # comes back as the first one masked: a later "Adnan Khan" under "ADNAN KHAN" returns in capitals.
            words = name.split()
            for form in dict.fromkeys((tuple(words), (words[0], words[-1]))):
                pattern = re.compile(r"(?<![\w-])" + r"\s+".join(map(re.escape, form)) + r"(?![\w-])", re.IGNORECASE)
                if pattern.search(text):
                    text = pattern.sub(lambda m: self._code("NAME", m.group(0)), text)
        return text

    def unmask(self, value):
        """`value` (text, or lists and dicts of it, as a model's reply) with every code back as its value; a code that
        isn't this text's comes back empty."""
        if isinstance(value, str):
            return CODE.sub(lambda m: self._value_of.get(m.group(0), ""), value)
        if isinstance(value, list):
            return [self.unmask(item) for item in value]
        if isinstance(value, dict):
            return {key: self.unmask(item) for key, item in value.items()}
        return value
