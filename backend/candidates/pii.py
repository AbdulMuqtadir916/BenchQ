"""Contact details out of what an AI model reads, and back into what it wrote (Zuhair 2026-12-01).

The résumé parser and the tailor send a résumé's text to OpenRouter. Before they do, `Masked.mask` swaps the
candidate's name, email addresses, phone numbers and links for codes ("[NAME]", "[EMAIL_1]", "[PHONE_1]",
"[LINKEDIN_1]", "[GITHUB_1]", "[LINK_1]"), the same code for the same value; after, `Masked.unmask` puts each value back
wherever the model wrote its code. Nothing is stored: the codes live only for one parse or one tailoring.

- **Emails, links and phone numbers** are found by their shape. Phones as `backend.phone_numbers` finds them (the
  assistant's finder too): 10 to 15 digits, alone or in parts ("+1 (469) 555-0182", "+91 98765 43210"), however two
  are joined, with digits beside them that could be part of one; a date beside one is left alone.
- **Links without "https://" or "www."** are told from a tool's name by where they sit and their shape, never by
  their capitals or a list of tools (Abdul's reviews, 2026-12-02 and 12-03). Masked: one after a label ("Portfolio:
  ashaverma.dev"); one holding the candidate's name ("asha-verma.dev"); one of the candidate's own, the project links on
  the résumés on file (`sites`); one with three or more parts ending in a web suffix ("mydemos.vercel.app",
  "asha.github.io"); one standing alone between the separators of a contact line ("asha@x.com | ashbuilds.dev"), which
  holds an email or a phone number, is labelled as one ("Contact: …"), or, in a whole résumé (the parser's), sits in
  its header, the first lines before the first section heading. And, in a whole résumé with a skills section, any
  other web address outside that section ("demos at ashbuilds.dev" in a bullet).
- **The résumé's skills are its tool list** (2026-12-08): a site its skills section names ("Skills: Socket.IO,
  ASP.NET") is a tool, left alone by the last two rules and by the next; the tailor passes its stored skills instead.
  The first rules win over it: a site under the skills that is labelled, holds the name or is the candidate's own is
  masked. Once a site is masked, or written in full ("https://…"), every other mention of it is too ("ashbuilds.dev" in
  the header takes "ashbuilds.dev/work" in a bullet with it), but not a site only the file's hyperlinks name: a skill
  hyperlinked to its own site stays a skill (CodeAnt on #177, 2026-12-08). Stays as written: a namespace
  ("com.google.cloud", "Microsoft.AspNetCore.App"), a degree ("B.Tech", "B.Com"), "Node.js", and, in a whole résumé
  without a skills section or in a part of one (the tailor's), "asp.net/MVC", "amazon.com/jobs".
- **What that costs:** a tool or company outside the skills section in a whole résumé that has one ("Deployed on
  Fly.io", "at Amazon.com", "DeepLearning.AI" under certifications), or two sentences run together by the PDF ("the
  team.In 2019"), goes as a code and comes back; the model reads the code there. In 20 real résumés: one issuer under
  certifications. **Not caught:** a two-part personal address in a résumé with no skills section found, mentioned only
  below the header, with no label, not holding the name, not on a contact line, and not among the project links on
  file; or one the skills section itself names.
- **Two links differ** when anything after the site differs, capitals included: only the site part is read without
  them ("HTTPS://Example.test/Portfolio" and "https://example.test/Portfolio" are one link, ".../portfolio" another).
- **The name** is masked when it is known (a later upload, a tailoring) or when the text's first line reads as a name
  (a first upload: "Adnan Khan", "ADNAN KHAN | Java Developer", "Name: Adnan Khan"). A first line that doesn't read
  as one is left as it is: then the name is sent, as before. A known one-word name of two letters ("Jo") is masked as
  written, Capitalised or in CAPITALS, never in lowercase; one of one letter isn't (`_name_patterns`).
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
# The suffixes that end a web address, read without capitals. "js" isn't one: "Node.js" is a tool.
_WEB_SUFFIXES = frozenset(
    "com net org io dev me app ai co in us uk ca au de tech site xyz page info blog online cloud codes design website "
    "portfolio space live pro link bio so sh gg".split())
# A first part that starts a Java or .NET namespace, not an address ("com.google.cloud", "Microsoft.AspNetCore.App").
_PACKAGE_START = frozenset({"com", "org", "net", "io", "microsoft", "system"})
# An email's code makes a line a contact line; so does a phone number (found by `phone_numbers`), a label saying so
# ("Contact: …", the tailor's "Contact line: …"), or a place in a whole résumé's header.
_CONTACT_CODE = re.compile(r"\[EMAIL_\d{1,3}\]")
_CONTACT_LABEL = re.compile(r"(?i)\s*contact(?:\s+(?:line|info|information|details))?\s*:")
# The header is at most this many non-empty lines, so a text with no heading found never becomes all header.
_HEADER_LINES = 6
# A first word that starts a section heading ("Professional Summary", "SKILLS", "Technical Skills: Java, …"). A word
# taken for one by mistake only ends the header early, which masks less, never more.
_HEADING_WORDS = frozenset(
    "summary profile objective experience employment skills competencies technologies education projects "
    "certifications certificates achievements awards publications languages interests references training "
    "accomplishments highlights qualifications about career professional work technical key core academic tech "
    "tools expertise strengths overview".split())
# A word that makes a heading a skills section's ("Technical Skills", "Tools & Technologies", "Skills: Java, …").
_SKILL_WORDS = frozenset("skills skill technologies technology competencies tools toolkit stack expertise proficiencies"
                         .split())
# A skills section is at most this many non-empty lines (the longest of 20 real ones: 36), so a heading missed after
# it never makes the rest of the résumé skills.
_SKILLS_LINES = 60
# What separates the parts of a contact line ("asha@x.com | ashbuilds.dev • +1 469 555 0182").
_SEPARATOR = re.compile(r"(\s*[|•·,;\t]\s*|\s+[-–—]\s+|\s{2,})")
# Any address after a label that says it is one ("Portfolio: ashaverma.dev"). Not after "Web:", which heads a skills
# line ("Web: React.js").
LABELLED = re.compile(r"(?i)(\b(?:portfolio|website|web\s*site|personal\s+site|homepage|blog|site|url)\s*[:\-–]\s*)"
                      r"((?:[\w-]+\.)+[a-z]{2,}(?:/[^\s<>\"'|\[\]]*)?)")
# Where the parser puts the addresses the file's hyperlinks hide (`parse._links_block`), after the visible text.
LINKS_HEADING = "\n\nLink addresses embedded in the "      # + "PDF:" or "document:" (the input notes name both)
# Any address at all, for the checks below ("asha-verma.dev", "AshaVerma.com", "mydemos.vercel.app/ml"). Never into
# a code's brackets: an address with a phone code in its path keeps the code apart, and both come back.
ADDRESS = re.compile(r"(?i)(?<![\w@/.\-])(?:[\w-]+\.)+[a-z]{2,}(?:/[^\s<>\"'|\[\]]*)?")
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


def _name_patterns(name: str | None) -> list:
    """How the name is found in the text, whole words only.
    - Two words or more, or one of three letters or more: as given and as its first and last words ("Ravi Reddy" for
      "Ravi Kumar Reddy"), in any capitals.
    - One word of two letters ("Jo"): as given, Capitalised or in CAPITALS ("Jo", "JO"), never in lowercase, which
      would take common words ("an", "ed", "it"). Taking "An" at the start of a sentence is the cost.
    - One letter: not masked; it identifies no one, and would take every "A" and "I"."""
    words = (name or "").split()
    if len(words) >= 2 or len("".join(words)) >= 3:
        return [re.compile(r"(?<![\w-])" + r"\s+".join(map(re.escape, form)) + r"(?![\w-])", re.IGNORECASE)
                for form in dict.fromkeys((tuple(words), (words[0], words[-1])))]
    if len("".join(words)) == 2:
        # One pattern for the three forms, so mentions are masked in the text's order and the first one is kept.
        forms = dict.fromkeys((words[0], words[0].capitalize(), words[0].upper()))
        return [re.compile(r"(?<![\w-])(?:" + "|".join(map(re.escape, forms)) + r")(?![\w-])")]
    return []


def _site(address: str) -> str:
    """The site an address goes to, without its scheme, "www." or capitals ("HTTPS://www.AshBuilds.Dev/x" →
    "ashbuilds.dev")."""
    site = re.split(r"[/?#:]", re.sub(r"(?i)^[a-z][a-z0-9+.-]*://", "", address), maxsplit=1)[0].lower()
    return site.removeprefix("www.")


def _site_parts(address: str) -> list[str]:
    """The site's parts, without capitals ("MyDemos.Vercel.App/ML" → ["mydemos", "vercel", "app"])."""
    return address.split("/", 1)[0].lower().split(".")


