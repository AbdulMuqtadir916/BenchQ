// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isClosedRedirect, isExpiredPosting, isJobLink, isJobListLink, readJob } from "./job";
import { APPLICATION_SYSTEMS } from "./job-signals";

const pageOf = (body: string) => new DOMParser().parseFromString(`<html><body>${body}</body></html>`, "text/html");

describe("what a job's page states about its employer, for About company (2026-12-10)", () => {
  const posting = (employer: object | string, more: object = {}) => `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting",
    title: "QA Engineer", description: "<p>Test the payments API.</p>", hiringOrganization: employer, ...more })}</script>`;
  const url = "https://jobs.acme.com/jobs/123456";

  it("takes the employer's website, about, industry, size and headquarters from the posting's structured data", () => {
    const page = readJob(pageOf(posting({ name: "Acme", sameAs: ["https://www.linkedin.com/company/acme", "https://www.acme.com"],
      description: "<p>Acme builds payment systems for banks &amp; credit unions across North America.</p>",
      numberOfEmployees: { "@type": "QuantitativeValue", minValue: 1001, maxValue: 5000 },
      address: { addressLocality: "Austin", addressRegion: "TX", addressCountry: { name: "United States" } } }, { industry: "Financial services" })), url);
    expect(page.companyProfile).toEqual({ website: "https://www.acme.com/", about: "Acme builds payment systems for banks & credit unions across North America.",
      industry: "Financial services", size: "1,001–5,000 employees", headquarters: "Austin, TX, United States" });
  });

  it("takes facts from the page's record of the same employer, never another organization's (the board's own)", () => {
    const records = `<script type="application/ld+json">${JSON.stringify([
      { "@type": "Organization", name: "JobBoard", url: "https://jobboard.example", description: "The board that lists ten thousand jobs a day." },
      { "@type": "Corporation", name: "Acme", url: "https://acme.example", numberOfEmployees: 250 },
    ])}</script>`;
    expect(readJob(pageOf(posting({ name: "Acme" }) + records), url).companyProfile).toEqual({ website: "https://acme.example/", size: "250 employees" });
  });

  it("states nothing the page doesn't: no structured facts, no profile; a profile link on another site isn't the website", () => {
    expect(readJob(pageOf(posting({ name: "Acme", sameAs: "https://www.linkedin.com/company/acme", description: "Short." })), url))
      .not.toHaveProperty("companyProfile");
    expect(readJob(pageOf(posting("Acme")), url)).not.toHaveProperty("companyProfile");
  });
});

