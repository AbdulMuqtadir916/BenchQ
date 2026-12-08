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


# ── Abdul's follow-up review (2026-12-03): a tool's name stays whatever its capitals ──────────────────────────────────

@pytest.mark.parametrize("text", [
    "Skills: asp.net/MVC, socket.io/Redis",                         # his example
    "Skills: asp.net/mvc, socket.io/redis",
    "Skills: Asp.Net/MVC, Socket.io/Redis",
    "Skills: aSp.NeT/mvc, SOCKET.IO/REDIS",
    "ado.net/sql server, vb.net/c#, ml.net/onnx",
    "h2o.ai/xgboost and fast.ai/pytorch",                           # tools no list would have named
    "Deployed on vercel.app/netlify.app with next.js/react",
    "Worked at amazon.com/jobs on the hiring tools",                # a company's site is not a contact detail
    "Java: com.google.cloud, org.springframework.boot, io.netty.channel",  # packages, not addresses
    "Used System.Net.Http and ASP.NET.Core daily",
    "e.g. socket.io, i.e. asp.net; v2.0 over 3.5 years in the U.S.",
])
def test_a_tools_name_stays_whatever_its_capitals(text):
    assert Masked().mask(text, name="Asha Verma") == text


@pytest.mark.parametrize("text", [
    "Chat app (github.com/ashav0/chat) - socket.io, redis, asp.net",  # a project line: its GitHub link is no contact line
    "Asha Verma Consulting | Node.js, socket.io, asp.net/mvc",       # the name on the line doesn't make it one either
])
def test_a_tool_beside_a_link_or_the_name_stays(text):
    sent = Masked().mask(text, name="Asha Verma")
    for tool in ("socket.io", "asp.net", "redis"):
        if tool in text:
            assert tool in sent, sent


@pytest.mark.parametrize("text", [
    "ASP.NET Developer | asha@example.test | +1 469 555 0182",     # a part with more than the address stays
    "Node.js Developer • +91 98765 43210",
    "asha@example.test | Hyderabad, India | socket.io/redis consultant",
])
def test_a_tool_on_a_contact_line_stays_when_its_part_holds_more(text):
    sent = Masked().mask(text, name="Asha Verma")
    for tool in ("ASP.NET", "Node.js", "socket.io/redis"):
        if tool in text:
            assert tool in sent, sent
    assert "@" not in sent and "555 0182" not in sent and "98765" not in sent


@pytest.mark.parametrize("text,private", [
    ("asha@example.test | ashbuilds.dev/work | +1 469 555 0182", "ashbuilds.dev/work"),   # between the separators
    ("+91 98765 43210 • ashbuilds.dev", "ashbuilds.dev"),                                # a phone line, no path
    ("asha@example.test, AshBuilds.Dev/Projects", "AshBuilds.Dev/Projects"),             # capitals don't save it
    ("asha@example.test - ashbuilds.dev.", "ashbuilds.dev"),                             # a full stop after it
    ("asha@example.test\tashbuilds.io", "ashbuilds.io"),
    ("Hyderabad  ashbuilds.dev  +1 469 555 0182", "ashbuilds.dev"),                      # parts set apart by spaces
    ("Demos: MyDemos.Vercel.App/ML", "MyDemos.Vercel.App"),                               # three parts, capitals
    ("Live at asha-builds.netlify.app.", "asha-builds.netlify.app"),
    ("Blog on ashb.github.io and CV at ashb.co.uk/cv", "ashb.github.io"),
    ("Site on app.ashbuilds.dev", "app.ashbuilds.dev"),                                  # "app" is no package start
])
def test_a_link_by_its_place_or_shape_is_masked_and_comes_back(text, private):
    masked = Masked()
    sent = masked.mask(text, name="Asha Verma")
    assert private.lower() not in sent.lower() and "[LINK_1]" in sent, sent
    assert masked.unmask(sent) == text


def test_a_three_part_link_and_its_second_mention_share_one_code():
    masked = Masked()
    sent = masked.mask("mydemos.vercel.app/blog and later MYDEMOS.VERCEL.APP/blog", name="Asha Verma")
    assert sent == "[LINK_1] and later [LINK_1]"
    # A GitHub Pages site gets a GitHub code, as every "github." link does.
    assert Masked().mask("ashb.github.io/blog", name="Asha Verma") == "[GITHUB_1]"


