"""A résumé version as a Word file that looks like the studio's paper (the user's item 6, 2026-12-10). The version's
template (`template`: Classic Serif, Modern, Minimal, Executive, Compact, Two Column) gives its fonts, sizes, colours,
rules, spacing and margins as the website's CSS sets them (src/app/globals.css `.rt-*`, px × 0.75 = pt). Sections come
in the studio's order (src/lib/resume-doc/section-order.ts) and each entry as the studio lays it out: its name and
dates on one line, its company, school or issuer and its place on the next, then its bullets. Two Column becomes a
two-column table with the shaded side column holding the contact details and skills. Real Word paragraphs, lists,
tab stops and links, so the file stays editable. Fonts are named, not embedded: Word uses them when the computer has
them (Garamond and Palatino Linotype come with Office on Windows). The words are the version's own; no AI."""
import io
from dataclasses import dataclass, replace

from backend.candidates.resume_file import _MARGINS, _bullets, _dates, _dicts, _scrubbed, is_a4, web_address
from backend.candidates.resume_text import _join, _t

INK, INK_2, INK_3, RULE = "1B1D22", "464A54", "71757F", "D6D8DE"
SIDE_TINT = "EEF5F6"
SIDE_WIDTH_IN = 248 / 96


@dataclass(frozen=True)
class Look:
    """One template's type and spacing, in points unless named otherwise (`.rt` and its template class)."""
    font: str = "Arial"
    size: float = 9.375
    leading: float = 1.45
    name_size: float = 21.0
    name_bold: bool = True
    name_color: str = INK
    title_size: float = 9.75
    small: float = 8.25
    h_size: float = 8.625
    h_upper: bool = True
    h_tracking: float = 0.08            # em
    h_bold: bool = True
    h_color: str = INK
    accent: str = INK_2
    rule: tuple[str, int, str] | None = ("single", 6, RULE)     # Word border: style, eighths of a point, colour
    header_rule: tuple[str, int, str] | None = None
    header_gap: float = 4.5
    gap: float = 12.0
    centred: bool = False
    org_italic: bool = True
    bullet_gap: float = 1.5
    margin_x: float = _MARGINS["left"]   # inches
    margin_y: float = _MARGINS["top"]
    sidebar: bool = False


BASE = Look()
LOOKS = {
    "template_classic": replace(BASE, font="Garamond", size=10.125, name_size=24.0, name_bold=False, centred=True,
                                h_upper=False, h_tracking=0.0, h_size=11.25, title_size=10.5, small=9.0),
    "template_modern": replace(BASE, accent="2F5BD3", h_color="2F5BD3", rule=("single", 9, "C5D1F3"), name_size=22.5),
    "template_minimal": replace(BASE, h_upper=False, h_tracking=0.0, h_bold=False, h_size=9.375, h_color=INK_3, rule=None,
                                name_bold=False, gap=16.5, margin_x=68 / 96, margin_y=64 / 96, org_italic=False),
    "template_executive": replace(BASE, font="Palatino Linotype", name_size=24.0, name_color="14305C", accent="14305C",
                                  h_color="14305C", rule=("single", 12, "14305C"), header_rule=("double", 6, "14305C"),
                                  header_gap=9.0, h_tracking=0.12),
    "template_compact": replace(BASE, size=8.625, leading=1.35, name_size=16.5, title_size=9.0, small=7.875, h_size=7.875,
                                gap=7.5, margin_x=44 / 96, margin_y=40 / 96, accent="1F7A6D", h_color="1F7A6D"),
    "template_sidebar": replace(BASE, accent="1F6F78", h_color="1F6F78", sidebar=True, margin_x=0.0, margin_y=0.5),
}


def look_of(template) -> Look:
    """The version's template's look; the studio's default (Modern) for one it doesn't know."""
    return LOOKS.get(_t(template)) or LOOKS["template_modern"]