describe("job pages BenchQ has no rule for (2026-12-10)", () => {
  const drawn = Element.prototype.getClientRects;
  beforeAll(() => { Element.prototype.getClientRects = function getClientRects() { return [{}] as unknown as DOMRectList; }; });
  afterAll(() => { Element.prototype.getClientRects = drawn; });
  const described = (heading: string, more = "") => `<main><h1>${heading}</h1><p>Location: Hyderabad</p><p>Experience: 3-5 years</p>
    <h3>Responsibilities</h3><p>${"Design and ship features across the product with the team. ".repeat(6)}</p>
    <h3>Requirements</h3><p>${"Five years of experience with design systems and research. ".repeat(6)}</p>${more}</main>`;
  const form = "<form><input type='file'><input placeholder='Full name'><input type='email'><button>Submit</button></form>";

  it("knows Tanla's /job-info/ page, whose application form is on the job's own page, at its link and at #apply", () => {
    expect(isJobLink("https://www.tanla.com/job-info/sr-uxdesigner")).toBe(true);
    for (const url of ["https://www.tanla.com/job-info/sr-uxdesigner", "https://www.tanla.com/job-info/sr-uxdesigner#apply"]) {
      expect(readJob(pageOf(described("Sr UX Designer", form)), url)).toMatchObject({ isJobPage: true, title: "Sr UX Designer" });
    }
  });

  it("knows a board's job by its sections asked as questions, under a slug that ends in the job's code", () => {
    const page = pageOf(`<main><h1>Team Lead – Software Engineer, Ruby at Jobvite</h1><p>Remote, United States</p><h3>Job Description</h3>
      <h3>What Will You Do:</h3><p>${"Lead a team that designs and ships the hiring product. ".repeat(6)}</p>
      <h3>What Will You Bring:</h3><p>${"Eight years of experience building web applications. ".repeat(6)}</p></main>`);
    expect(readJob(page, "https://standardresume.co/remote-job/team-lead-software-engineer-ruby-jobvite-820716").isJobPage).toBe(true);
  });

  it("doesn't take a guide to writing a job description, with the sections but no job's link, for a job", () => {
    const guide = pageOf(described("Software Engineer job description", "<h3>Qualifications</h3><p>A degree in computer science.</p>"));
    expect(readJob(guide, "https://www.example.com/hire/job-description/software-engineer").isJobPage).toBe(false);
  });

  it("doesn't take a list with an Apply on each card for one job, unless its link names the job it shows", () => {
    const cards = Array.from({ length: 10 }, (_, i) => `<article><a href="/jobs/view/${1000 + i}">Desktop Engineer ${i}</a><button>Apply</button></article>`);
    const list = () => pageOf(`<main><h1>236 results for Desktop Engineer jobs</h1>${cards.join("")}<p>${"Find your next role here. ".repeat(40)}</p></main>`);
    expect(readJob(list(), "https://www.example.com/us/en/jobs/all/desktop-engineer").isJobPage).toBe(false);
    expect(readJob(list(), "https://www.example.com/jobs/search?currentJobId=4242").isJobPage).toBe(true);
  });

  it("knows a careers page that shows its job in a Greenhouse frame, and not one that shows its board's list", () => {
    const app = "https://job-boards.greenhouse.io/embed/job_app?for=okta&token=7992071";
    const framed = pageOf(`<main><h1>Careers at Okta</h1><iframe src="${app}"></iframe></main>`);
    expect(readJob(framed, "https://www.okta.com/company/careers/job-listing/?gh_jid=7992071")).toMatchObject({ isJobPage: true, jobFrame: app });
    const board = pageOf(`<main><h1>Careers at Okta</h1><iframe src="https://job-boards.greenhouse.io/embed/job_board?for=okta"></iframe></main>`);
    expect(readJob(board, "https://www.okta.com/company/careers/").isJobPage).toBe(false);
  });

  it("reads frames only of the application systems BenchQ may read without asking (hosts.json)", () => {
    const hosts = JSON.parse(readFileSync(join(__dirname, "../../hosts.json"), "utf8")) as { applicationSystems: string[] };
    expect(APPLICATION_SYSTEMS).toEqual(hosts.applicationSystems);
  });

  it("reads any page as a job's when the BDE says it is one", () => {
    expect(readJob(pageOf("<main><h1>Open roles</h1><p>Write to us.</p></main>"), "https://acme.com/team", true).isJobPage).toBe(true);
  });
});

describe("a page that isn't a job's (2026-12-10)", () => {
  it("says whether it holds a form: three fields or more that are shown", () => {
    const shown = Element.prototype.getClientRects;
    Element.prototype.getClientRects = function getClientRects() { return [{}] as unknown as DOMRectList; };
    try {
      const form = pageOf("<h2>Connect to join our team</h2><form><input placeholder='Full Name'><input type='email'><input type='tel'><button>Submit</button></form>");
      expect(readJob(form, "https://www.tanla.com/job-info/sr-uxdesigner")).toMatchObject({ isJobPage: false, hasForm: true });
      expect(readJob(pageOf("<form><input type='search'><input type='checkbox'></form>"), "https://acme.com/").hasForm).toBe(false);
    } finally {
      Element.prototype.getClientRects = shown;
    }
  });
});