@pytest.mark.parametrize("text,private", [
    ("asha@example.test | ashbuilds.dev/9876543210 | mydemos.vercel.app/5125550147", "ashbuilds"),  # taken whole
    ("Read ashaverma.dev/9876543210 for more", "ashaverma"),           # the name's address; the run its own code
])
def test_an_address_with_a_phone_like_run_in_it_is_masked_and_comes_back_whole(text, private):
    masked = Masked()
    sent = masked.mask(text, name="Asha Verma")
    assert "9876543210" not in sent and "5125550147" not in sent and private not in sent, sent
    assert "]]" not in sent and not [value for value in masked.values if "[" in value], (sent, masked.values)
    assert masked.unmask(sent) == text


# ── The header of a whole résumé, a "Contact:" label, and .NET namespaces (2026-12-03) ─────────────────────────────────

RESUME = ("Asha Verma\n"
          "Senior .NET Developer\n"
          "Hyderabad, India • ashbuilds.dev/work\n"
          "ashportfolio.dev\n"
          "\n"
          "PROFESSIONAL SUMMARY\n"
          "Built apps in asp.net/MVC with socket.io/redis.\n"
          "Skills: asp.net, socket.io, h2o.ai\n"
          "Demos at mysite.dev/demo\n")


def test_a_whole_resumes_header_masks_an_address_standing_alone_and_the_body_keeps_its_tools():
    masked = Masked()
    sent = masked.mask(RESUME, header=True)
    assert "ashbuilds" not in sent and "ashportfolio" not in sent, sent
    for kept in ("Senior .NET Developer", "Hyderabad, India", "asp.net/MVC", "socket.io/redis",
                 "Skills: asp.net, socket.io, h2o.ai"):
        assert kept in sent, (kept, sent)
    # Was the known limit (a two-part address below the header, nothing around it) until the body rule (2026-12-08).
    assert "mysite.dev/demo" not in sent
    assert masked.unmask(sent) == RESUME


def test_the_header_rule_is_off_unless_asked_for():
    """The tailor masks parts of a résumé, whose first line may be a headline listing tools: no header there."""
    sent = Masked().mask(RESUME)
    assert "ashbuilds.dev/work" in sent and "ashportfolio.dev" in sent


@pytest.mark.parametrize("text", [
    "Asha Verma\nSkills: socket.io, asp.net, h2o.ai",                   # an inline heading ends the header
    "Asha Verma\nSUMMARY\nsocket.io, asp.net",                           # so does a heading line
    "Asha Verma\nTechnical Skills\nsocket.io, asp.net",
    "Asha Verma\nl2\nl3\nl4\nl5\nl6\nsocket.io, asp.net",                # no heading: the header is six lines at most
    "Asha Verma\nFull Stack Developer — React, Node.js, Express",       # in the header, a part with more in it stays
])
def test_a_tool_below_or_inside_the_header_stays(text):
    assert Masked().mask(text, header=True) == text.replace("Asha Verma", "[NAME]")


def test_a_tool_standing_alone_in_the_header_stays_when_the_skills_name_it():
    """Was masked, with its skills mention, until the skills section became the résumé's tool list (2026-12-08)."""
    masked = Masked()
    text = "ASHA VERMA | Java | socket.io\nSkills: socket.io, Java"
    assert masked.mask(text, header=True) == "[NAME] | Java | socket.io\nSkills: socket.io, Java"


@pytest.mark.parametrize("text,private", [
    ("Contact line: Austin, TX | ashbuilds.dev | H-1B", "ashbuilds.dev"),    # the tailor's contact line
    ("Contact: Hyderabad • AshBuilds.Dev/Work", "AshBuilds.Dev/Work"),
    ("CONTACT INFO: ashbuilds.io", "ashbuilds.io"),
])
def test_a_line_labelled_contact_is_a_contact_line(text, private):
    masked = Masked()
    sent = masked.mask(text, name="Asha Verma")
    assert private.lower() not in sent.lower() and "[LINK_1]" in sent, sent
    assert masked.unmask(sent) == text


def test_a_headline_listing_tools_keeps_them():
    text = "Headline: Senior Developer | ASP.NET, socket.io, h2o.ai\nContact line: Austin, TX | H-1B"
    assert Masked().mask(text, name="Asha Verma") == text


@pytest.mark.parametrize("text", [
    "Used Microsoft.AspNetCore.App and Microsoft.Extensions.Hosting.App",
    "System.Web.App, system.net.http.app",
])
def test_a_dotnet_namespace_stays(text):
    assert Masked().mask(text, name="Asha Verma", header=True) == text