def _is_web(address: str) -> bool:
    """The address ends in a web suffix."""
    return _site_parts(address)[-1] in _WEB_SUFFIXES


def _is_deep_web(address: str) -> bool:
    """Three or more parts ending in a web suffix, not a Java package: a site on a host ("mydemos.vercel.app",
    "asha.github.io", "asha.co.uk"). A tool's name has two parts ("asp.net", "socket.io")."""
    parts = _site_parts(address)
    return len(parts) >= 3 and parts[-1] in _WEB_SUFFIXES and parts[0] not in _PACKAGE_START


def _is_heading(line: str) -> bool:
    """A section heading: its first word is a heading's and the line is short or labelled ("Skills: Java, …")."""
    words = re.sub(r"[^\w\s:]", " ", line).split()
    return bool(words) and words[0].strip(":").lower() in _HEADING_WORDS and (len(words) <= 5 or ":" in line)


def _place(address: str) -> str:
    """An address as a known one is compared: no scheme, "www.", capitals or trailing slash ("HTTPS://www.Kaggle.com/
    Asha/" → "kaggle.com/asha")."""
    place = re.sub(r"(?i)^[a-z][a-z0-9+.-]*://", "", address.strip().rstrip(_TRAILING)).lower().removeprefix("www.")
    return place.rstrip("/")