describe("a job that's over (isExpiredPosting, 2026-12-08)", () => {
  it.each([
    "<main><h1>QA Engineer</h1><p>No longer accepting applications</p></main>",
    "<div class='flash'>The job you are looking for is no longer open.</div>",
    "<h2>This job has expired on Indeed</h2>",
    "<p>Sorry, this position has been filled.</p>",
    "<p>Applications have closed</p>",
    "<main><h1>Job not found</h1><p>The job you requested was not found.</p><a href='/'>View all open positions</a></main>",
    "<p>Job no longer available</p>",
    "<p>This job ad has expired</p>",
  ])("says so for %s", (html) => {
    expect(isExpiredPosting(pageOf(html))).toBe(true);
  });

  it("takes Greenhouse's redirect of a closed job back to its board as over", () => {
    expect(isClosedRedirect("https://job-boards.greenhouse.io/gitlab?error=true")).toBe(true);
    expect(isClosedRedirect("https://boards.greenhouse.io/acme?error=true")).toBe(true);
    expect(isClosedRedirect("https://job-boards.greenhouse.io/gitlab")).toBe(false);
    expect(isClosedRedirect("https://jobs.example.test/acme?error=true")).toBe(false);
  });

  it.each([
    "<main><h1>Recruiter</h1><ul><li>Ensure job postings are no longer active after the closing date</li></ul></main>",
    "<p>Applications close on Friday.</p>",
    "<p>This role is no longer remote.</p>",
    "<p>No jobs found</p>",
    "<p>Jobs not found? Try another search.</p>",
    "<main><h1>QA Engineer</h1><button>Apply</button></main>",
  ])("not for %s", (html) => {
    expect(isExpiredPosting(pageOf(html))).toBe(false);
  });
});