# ── CodeAnt on #177 (2026-12-08): a masked site's other mentions, and two-letter names ────────────────────────────────

@pytest.mark.parametrize("text,header,private", [
    # In the header (the parser), then again in a bullet.
    ("Asha Verma\nHyderabad • ashbuilds.dev\n\nPROJECTS\nDemos at ashbuilds.dev/work.", True, "ashbuilds"),
    # Written in full once, then bare; "www." and capitals don't make it another site.
    ("Asha Verma\nhttps://www.AshBuilds.dev\n\nSUMMARY\nSee ASHBUILDS.DEV/work for demos.", False, "ashbuilds"),
    # The tailor's contact line, then a bullet.
    ("Headline: Backend Developer\nContact line: Austin, TX | ashbuilds.dev\n\nROLE 1: Dev\n  1. Shipped ashbuilds.dev/chat.",
     False, "ashbuilds"),
    # After a label, then later without one.
    ("Portfolio: ashbuilds.io\n\nEXPERIENCE\nRan the blog at ashbuilds.io/blog.", False, "ashbuilds"),
])
def test_a_masked_site_takes_its_other_mentions_with_it(text, header, private):
    masked = Masked()
    sent = masked.mask(text, name="Asha Verma", header=header)
    assert private not in sent.lower(), sent
    assert masked.unmask(sent) == text


@pytest.mark.parametrize("text", [
    "Portfolio: ashbuilds.dev\nSkills: myashbuilds.dev/tool, asp.net/MVC, socket.io/Redis",   # another site stays
    "Asha Verma\n\nSKILLS\nSocket.IO, asp.net/MVC\n\nLink addresses embedded in the PDF:\nhttps://socket.io",
])
def test_a_site_only_a_hyperlink_names_or_another_site_stays(text):
    """A skill hyperlinked to its own site (only the links block names it) stays a skill; so does a site that merely
    contains a masked one's name."""
    sent = Masked().mask(text, name="Asha Verma", header=True)
    for kept in ("myashbuilds.dev/tool", "asp.net/MVC", "socket.io/Redis", "Socket.IO, asp.net/MVC"):
        if kept in text:
            assert kept in sent, (kept, sent)


@pytest.mark.parametrize("text,sent,back", [
    # Every mention comes back as the first one masked, as for any name.
    ("JO | Java Developer\nJo led the team.", "[NAME] | Java Developer\n[NAME] led the team.",
     "JO | Java Developer\nJO led the team."),
    ("Jo built an API; ed tech, an IT team; jo-jo and Joe stay.",
     "[NAME] built an API; ed tech, an IT team; jo-jo and Joe stay.",
     "Jo built an API; ed tech, an IT team; jo-jo and Joe stay."),
])
def test_a_two_letter_name_is_masked_as_written_capitalised_or_in_capitals(text, sent, back):
    masked = Masked()
    assert masked.mask(text, name="Jo") == sent
    assert masked.unmask(sent) == back


def test_a_two_letter_name_takes_a_capitalised_word_never_a_lowercase_one():
    """The documented cost: "An" at the start of a sentence goes too, and comes back; "an" inside one stays."""
    masked = Masked()
    sent = masked.mask("An engineer and an analyst.", name="An")
    assert sent == "[NAME] engineer and an analyst."
    assert masked.unmask(sent) == "An engineer and an analyst."


@pytest.mark.parametrize("name,text", [
    ("A", "A team of five; I led it."),            # one letter: not masked, identifies no one
    ("", "Built APIs for 40 teams; Jo led one."),  # no name known, and the first line doesn't read as one
])
def test_a_one_letter_name_or_none_masks_nothing(name, text):
    assert Masked().mask(text, name=name) == text


def test_a_two_word_name_of_short_words_is_still_masked_in_any_capitals():
    masked = Masked()
    sent = masked.mask("JO LI\nJo Li led the team; jo li too.", name="Jo Li")
    assert "jo li" not in sent.lower() and sent.count("[NAME]") == 3, sent


# ── The résumé's skills as its tool list, the candidate's own links, and the body rule (2026-12-08) ─────────────