def _skills_lines(text: str) -> list[tuple[str, bool]]:
    """Each line of `text` (its newline kept) and whether it is in a skills section:
    - under a heading with a skills word ("TECHNICAL SKILLS", "Tools & Technologies"), every line up to the next
      heading that stands alone ("PROFESSIONAL EXPERIENCE");
    - from a line labelled with one ("Skills: Java, socket.io"), it and the labelled lines after it ("Web: React"), up
      to the first line with no label.
    Not the heading itself, and at most `_SKILLS_LINES` lines a section."""
    marks, in_skills, labelled_only, taken = [], False, False, 0
    for line in text.splitlines(keepends=True):
        stripped = line.strip()
        label, colon, rest = stripped.partition(":")
        has_label = bool(colon and rest.strip() and 0 < len(label) <= 40)
        if stripped and _is_heading(stripped):
            skill = bool(set(re.sub(r"[^\w\s]", " ", label).lower().split()) & _SKILL_WORDS)
            if not has_label:                              # a heading standing alone starts or ends a section
                in_skills, labelled_only, taken = skill, False, 0
                marks.append((line, False))
                continue
            if skill and not in_skills:
                in_skills, labelled_only, taken = True, True, 0
        if in_skills and stripped:
            taken += 1
            in_skills = taken <= _SKILLS_LINES and (has_label or not labelled_only)
        marks.append((line, in_skills and bool(stripped)))
    return marks