describe("telling a job's page", () => {
  it("knows a job's link from other links", () => {
    for (const url of ["https://boards.greenhouse.io/acme/jobs/123", "https://jobs.lever.co/acme/5f1c", "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Atlanta/QA_R1",
      "https://www.indeed.com/viewjob?jk=abc", "https://www.linkedin.com/jobs/view/123/", "https://acme.breezy.hr/p/qa-engineer"]) expect(isJobLink(url), url).toBe(true);
    for (const url of ["https://www.google.com/search?q=qa+jobs", "https://news.example.com/2026/11/story", "https://acme.com/about/"]) expect(isJobLink(url), url).toBe(false);
  });

  it("never takes a careers home or a list of jobs for one job's page", () => {
    for (const url of ["https://careers.acme.com/", "https://careers.acme.com/en", "https://acme.com/careers", "https://acme.com/en/jobs/",
      "https://jobs.lever.co/acme", "https://acme.com/careers/search?q=qa", "https://www.amazon.jobs/en/", "https://acme.com/jobs/page/2",
      "https://careers-acme.icims.com/jobs/search?ss=1"]) expect(isJobLink(url), url).toBe(false);
    for (const url of ["https://careers.acme.com/", "https://acme.com/careers", "https://acme.com/en/jobs/", "https://acme.com/careers/search?q=qa"]) {
      expect(isJobListLink(url), url).toBe(true);
    }
    // A list that names its open job shows that job; a job's own link stays one, whatever words it holds.
    for (const url of ["https://www.linkedin.com/jobs/search/?currentJobId=3912345678", "https://careers-acme.icims.com/jobs/1234/qa-engineer/job",
      "https://www.google.com/about/careers/applications/jobs/results/123-qa-engineer", "https://research.acme.com/careers/research-scientist"]) {
      expect(isJobLink(url), url).toBe(true);
      expect(isJobListLink(url), url).toBe(false);
    }
    expect(readJob(pageOf("<h1>Join us</h1><main>Our teams.</main><a href='/apply'>Apply now</a>"), "https://careers.acme.com/").isJobPage).toBe(false);
    const two = `<script type="application/ld+json">[{"@type":"JobPosting","title":"QA Engineer"},{"@type":"JobPosting","title":"SRE"}]</script>`;
    expect(readJob(pageOf(two), "https://acme.com/jobs/qa").isJobPage).toBe(false);
    const one = `<script type="application/ld+json">{"@type":"JobPosting","title":"QA Engineer","hiringOrganization":"Acme"}</script>`;
    expect(readJob(pageOf(one), "https://acme.com/careers").isJobPage).toBe(false);
  });

  it("uses the visible role on a region-restricted Adzuna listing", () => {
    const doc = pageOf("<main><h1>View Job</h1><p>Sorry, this job is not available in your region</p><p>Position: Salesforce Developer</p></main>");
    doc.title = "View Job | Adzuna";
    expect(readJob(doc, "https://www.adzuna.com/details/5961900552")).toMatchObject({ isJobPage: true, title: "Salesforce Developer" });
  });

  it("uses the role above Apply even when the metadata repeats View Job", () => {
    const doc = pageOf('<script type="application/ld+json">{"@type":"JobPosting","title":"View Job"}</script><main><p>Salesforce Developer</p><button>Apply</button><h2>Overview:</h2></main>');
    doc.title = "View Job";
    expect(readJob(doc, "https://example.org/jobs/12407").title).toBe("Salesforce Developer");
  });

  it.each(["QA Engineer", "QA Engineer | View Job"])("prefers the line the tab title %s confirms over the line above Apply", (tabTitle) => {
    const doc = pageOf("<main><div>QA Engineer</div><div>Remote</div><button>Apply</button></main>");
    doc.title = tabTitle;
    expect(readJob(doc, "https://acme.com/jobs/42").title).toBe("QA Engineer");
  });

  it("takes the role above SmartRecruiters' I'm interested", () => {
    const doc = pageOf("<main><div>QA Engineer</div><button>I'm interested</button><p>Test the API.</p></main>");
    doc.title = "Acme";
    expect(readJob(doc, "https://jobs.smartrecruiters.com/Acme/743999-qa-engineer").title).toBe("QA Engineer");
  });

  it.each([
    ["the page's h1 over a section heading", "<h1>QA Engineer</h1><main><h2>Responsibilities</h2><p>Test the API.</p></main><button>Apply</button>", "QA Engineer"],
    ["the role heading over a site-name h1", "<h1>Acme</h1><main><h2>QA Engineer</h2><p>Test the API.</p></main><button>Apply</button>", "QA Engineer"],
  ])("takes %s", (_name, body, title) => {
    expect(readJob(pageOf(body), "https://acme.com/jobs/42").title).toBe(title);
  });

  it("finds a role above Apply on a custom portal URL with a branded tab title", () => {
    const doc = pageOf("<main><div>Salesforce Developer</div><button>Apply</button><p>Location: Mount Laurel, NJ</p><p>Job Id: PDT - 12407</p></main>");
    doc.title = "Purpledrive recruiting portal";
    expect(readJob(doc, "https://purpledrive.oorwin.com/public/open/12407")).toMatchObject({ isJobPage: true, title: "Salesforce Developer" });
  });

  it("sets aside JobPosting data an app kept from the job it showed before, and reads this one's", () => {
    const stale = `<script type="application/ld+json">{"@type":"JobPosting","title":"Old Role","url":"https://jobs.acme.com/jobs/111111","hiringOrganization":"Acme","description":"<p>Old.</p>"}</script>`;
    const body = "<main><h1>QA Engineer</h1><p>Test the payments API end to end, every day.</p><button>Apply now</button></main>";
    const doc = new DOMParser().parseFromString(`<html><head>${stale}</head><body>${body}</body></html>`, "text/html");
    expect(readJob(doc, "https://jobs.acme.com/jobs/222222")).toMatchObject({ isJobPage: true, title: "QA Engineer" });
    expect(readJob(doc, "https://jobs.acme.com/jobs/111111")).toMatchObject({ isJobPage: true, title: "Old Role" });
  });

  it("is a job's page when it publishes JobPosting data", () => {
    const doc = pageOf(`<script type="application/ld+json">{"@type":"JobPosting","title":"QA Engineer","hiringOrganization":{"name":"Acme"},"description":"<p>Test.</p>"}</script>`);
    expect(readJob(doc, "https://acme.com/anything")).toMatchObject({ isJobPage: true, title: "QA Engineer", company: "Acme" });
  });

  it("is a job's page on a job's link with an Apply button, and not on another link", () => {
    const body = "<h1>QA Engineer</h1><main>Test the API.</main><button>Apply now</button>";
    expect(readJob(pageOf(body), "https://acme.com/careers/qa-engineer/")).toMatchObject({ isJobPage: true, title: "QA Engineer", company: "" });
    expect(readJob(pageOf(body), "https://news.example.com/story")).toMatchObject({ isJobPage: false, title: "", description: "" });
    expect(readJob(pageOf("<h1>QA Engineer</h1><main>Test the API.</main>"), "https://acme.com/careers/qa-engineer/").isJobPage).toBe(false);
  });

  it("reads the company from the page's title when the page doesn't name it, never a job site's own name", () => {
    const greenhouse = new DOMParser().parseFromString(`<html><head><title>Job Application for QA Engineer at Robinhood</title>`
      + `<meta property="og:site_name" content="Greenhouse"></head><body><h1>QA Engineer</h1><main>Test.</main><button>Apply</button></body></html>`, "text/html");
    expect(readJob(greenhouse, "https://job-boards.greenhouse.io/robinhood/jobs/1").company).toBe("Robinhood");
    const lever = new DOMParser().parseFromString(`<html><head><title>Zoox - Test Engineer</title></head><body><h1>Test Engineer</h1>`
      + `<main>Test.</main><a href="#">Apply for this job</a></body></html>`, "text/html");
    expect(readJob(lever, "https://jobs.lever.co/zoox/abc").company).toBe("Zoox");
  });

  it("reads the codes a page gives its job and the links it gives itself", () => {
    const doc = new DOMParser().parseFromString(`<html><head><link rel="canonical" href="https://careers.acme.com/jobs/8329677">`
      + `<script type="application/ld+json">{"@type":"JobPosting","title":"QA Engineer","hiringOrganization":"Acme",`
      + `"description":"<p>Test.</p>","identifier":{"@type":"PropertyValue","value":"JR-2041"}}</script></head>`
      + `<body><main>Test the API. Req ID: R123456</main></body></html>`, "text/html");
    expect(readJob(doc, "https://acme.com/x")).toMatchObject({ ids: ["jr-2041", "r123456"], links: ["https://careers.acme.com/jobs/8329677"] });
  });

  const detail = '<main><h1>Candidate Center</h1><article><h2>Salesforce Developer II</h2><button>Apply</button>'
    + '<p>Job Id: PDT - 12407</p><p>Location: Mount Laurel, NJ</p><p>Build Salesforce apps.</p>'
    + '<aside><h2>Related jobs</h2><p>Position: Payroll Manager</p><p>Job Id: PDT-99887</p></aside></article></main>';
  const portal = "https://portal.example.org/jobs/12407";
  const ld = (...jobs: object[]) => `<script type="application/ld+json">${JSON.stringify(jobs.map(job => ({ "@type": "JobPosting", ...job })))}</script>`;

  it("captures the actual JD, employer, date and posting link without web form and board content", () => {
    const markup = '<link rel="canonical" href="/jobs/12407"><main><h1>Salesforce Developer</h1><p>Employer:</p><p>Acme</p>'
      + '<div data-testid="job-description"><p>Build Apex integrations.</p><ul><li>Maintain Salesforce APIs.</li></ul></div>'
      + '<p>Date posted: 2026-01-12</p><p>Estimated salary: $172,226 per year</p><form>Enter your email</form><button>Apply</button></main>';
    const job = readJob(pageOf(markup), portal + "?utm_source=board");
    expect(job).toMatchObject({ title: "Salesforce Developer", company: "Acme", postedAt: "2026-01-12", postingUrl: portal,
      description: "Build Apex integrations.\nMaintain Salesforce APIs." });
    expect(job.salaryMin).toBeUndefined();
    const other = markup.replace('href="/jobs/12407"', 'href="/jobs/99999"');
    expect(readJob(pageOf(other), portal).postingUrl).toBeUndefined();
    expect(readJob(pageOf(markup), portal + "?job=another").postingUrl).toBeUndefined();
  });

  it("retains the remote eligibility country as well as the stated work location", () => {
    const doc = pageOf(ld({ title: "Engineer", jobLocationType: "TELECOMMUTE",
      applicantLocationRequirements: { name: "Canada" }, jobLocation: { address: { addressLocality: "Toronto", addressRegion: "ON", addressCountry: "CA" } } }));
    expect(readJob(doc, portal).location).toBe("Toronto, ON, CA · Remote (Canada)");
  });

  it("keeps the visited job URL when a canonical adds another job or tenant selector", () => {
    for (const suffix of ["?job=other", "?tenant=other", "#/jobs/other"]) {
      const doc = pageOf('<link rel="canonical" href="/jobs/12407' + suffix + '">' + detail);
      expect(readJob(doc, portal + "?utm_source=board").postingUrl).toBeUndefined();
    }
  });

  it("resolves the selected posting's employer and image references from the document graph", () => {
    const graph = [
      { "@type": "Organization", "@id": "#board", name: "Unrelated Board", logo: "/board.png" },
      { "@type": "https://schema.org/JobPosting", title: "Engineer", hiringOrganization: { "@id": portal + "#hiring" } },
      { "@type": "Organization", "@id": "#hiring", name: "Northwind", logo: { "@id": "#emblem" } },
      { "@type": "ImageObject", "@id": "#emblem", contentUrl: "/images/northwind.png" },
    ];
    const doc = pageOf('<script type="application/ld+json">' + JSON.stringify({ "@graph": graph }) + '</script>');
    expect(readJob(doc, portal)).toMatchObject({ title: "Engineer", company: "Northwind", logoUrl: "https://portal.example.org/images/northwind.png" });
  });

  it("reads a posted microdata salary without merging it with a different visible range", () => {
    const doc = pageOf('<main itemscope itemtype="https://schema.org/JobPosting"><h1>Engineer</h1><button>Apply</button>'
      + '<div itemprop="baseSalary"><meta itemprop="currency" content="CAD"><div itemprop="value" itemscope>'
      + '<meta itemprop="maxValue" content="85"><meta itemprop="unitText" content="HOUR"></div></div>'
      + '<p>Salary: USD 40000–60000 per year</p></main>');
    const job = readJob(doc, portal);
    expect(job).toMatchObject({ salaryMax: 85, salaryCurrency: "CAD", salaryPeriod: "hour" });
    expect(job.salaryMin).toBeUndefined();
  });

  it("uses the listing's full visible description when structured data contains only its opening words", () => {
    const doc = pageOf(ld({ title: "Engineer", description: "<p>Build Apex integrations…</p>" })
      + '<main><div itemprop="description"><p>Build Apex integrations for customer accounts.</p><p>Maintain Salesforce APIs.</p></div></main>');
    expect(readJob(doc, portal).description).toBe("Build Apex integrations for customer accounts.\nMaintain Salesforce APIs.");
  });

  it("reads only the active detail panel, including its spaced requisition", () => {
    const page = readJob(pageOf(detail), portal);
    expect(page).toMatchObject({ title: "Salesforce Developer II", company: "", ids: ["pdt-12407"] });
    expect(page.description).not.toContain("Payroll");
  });

  it("reads the active employer's logo and one-sided salary without mixing in related jobs", () => {
    const data = ld({ title: "Other role", identifier: "OLD-9876", hiringOrganization: { name: "Other", logo: "/other.png" } },
      { title: "Salesforce Developer II", identifier: "PDT-12407", hiringOrganization: { name: "Acme", logo: { contentUrl: "/logos/acme.png" } },
        baseSalary: { currency: "USD", value: { minValue: 65000, unitText: "YEAR" } } });
    const job = readJob(pageOf(data + detail), portal);
    expect(job).toMatchObject({ logoUrl: "https://portal.example.org/logos/acme.png", company: "Acme", salaryMin: 65000 });
    expect(job.salaryMax).toBeUndefined();
  });

  it("uses a visibly named employer logo and ignores unsafe URLs and board branding", () => {
    const card = (src: string) => pageOf(`<main><h1>Engineer</h1><p>Company: Acme</p><button>Apply</button>
      <img alt="Greenhouse logo" src="/board.png"><img alt="Acme logo" src="${src}"></main>`);
    expect(readJob(card("/acme.svg"), portal).logoUrl).toBe("https://portal.example.org/acme.svg");
    expect(readJob(card("data:text/plain,logo"), portal).logoUrl).toBeUndefined();
  });

  it.each(["Requisition ID: PDT - 12407", "PDT-12407", "Requisition Number", "12407", "JR000012407"])(
    "rejects %s as the role even when the heading, tab and structured title agree", bad => {
      const doc = pageOf(ld({ title: bad, identifier: "PDT-12407" }) +
        `<main><h1>${bad}</h1><button>Apply</button><h2>Salesforce Developer</h2><p>Requisition ID: PDT - 12407</p></main>`);
      doc.title = bad;
      expect(readJob(doc, portal)).toMatchObject({ title: "Salesforce Developer", requisitionId: "PDT-12407" });
    });
  it("leaves the role empty when only the requisition is published", () => {
    const doc = pageOf(ld({ title: "ABCD-EFGH", identifier: "ABCD-EFGH" }) + "<main><h1>ABCD-EFGH</h1><button>Apply</button></main>");
    expect(readJob(doc, portal)).toMatchObject({ isJobPage: true, title: "" });
  });
  it("uses the one structured posting matching the visible requisition and discards stale data", () => {
    const old = { title: "Payroll Manager", identifier: "PDT-99887", hiringOrganization: "Old employer" };
    const active = { title: "Salesforce Developer II", identifier: "PDT-12407", hiringOrganization: "Current employer" };
    expect(readJob(pageOf(ld(old) + detail), portal)).toMatchObject({ title: active.title, company: "" });
    expect(readJob(pageOf(ld(old, active) + detail), portal)).toMatchObject({ title: active.title, company: active.hiringOrganization });
  });

  it("recognizes an unavailable posting with its own role, requisition and location on an unfamiliar site", () => {
    const closed = '<main><h1>Systems Engineer</h1><p>Job ID: R12345</p><p>Location: Remote</p><p>Applications have closed.</p></main>';
    expect(readJob(pageOf(closed), "https://example.org/op/12345")).toMatchObject({ isJobPage: true, title: "Systems Engineer" });
    expect(readJob(pageOf("<main><h1>Membership</h1>Applications have closed.</main>"), "https://example.org/members").isJobPage).toBe(false);
  });
});