def studio_layout(row, links: dict | None = None) -> dict:
    """The version as the studio lays it out: its header, then each section with something, in the studio's order.
    An entry has any of `role` (bold, linked to `href`), `meta` (on the right: dates), `org` and `meta2` (the line
    under: company and place), `desc` and `bullets`; a skill row has `category` and `names`."""
    links = links or {}
    contact = [(_t(value), None) for value in (row.email, row.phone) if _t(value)]
    if _join(row.city, row.state, row.country):
        contact.append((_join(row.city, row.state, row.country), None))
    for key in ("linkedin", "github"):
        written = _t(getattr(row, key, None))
        if written:
            contact.append((written, web_address(links.get(key) or written)))
    groups: dict[str, list[str]] = {}
    for skill in _dicts(row.skills):
        if _t(skill.get("name")):
            groups.setdefault(_t(skill.get("category")), []).append(_t(skill.get("name")))

    def credentials(key: str) -> list[dict]:
        return [{"role": _t(e.get("name")), "meta": _t(e.get("date")), "org": _t(e.get("issuer")), "desc": _t(e.get("detail"))}
                for e in _dicts(getattr(row, key, None)) if _t(e.get("name"))]

    sections = [
        ("Summary", "summary", [{"desc": _t(row.summary)}] if _t(row.summary) else []),
        ("Skills", "skills", [{"category": category, "names": ", ".join(names)} for category, names in groups.items()]),
        ("Experience", "experience", [{"role": _t(e.get("job_title")), "meta": _dates(e), "org": _t(e.get("company")),
                                       "meta2": _t(e.get("location")), "bullets": _bullets(e)} for e in _dicts(row.experiences)]),
        ("Awards", "awards", credentials("awards")),
        ("Projects", "projects", [{"role": _t(p.get("name")), "href": web_address(p.get("url")), "meta": _t(p.get("dates")),
                                   "org": _t(p.get("technologies")), "meta2": _t(p.get("url")), "bullets": _bullets(p)}
                                  for p in _dicts(row.projects)]),
        ("Education", "education", [{"role": _t(e.get("institution")) or _t(e.get("degree")), "meta": _t(e.get("graduation_date")),
                                     "org": _t(e.get("degree")) if _t(e.get("institution")) else "", "meta2": _t(e.get("grade"))}
                                    for e in _dicts(row.educations)]),
        ("Certifications", "certifications", credentials("certifications")),
    ]
    kept = [(heading, key, [entry for entry in entries if any(entry.values())]) for heading, key, entries in sections]
    return _scrubbed({"name": _t(row.full_name), "title": _t(row.title), "contact": contact,
                      "sections": [section for section in kept if section[2]]})


def _border(paragraph, side: str, border: tuple[str, int, str], space: int = 2) -> None:
    """A rule along one side of a paragraph (python-docx has no call for one)."""
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    props = paragraph._p.get_or_add_pPr()
    edges = props.find(qn("w:pBdr"))
    if edges is None:
        edges = OxmlElement("w:pBdr")
        props.append(edges)
    style, size, colour = border
    edge = OxmlElement(f"w:{side}")
    for name, value in (("w:val", style), ("w:sz", str(size)), ("w:space", str(space)), ("w:color", colour)):
        edge.set(qn(name), value)
    edges.append(edge)


def _cell_look(cell, fill: str | None, margins: dict[str, float]) -> None:
    """A table cell's shading and inner margins (inches)."""
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    props = cell._tc.get_or_add_tcPr()
    if fill:
        shade = OxmlElement("w:shd")
        for name, value in (("w:val", "clear"), ("w:color", "auto"), ("w:fill", fill)):
            shade.set(qn(name), value)
        props.append(shade)
    inner = OxmlElement("w:tcMar")
    for side, inches in margins.items():
        edge = OxmlElement(f"w:{side}")
        edge.set(qn("w:w"), str(round(inches * 1440)))
        edge.set(qn("w:type"), "dxa")
        inner.append(edge)
    props.append(inner)