BODY = ("ASHA VERMA\nHyderabad | asha.verma@example.test\n\nTECHNICAL SKILLS\nLanguages: Java, Python\n"
          "Realtime: Socket.IO, ASP.NET Core\n\nPROFESSIONAL EXPERIENCE\n"
          "Built chat on Socket.IO and ASP.NET at Acme; my demos are at ashbuilds.dev/work and asha-codes.in.\n"
          "Deployed on Fly.io.\n\nEDUCATION\nB.Tech in Computer Science, B.Com minor\n")


def test_a_site_in_the_body_is_masked_unless_the_skills_name_it():
    masked = Masked()
    sent = masked.mask(BODY, header=True)
    assert "ashbuilds" not in sent and "asha-codes" not in sent, sent
    assert "Built chat on Socket.IO and ASP.NET at Acme" in sent and "Realtime: Socket.IO, ASP.NET Core" in sent
    assert "B.Tech in Computer Science, B.Com minor" in sent           # a degree, not a site
    assert masked.unmask(sent) == BODY


def test_a_tool_only_in_a_bullet_is_masked_and_comes_back():
    """The body rule's cost, kept in the docstring: "Fly.io" isn't under the skills."""
    masked = Masked()
    sent = masked.mask(BODY, header=True)
    assert "Deployed on [LINK_3]." in sent and masked.unmask(sent) == BODY


@pytest.mark.parametrize("text,header", [
    ("Dev\n\nEXPERIENCE\nBuilt on Socket.IO; demos at ashbuilds.dev.", True),                # no skills section
    ("Headline: Java\n\nSKILLS\n  1. Web: Java\n\nROLE 1: Dev\n  1. Built on Socket.IO.", False),   # a part of one
])
def test_the_body_rule_needs_a_whole_resume_with_a_skills_section(text, header):
    assert Masked().mask(text, header=header) == text


@pytest.mark.parametrize("text", [
    "Skills: Java\n\nEXPERIENCE\nUsed socket.io-client, com.google.cloud and Microsoft.AspNetCore.App.",
    "Skills: Java\n\nEXPERIENCE\nNode.js, Vue.js and e.g. U.S. clients; M.Tech, B.E.",
])
def test_the_body_rule_leaves_what_is_no_site(text):
    assert Masked().mask(text, header=True) == text


def test_a_labelled_site_under_the_skills_is_still_masked_everywhere():
    masked = Masked()
    text = "ASHA VERMA | ashbuilds.dev\nSkills: Java | Portfolio: ashbuilds.dev\n\nEXPERIENCE\nSee ashbuilds.dev."
    sent = masked.mask(text, header=True)
    assert "ashbuilds" not in sent and masked.unmask(sent) == text


def test_skills_given_are_the_tool_list_and_the_text_is_not_read_for_one():
    """The tailor passes its stored skills: its numbered text's SKILLS block runs into the roles."""
    text = "Contact line: Austin | socket.io\n\nROLE 1: Dev\n  1. Built on Socket.IO."
    assert Masked().mask(text, skills=["Java, Socket.IO"]) == text
    assert "[LINK_1]" in Masked().mask(text, skills=["Java"])


@pytest.mark.parametrize("sites,text,private", [
    (["https://ashbuilds.dev"], "Wrote it up at ashbuilds.dev/blog.", "ashbuilds"),
    (["HTTPS://www.AshBuilds.Dev/"], "Skills: Java, ashbuilds.dev", "ashbuilds"),     # mine, though under skills
    (["kaggle.com/asha"], "Top 5% at Kaggle.com/Asha/titanic.", "kaggle"),
])
def test_the_candidates_own_links_are_masked_wherever_they_are(sites, text, private):
    masked = Masked()
    sent = masked.mask(text, name="Asha Verma", sites=sites)
    assert private not in sent.lower() and masked.unmask(sent) == text, sent


def test_an_own_link_on_a_shared_host_takes_the_candidates_pages_not_the_host():
    """A GitHub link masks the candidate's pages; "GitHub.com" alone stays. Another host's page under the candidate's
    goes as a masked site's other mentions do (`_same_sites`), and comes back."""
    masked = Masked()
    text = "Code on GitHub.com; mine: github.com/asha/sdk, gitlab.com/asha/x; gitlab.com/others."
    sent = masked.mask(text, sites=["github.com/asha/sdk", "gitlab.com/asha", "", None, "no-site"])
    assert sent == "Code on GitHub.com; mine: [GITHUB_1], [LINK_1]; [LINK_2]."
    assert masked.unmask(sent) == text