it("reads Keka's company from its own About heading and the location beside its icon (Quin Design, 2026-12-11)", () => {
  const keka = (about: string) => pageOf(`<div><h1>Senior UI / UX Designer</h1>
    <div><div><span class="icon ki-user-tie"></span><span>5-7 Years</span></div><div><span class="icon ki-location"></span><span>Hyderabad</span></div></div></div>
    <div><strong>Lead/Senior UI/UX Designer</strong></div><div><strong>${about}</strong></div>
    <p>Quin is a pioneer in Smart Helmet Technology. We need a designer to own research, wireframes and prototypes across our apps and website.</p>
    <button>Apply Now</button>`);
  expect(readJob(keka("About Quin Design;"), "https://quintessential.keka.com/careers/jobdetails/79511"))
    .toMatchObject({ company: "Quin Design", location: "Hyderabad" });
  // An About heading about something else leaves the company to the address.
  expect(readJob(keka("About The Role"), "https://quintessential.keka.com/careers/jobdetails/79511").company).toBe("Quintessential");
});


describe("gone and closed jobs the check missed, from 214 saved job pages (2026-12-12)", () => {
  const jobUrl = "https://www.paycomonline.net/v4/ats/web.php/portal/abc/jobs/5";
  it.each([
    "We Couldn't Find This Job",
    "We're sorry, that job does not exist or is not currently active.",
    "Sorry, the job you're looking for is not available",
    "Hiring for this position has been put on hold at this time.",
  ])("reads %s as over", (notice) => {
    expect(readJob(pageOf(`<header>Careers</header><p>${notice}</p>`), jobUrl).isExpired).toBe(true);
  });

  it("keeps a job whose description says the role isn't available somewhere", () => {
    expect(isExpiredPosting(pageOf("<p>This role is not available to candidates outside the US.</p>"))).toBe(false);
  });

  it("reads Workday's missing page on a job's address, and not on any other page", () => {
    const html = "<h1>ICF Jobs</h1><p>The page you are looking for doesn't exist.</p><a href='/search'>Search for Jobs</a>";
    expect(readJob(pageOf(html), "https://icf.wd5.myworkdayjobs.com/ICFExternal_Career_Site/job/Reston-VA/Salesforce-Developer_R1").isExpired).toBe(true);
    expect(readJob(pageOf(html), "https://www.example.com/about-us").isExpired).toBeUndefined();
  });

  it("reads a 404 or page-not-found heading on a job's address, in other languages too", () => {
    expect(readJob(pageOf("<h1>404 Not Found</h1>"), "https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=1&jobId=2").isExpired).toBe(true);
    expect(readJob(pageOf("<h1>لم يتم العثور على الصفحة</h1>"), "https://www.linkedin.com/jobs/view/4499810201/").isExpired).toBe(true);
    expect(readJob(pageOf("<h1>404 Not Found</h1>"), "https://www.example.com/blog/post").isExpired).toBeUndefined();
  });

  it("reads a page whose heading is the notice, whatever its address", () => {
    const html = "<h1>This link is no longer active</h1><p>This job posting is no longer available</p>";
    expect(readJob(pageOf(html), "https://freehire.me/api/v1/go/java-developer-aws-consultant").isExpired).toBe(true);
  });

  it("reads addresses that say the job wasn't found", () => {
    expect(isClosedRedirect("https://recruiting.paylocity.com/Recruiting/Jobs/JobNotFound")).toBe(true);
    expect(isClosedRedirect("https://careers-markon.icims.com/jobs/search?ss=1&notFound=1")).toBe(true);
    expect(isClosedRedirect("https://careers-markon.icims.com/jobs/search?ss=1")).toBe(false);
  });
});