class _Writer:
    """Writes the studio's blocks into a Word container (the document, or a table cell) with one look."""

    def __init__(self, container, look: Look, width):
        self.container, self.look, self.width = container, look, width

    def paragraph(self, style: str | None = None):
        return self.container.add_paragraph(style=style) if style else self.container.add_paragraph()

    def run(self, paragraph, text: str, *, size: float | None = None, bold: bool = False, italic: bool = False,
            colour: str | None = None, tracking: float = 0.0, href: str | None = None):
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn
        from docx.shared import Pt, RGBColor

        if href:
            from docx.opc.constants import RELATIONSHIP_TYPE
            link = OxmlElement("w:hyperlink")
            link.set(qn("r:id"), paragraph.part.relate_to(href, RELATIONSHIP_TYPE.HYPERLINK, is_external=True))
            run = paragraph.add_run(text)
            run.font.underline = True
            link.append(run._r)
            paragraph._p.append(link)
        else:
            run = paragraph.add_run(text)
        run.bold, run.italic = bold or None, italic or None
        if size:
            run.font.size = Pt(size)
        if colour:
            run.font.color.rgb = RGBColor.from_string(colour)
        if tracking:
            spacing = OxmlElement("w:spacing")
            spacing.set(qn("w:val"), str(round(tracking * 20)))
            run._r.get_or_add_rPr().append(spacing)
        return run

    def header(self, doc: dict, *, with_contact: bool) -> None:
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        from docx.shared import Pt

        look = self.look
        align = WD_ALIGN_PARAGRAPH.CENTER if look.centred else None
        lines = []
        if doc["name"]:
            name = self.paragraph()
            name.paragraph_format.line_spacing = Pt(look.name_size * 1.2)
            self.run(name, doc["name"], size=look.name_size, bold=look.name_bold, colour=look.name_color)
            lines.append(name)
        if doc["title"]:
            title = self.paragraph()
            title.paragraph_format.space_before = Pt(2.25)
            self.run(title, doc["title"], size=look.title_size, colour=look.accent)
            lines.append(title)
        if with_contact and doc["contact"]:
            contact = self.paragraph()
            contact.paragraph_format.space_before = Pt(6)
            for index, (text, href) in enumerate(doc["contact"]):
                if index:
                    self.run(contact, "  •  ", size=look.small, colour=INK_3)
                self.run(contact, text, size=look.small, colour=INK_2, href=href)
            lines.append(contact)
        for line in lines:
            if align is not None:
                line.alignment = align
        if lines:
            lines[-1].paragraph_format.space_after = Pt(look.header_gap)
            if look.header_rule:
                _border(lines[-1], "bottom", look.header_rule, space=4)

    def heading(self, text: str) -> None:
        from docx.shared import Pt

        look = self.look
        heading = self.paragraph()
        heading.paragraph_format.space_before = Pt(look.gap)
        heading.paragraph_format.space_after = Pt(5.25)
        heading.paragraph_format.keep_with_next = True
        self.run(heading, text.upper() if look.h_upper else text, size=look.h_size, bold=look.h_bold, colour=look.h_color,
                 tracking=look.h_tracking * look.h_size)
        if look.rule:
            _border(heading, "bottom", look.rule)

    def line(self, left: str, right: str, *, bold: bool = False, italic: bool = False, colour: str | None = None,
             href: str | None = None, before: float = 0.0, stacked: bool = False) -> None:
        """One line of an entry: its words on the left, its date or place on the right at the column's edge; or, in the
        side column, one under the other."""
        from docx.enum.text import WD_TAB_ALIGNMENT
        from docx.shared import Pt

        look = self.look
        paragraph = self.paragraph()
        paragraph.paragraph_format.keep_with_next = True
        if before:
            paragraph.paragraph_format.space_before = Pt(before)
        if left:
            self.run(paragraph, left, bold=bold, italic=italic, colour=colour, href=href)
        if right and stacked:
            paragraph = self.paragraph()
            self.run(paragraph, right, size=look.small, colour=INK_3)
        elif right:
            paragraph.paragraph_format.tab_stops.add_tab_stop(self.width, WD_TAB_ALIGNMENT.RIGHT)
            self.run(paragraph, f"\t{right}", size=look.small, colour=INK_3)

    def entries(self, key: str, entries: list[dict], *, stacked: bool = False) -> None:
        from docx.shared import Pt

        look = self.look
        for index, entry in enumerate(entries):
            before = 7.5 if index else 0.0
            if key == "skills":
                row = self.paragraph()
                row.paragraph_format.space_before = Pt((4.5 if stacked else 1.5) if index else 0)
                if entry["category"]:
                    self.run(row, entry["category"] if stacked else f"{entry['category']}: ", bold=True)
                    if stacked:
                        row = self.paragraph()
                self.run(row, entry["names"])
                continue
            if key == "summary":
                self.run(self.paragraph(), entry["desc"])
                continue
            if entry.get("role") or entry.get("meta"):
                self.line(entry.get("role", ""), entry.get("meta", ""), bold=True, href=entry.get("href"), before=before,
                          stacked=stacked)
                before = 0.0
            if entry.get("org") or entry.get("meta2"):
                self.line(entry.get("org", ""), entry.get("meta2", ""), italic=look.org_italic, colour=INK_2,
                          before=before, stacked=stacked)
            if entry.get("desc"):
                self.run(self.paragraph(), entry["desc"], size=look.small, colour=INK_2)
            for number, bullet in enumerate(entry.get("bullets") or []):
                item = self.paragraph("List Bullet")
                item.paragraph_format.space_before = Pt(look.bullet_gap if number else 3.0)
                self.run(item, bullet)

    def section(self, heading: str, key: str, entries: list[dict], *, stacked: bool = False) -> None:
        self.heading(heading)
        self.entries(key, entries, stacked=stacked)