def _sites_in(values) -> set[str]:
    """The sites of the addresses in `values` ("Socket.IO, Node.js" → {"socket.io"})."""
    return {_site(m.group(0).rstrip(_TRAILING)) for value in values for m in ADDRESS.finditer(value or "")}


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
        self._tools: set[str] = set()      # the sites the résumé names as its skills, for the call to mask under way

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

    def _contact_lines(self, text: str, header: bool) -> str:
        """`text` with `_contact_line` applied to each contact line: one labelled as one ("Contact: …"), one holding
        an email or a phone number, or, when `header`, one in the header."""
        out, seen, in_header = [], 0, header
        for line in text.splitlines(keepends=True):
            if line.strip():
                seen += 1
                in_header = in_header and seen <= _HEADER_LINES and not _is_heading(line)
            contact = (in_header or _CONTACT_LABEL.match(line) or _CONTACT_CODE.search(line)
                       or phone_numbers.phone_spans(line))
            out.append(self._contact_line(line) if contact else line)
        return "".join(out)

    def _contact_line(self, line: str) -> str:
        """Each part of the line that is nothing but a web address, as a code ("[EMAIL_1] | ashbuilds.dev/work"). A
        part with more in it stays ("ASP.NET Developer | [EMAIL_1]"), and so does a namespace ("System.Web.App")."""
        label = _CONTACT_LABEL.match(line)
        start = label.end() if label else 0       # "Contact: ashbuilds.io": the address alone after the label
        parts = _SEPARATOR.split(line[start:])
        for i in range(0, len(parts), 2):          # the separators sit at the odd places
            core = parts[i].strip().rstrip(_TRAILING)
            if (core and ADDRESS.fullmatch(core) and _is_web(core)
                    and _site_parts(core)[0] not in _PACKAGE_START and _site(core) not in self._tools):
                parts[i] = parts[i].replace(core, self._link(None, core), 1)
        return line[:start] + "".join(parts)

    def _known(self, text: str, sites) -> str:
        """Every mention of the candidate's own addresses (`sites`) as a code, as a known name is: a bare site
        ("ashbuilds.dev") with all its pages, an address with a path ("kaggle.com/asha") with the pages under it."""
        known = {_place(site) for site in sites or () if isinstance(site, str) and "." in _site(site)}
        if not known:
            return text
        def mine(m) -> bool:
            place = _place(m.group(0))
            return any(place == k or place.startswith(k + "/") for k in known)
        return ADDRESS.sub(lambda m: self._link(m) if mine(m) else m.group(0), text)

    def _body(self, text: str) -> str:
        """Every two-part web address in the visible text outside its skills section, as a code, unless the skills
        section names its site: "ashbuilds.dev" in a bullet goes, "Socket.IO" in a bullet stays when "Skills:" lists
        it. Not one with a one-letter first part, which is a degree ("B.Tech", "B.Com"), nor a namespace."""
        visible, heading, rest = text.partition(LINKS_HEADING)
        def private(m) -> str:
            core = m.group(0).rstrip(_TRAILING)
            parts = _site_parts(core)
            if (re.match(r"[\w-]", m.string[m.end():m.end() + 1]) or len(parts[0]) < 2
                    or parts[0] in _PACKAGE_START or not _is_web(core) or _site(core) in self._tools):
                return m.group(0)
            return self._link(m)
        lines = [line if in_skills else ADDRESS.sub(private, line) for line, in_skills in _skills_lines(visible)]
        return "".join(lines) + heading + rest

    def _same_sites(self, text: str) -> str:
        """Every other mention of a site the visible text already has as a link, as a code: "ashbuilds.dev" masked in
        the header takes "ashbuilds.dev/work" in a bullet with it. Not a site only the file's hyperlinks name (after
        `LINKS_HEADING`): a skill hyperlinked to its own site ("Socket.IO" to https://socket.io) stays a skill."""
        visible = text.split(LINKS_HEADING, 1)[0]
        sites = {_site(self._value_of[code]) for code in CODE.findall(visible) if code.startswith("[LINK_")}
        sites = {site for site in sites if "." in site}
        if not sites:
            return text
        return ADDRESS.sub(lambda m: self._link(m) if _site(m.group(0)) in sites else m.group(0), text)

    def mask(self, text: str, name: str | None = None, *, header: bool = False, skills=None, sites=()) -> str:
        """`text` with its contact details as codes. `name` is the candidate's when known; otherwise the text's own,
        when its first line reads as a name. `header` when `text` is a whole résumé as uploaded, whose first lines are
        its header (the parser); never for a part of one, whose first line may be a headline listing tools (the
        tailor's "Headline: …"). `skills`: the résumé's skills when known (the tailor's stored ones); otherwise its
        skills section is read from `text`. `sites`: the candidate's own addresses when known (the projects' links on
        the résumés on file), masked wherever they are."""
        text = text or ""
        in_skills = [line for line, skill in _skills_lines(text.split(LINKS_HEADING, 1)[0]) if skill]
        tools = _sites_in(skills) if skills is not None else _sites_in(in_skills)
        text = URL.sub(self._link, text)
        text = EMAIL.sub(lambda m: self._code("EMAIL", m.group(0)), text)
        text = LABELLED.sub(lambda m: m.group(1) + self._link(m, m.group(2)), text)
        text = ADDRESS.sub(lambda m: self._link(m) if _is_deep_web(m.group(0)) else m.group(0), text)
        text = self._known(text, sites)
        name = " ".join((name or "").split()) or name_on_top(text)
        if name:
            # An address holding the name, written together ("ashaverma.dev", "asha-verma.dev").
            words = [re.sub(r"[^\w]", "", word).lower() for word in name.split()]
            joined = {"".join(words), words[0] + words[-1]} if words else set()
            joined = {form for form in joined if len(form) >= 5}
            if joined:
                text = ADDRESS.sub(lambda m: self._link(m) if any(form in re.sub(r"[\W_]", "", m.group(0).lower())
                                                                  for form in joined) else m.group(0), text)
        # A site masked above is the candidate's, even when the skills name it; the rules below leave the rest alone.
        self._tools = tools - {_site(value) for code, value in self._value_of.items() if code.startswith("[LINK_")}
        # Before the phones are codes, so an address with a digit run in it is taken whole ("ashbuilds.dev/9876543210").
        text = self._contact_lines(text, header)
        text = phone_numbers.replace_phones(text, lambda value: self._code("PHONE", value))
        if header and in_skills:
            text = self._body(text)
        text = self._same_sites(text)
        for pattern in _name_patterns(name):
            # Every mention comes back as the first one masked: a later "Adnan Khan" under "ADNAN KHAN" returns in
            # capitals.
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