describe("titles and employers on staffing and payroll sites (2026-12-12)", () => {
  const body = `<h3>Job Description</h3><p>${"Build and support Salesforce apps for clients. ".repeat(20)}</p><h3>Requirements</h3><p>Apex, LWC.</p>`;

  it("skips Share between the title and Apply, and takes the employer the address names (Oorwin)", () => {
    const html = `<div>Purple Drive</div><div>Phone: +1 000 000 0000</div><div>Salesforce Developer</div><button>Share</button><a href="#apply">Apply</a>${body}`;
    const job = readJob(pageOf(html), "https://purpledrive.oorwin.com/careers/index.html#/job/details/e6fb360f", true);
    expect(job.title).toBe("Salesforce Developer");
    expect(job.company).toBe("Purple Drive");
  });

  it("skips Show All Jobs, and takes UKG Ready's heading as the employer", () => {
    const html = `<nav><h1>TEACHERS FEDERAL CREDIT UNION</h1><a href="/login">Log in</a></nav><div>Salesforce Developer</div><div><a href="/jobs">Show All Jobs</a></div><div><a href="#apply">Apply</a></div>${body}`;
    const job = readJob(pageOf(html), "https://prd01-hcm01.prd.mykronos.com/ta/6078376.careers?ShowJob=2097423875", true);
    expect(job.title).toBe("Salesforce Developer");
    expect(job.company).toBe("TEACHERS FEDERAL CREDIT UNION");
  });

  it("takes the employer from ADP's and careers-page.com's address when the page doesn't name it", () => {
    const html = `<div>IT Field Support Specialist</div><a href="#apply">Apply</a>${body}`;
    expect(readJob(pageOf(html), "https://myjobs.adp.com/popeyes/cx/job-details?reqId=5001223752806", true).company).toBe("Popeyes");
    expect(readJob(pageOf(html), "https://www.careers-page.com/rapinno-tech-inc/job/L93Y358Y", true).company).toBe("Rapinno Tech Inc");
  });
});

describe("a job alert button is never the job's title (Samsara, 2026-12-13)", () => {
  const body = `<h3>About the role</h3><p>${"Build fleet software for customers. ".repeat(20)}</p><h3>Requirements</h3><p>Go, Kafka.</p>`;
  it("skips Create alert before Apply", () => {
    const html = `<div>Software Engineer II</div><div><button>Create alert</button></div><div><a href="#apply">Apply</a></div>${body}`;
    const job = readJob(pageOf(html), "https://www.samsara.com/company/careers/roles/8393354?gh_jid=8393354", true);
    expect(job.title).toBe("Software Engineer II");
  });
});

describe("an application heading is never the job's title (SoFi, 2026-12-14)", () => {
  it("skips Apply for this job and takes the role's own heading", () => {
    const body = `<h3>About the role</h3><p>${"Build lending platforms for members. ".repeat(20)}</p><h3>Requirements</h3><p>Java, AWS.</p>`;
    const html = `<h1>Apply for this job</h1><h2>Senior Software Engineer, Lending</h2><div><a href="#apply">Apply</a></div>${body}`;
    expect(readJob(pageOf(html), "https://job-boards.greenhouse.io/sofi/jobs/7000000", true).title).not.toBe("Apply for this job");
  });
});
