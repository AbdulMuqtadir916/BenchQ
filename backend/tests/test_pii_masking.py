"""Contact details out of what the parser's and the tailor's AI model reads, and back into what it wrote
(backend/candidates/pii.py; Zuhair 2026-12-01). Every name, address and number is made up."""
import pytest

from backend.candidates.pii import Masked, name_on_top

TEXT = ("ASHA VERMA | Senior Data Engineer\n"
        "Austin, TX • +1 (512) 555-0147 • asha.verma@example.test • linkedin.com/in/asha-verma-0 • "
        "https://github.com/ashav0\n"
        "Asha Verma moved 1,200,000 rows a day in 2019 - 2021; on 2026-11-01 she took 5125550147 calls? No.\n"
        "Published the SDK at github.com/ashav0/sdk. Call +91 98765 43210 or 9876543210.\n\n"
        "Link addresses embedded in the PDF:\nmailto:asha.verma@example.test\nhttps://www.linkedin.com/in/asha-verma-0/\n")
PRIVATE = ("asha verma", "asha.verma@example.test", "555-0147", "5125550147", "98765 43210", "9876543210",
           "linkedin.com/in/asha", "github.com/ashav0")


def test_no_contact_detail_is_left_and_everything_else_stays():
    masked = Masked()
    sent = masked.mask(TEXT)
    assert not [value for value in PRIVATE if value in sent.lower()], sent
    for kept in ("Senior Data Engineer", "Austin, TX", "1,200,000", "2019 - 2021", "2026-11-01", "Link addresses"):
        assert kept in sent
    assert sent.startswith("[NAME] | Senior Data Engineer") and "mailto:[EMAIL_1]" in sent


def test_every_code_comes_back_as_its_value_and_an_unknown_one_comes_back_empty():
    masked = Masked()
    sent = masked.mask(TEXT)
    back = masked.unmask(sent)
    assert back.replace("ASHA VERMA moved", "Asha Verma moved") == TEXT        # the name returns as first written
    reply = {"header": {"name": "[NAME]", "email": "[EMAIL_1]", "github": "[GITHUB_1]"}, "bullets": ["See [LINK_7].", 3]}
    assert masked.unmask(reply) == {"header": {"name": "ASHA VERMA", "email": "asha.verma@example.test",
                                               "github": "https://github.com/ashav0"}, "bullets": ["See .", 3]}


def test_the_same_value_keeps_one_code_and_two_numbers_side_by_side_are_two():
    masked = Masked()
    assert masked.mask("a@x.test and A@X.TEST") == "[EMAIL_1] and [EMAIL_1]"
    assert masked.mask("Call 4155550199 6505550123 2026-11-01") == "Call [PHONE_1] [PHONE_2] 2026-11-01"


def test_a_known_name_is_masked_in_its_short_form_too_and_comes_back_whole():
    masked = Masked()
    sent = masked.mask("Ravi Kumar Reddy\nRavi Reddy built the API.", name="Ravi Kumar Reddy")
    assert sent == "[NAME]\n[NAME] built the API." and masked.unmask("[NAME]") == "Ravi Kumar Reddy"


@pytest.mark.parametrize("first,name", [
    ("Adnan Khan", "Adnan Khan"), ("ADNAN KHAN | Java Developer", "ADNAN KHAN"), ("Ravi K. Reddy", "Ravi K. Reddy"),
    ("Mary-Jane O'Neil", "Mary-Jane O'Neil"), ("Name: Adnan Khan", "Adnan Khan"), ("Name:", None), ("Name: Abcdef", "Abcdef"),
    ("Senior Java Developer", None), ("Curriculum Vitae", None),
    ("RESUME", None), ("John", None), ("Austin, TX 78701", None),
])
def test_the_name_a_text_starts_with_is_found_only_when_the_line_reads_as_a_name(first, name):
    assert name_on_top(f"\n{first}\nExperience") == name


def test_a_text_that_starts_with_no_name_keeps_its_first_line():
    masked = Masked()
    assert masked.mask("Senior Java Developer\nBuilt APIs.") == "Senior Java Developer\nBuilt APIs."
    assert masked.values == []


# ── Abdul's review of #177 (2026-12-02) ───────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("text,private", [
    ("Portfolio: ashaverma.dev/projects", "ashaverma.dev"),         # his example: a label and a path
    ("Website - asha-builds.io", "asha-builds.io"),                 # a label, no path
    ("Demos at mydemos.vercel.app/ml today", "mydemos.vercel.app"),  # a lowercase address with a path
    ("See AshaVerma.com for more", "AshaVerma.com"),                # the name written together, no label, no path
    ("Code: asha-verma.dev", "asha-verma.dev"),
])
def test_a_link_without_https_or_www_is_masked(text, private):
    masked = Masked()
    sent = masked.mask(text, name="Asha Verma")
    assert private.lower() not in sent.lower() and "[LINK_1]" in sent, sent
    assert masked.unmask(sent) == text


@pytest.mark.parametrize("text", [
    "Built web apps in ASP.NET/MVC and VB.NET with Socket.IO.",
    "Web: React.js, Node.js, Vue.js, Next.js",
    "Skills: Socket.IO/Redis, i.e. real-time; e.g. chat",
    "Used Node.js/Express and D3.js for charts.",
])
def test_a_tools_name_that_looks_like_an_address_stays(text):
    assert Masked().mask(text, name="Asha Verma") == text


def test_links_that_differ_only_in_capitals_after_the_site_get_two_codes():
    masked = Masked()
    text = "https://example.test/Portfolio and https://example.test/portfolio and HTTPS://Example.test/Portfolio"
    sent = masked.mask(text)
    assert sent == "[LINK_1] and [LINK_2] and [LINK_1]"
    assert masked.unmask("[LINK_1] [LINK_2]") == "https://example.test/Portfolio https://example.test/portfolio"