def docx(row, links: dict | None = None, template: str | None = None) -> bytes:
    """The version as a Word file in its template's look, on its paper. `template` is the design on show in the editor,
    which no save keeps (2026-12-11)."""
    from docx import Document
    from docx.shared import Inches, Mm, Pt

    look = look_of(template or getattr(row, "template", None))
    doc = studio_layout(row, links)
    document = Document()
    page = document.sections[0]
    page.page_width, page.page_height = (Mm(210), Mm(297)) if is_a4(row.page_format) else (Inches(8.5), Inches(11))
    page.top_margin = page.bottom_margin = Inches(look.margin_y)
    page.left_margin = page.right_margin = Inches(look.margin_x)
    for name in ("Normal", "List Bullet"):
        style = document.styles[name]
        style.font.name, style.font.size = look.font, Pt(look.size)
        style.font.color.rgb = None
        style.paragraph_format.space_before, style.paragraph_format.space_after = Pt(0), Pt(0)
        style.paragraph_format.line_spacing = Pt(look.size * look.leading)
    document.styles["Normal"].font.color.rgb = _rgb(INK)
    width = page.page_width - page.left_margin - page.right_margin

    if not look.sidebar:
        writer = _Writer(document, look, width)
        writer.header(doc, with_contact=True)
        for heading, key, entries in doc["sections"]:
            writer.section(heading, key, entries)
    else:
        side, main = Inches(SIDE_WIDTH_IN), width - Inches(SIDE_WIDTH_IN)
        table = document.add_table(rows=1, cols=2)
        table.autofit = False
        for column, size in zip(table.columns, (side, main)):
            column.width = size
            for cell in column.cells:
                cell.width = size
        left, right = table.rows[0].cells
        _cell_look(left, SIDE_TINT, {"left": 0.25, "right": 0.25})
        _cell_look(right, None, {"left": 0.375, "right": 0.458})
        aside = _Writer(left, look, side - Inches(0.5))
        body = _Writer(right, look, main - Inches(0.375 + 0.458))
        # A cell starts with one empty paragraph: each column writes into its own and drops the empty one.
        for cell in (left, right):
            cell._tc.remove(cell.paragraphs[0]._p)
        if doc["contact"]:
            aside.heading("Contact")
            first = aside.container.paragraphs[0]
            first.paragraph_format.space_before = Pt(0)
            for text, href in doc["contact"]:
                aside.run(aside.paragraph(), text, size=look.small, colour=INK_2, href=href)
        body.header(doc, with_contact=False)
        for heading, key, entries in doc["sections"]:
            (aside if key == "skills" else body).section(heading, key, entries, stacked=key == "skills")
        for cell in (left, right):
            if not cell.paragraphs:
                cell.add_paragraph()
    out = io.BytesIO()
    document.save(out)
    return out.getvalue()


def _rgb(colour: str):
    from docx.shared import RGBColor

    return RGBColor.from_string(colour)
