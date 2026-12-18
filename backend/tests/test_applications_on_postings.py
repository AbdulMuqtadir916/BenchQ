"""Applications on `job_postings`, and adding a job for a candidate (the add-job plan, decided 2026-11-11; docs/02
§6.y): a job the BDE adds becomes one of the candidate's postings, in a batch of its own, and a Saved application at
once; the same job again is the one they have; an application reads its job from its posting, in the JSON it always
had; the hand log with no candidate is retired."""
import pytest

from backend.applications.postings import company_profile, job_hash, posting_job, read_content
from backend.job_search import limits
from backend.models.db import Application
from backend.models.job_search import JobPosting, ScrapeJob
from backend.tests.test_candidates_api import _create, world  # noqa: F401  (the fixture)

JOB = {"source": "extension", "title": "Senior QA Engineer", "company": "Acme Bank",
       "description": "<h2>About</h2><p>Test the payments API &amp; more.</p><script>x()</script>",
       "url": "https://boards.example.test/acme/123", "location": "Atlanta, GA"}


def _candidate(client, world, bde="adnan", manager="fatima"):
    r = _create(client, world, bde=bde, manager=manager)
    assert r.status_code == 201, r.text
    return r.json()


def _add(client, world, candidate, job=None, who="adnan"):
    return client.post("/api/applications", json={"candidate_id": candidate["id"], "job": job or JOB},
                       headers=world["as"][who])


# ── Reading a posting ───────────────────────────────────────────────────────

def test_a_posting_reads_the_one_way_whatever_wrote_it():
    added = read_content("extension", JOB)
    assert (added.title, added.company, added.url, added.location) == (
        "Senior QA Engineer", "Acme Bank", "https://boards.example.test/acme/123", "Atlanta, GA")
    assert added.description == "About\nTest the payments API & more."        # the employer's HTML as plain text
    legacy = read_content("legacy", {"title": "Java Developer", "company": "Acme", "url": "javascript:alert(1)",
                                     "posted_at": "2026-10-01T00:00:00+00:00", "old_job_id": "x",
                                     "salary_min": 120000, "salary_max": "lots"})
    assert (legacy.title, legacy.url, legacy.posted_at) == ("Java Developer", None, "2026-10-01T00:00:00+00:00")
    assert (legacy.salary_min, legacy.salary_max) == (120000, None)          # a moved job's pay, when it's a number
    # An added job's pay, as the add route validated it (2026-11-12): read when it's a number, never when it isn't.
    assert read_content("manual", {"title": "QA", "salary_min": 1}).salary_min == 1
    assert read_content("extension", {"title": "QA", "salary_min": "lots", "salary_period": "fortnight"}).salary_min is None
    assert posting_job(None).title == "" and read_content("manual", None).title == ""
    assert job_hash("Acme", "QA  Lead", "Text") == job_hash(" acme", "qa lead", "text ")
    assert job_hash("Acme", "QA Lead", "Text") != job_hash("Acme", "QA Lead", "Other text")


def test_a_moved_job_reads_on_the_job_screens_and_for_tailoring():
    """The PR 129 review, finding 6: the job screens and tailoring read a posting by `providers.reader_for`, which had
    no reader for `legacy`, so a moved job read blank and tailoring refused it for having no description."""
    from backend.job_search import providers
    from backend.resume_tailor.runs import posting_text
    content = {"title": "Java Developer", "company": "Acme", "description": "Build services.",
               "url": "https://acme.example.test/jobs/1", "location": "Dallas, TX", "old_job_id": "x"}
    fields = providers.reader_for("legacy").read(content)
    assert (fields.title, fields.company, fields.description, fields.apply_url, fields.location) == (
        "Java Developer", "Acme", "Build services.", "https://acme.example.test/jobs/1", "Dallas, TX")
    assert posting_text(JobPosting(source="legacy", content=content)) == ("Build services.", "Java Developer")


# ── Adding a job ────────────────────────────────────────────────────────────

def test_an_added_job_is_a_posting_in_its_own_batch_and_a_saved_application(anonymous_client, test_db, world):
    candidate = _candidate(anonymous_client, world)
    r = _add(anonymous_client, world, candidate)
    assert r.status_code == 201, r.text
    body = r.json()
    assert (body["status"], body["title"], body["company"], body["url"], body["source"]) == (
        "saved", "Senior QA Engineer", "Acme Bank", "https://boards.example.test/acme/123", "extension")
    assert (body["job_created"], body["application_created"], body["applied_at"]) == (True, True, None)
    posting = test_db.query(JobPosting).filter(JobPosting.candidate_id == candidate["id"]).one()
    assert str(posting.id) == body["job_id"] and posting.source == "extension"
    assert posting.content["description"].startswith("<h2>")                  # kept as sent; read as plain text
    batch = test_db.query(ScrapeJob).filter(ScrapeJob.batch_id == posting.batch_id).one()
    assert (batch.kind, batch.state, batch.meta) == ("capture", "success", {"request": {"source": "extension"}})
    # Run by the BDE who added it, finished at once, as job search's own capture writes one.
    assert (batch.user_id, batch.finished_at is not None) == (world["people"]["adnan"].id, True)
    assert posting.first_source == "extension"
    # The timeline names who saved it (2026-12-11: it read "Team member").
    app = test_db.query(Application).filter(Application.candidate_id == candidate["id"]).one()
    assert app.status_transitions[0]["actor_user_id"] == str(world["people"]["adnan"].id)


def test_the_same_job_again_is_the_one_the_candidate_has(anonymous_client, test_db, world):
    candidate = _candidate(anonymous_client, world)
    first = _add(anonymous_client, world, candidate).json()
    again = _add(anonymous_client, world, candidate, {**JOB, "title": " senior qa  ENGINEER", "location": None})
    assert again.status_code == 200, again.text
    assert (again.json()["id"], again.json()["job_created"], again.json()["application_created"]) == (
        first["id"], False, False)
    assert test_db.query(JobPosting).count() == 1 and test_db.query(ScrapeJob).count() == 1


def test_an_added_job_counts_against_the_bdes_daily_captures_and_the_same_job_again_never_does(
        anonymous_client, test_db, world, monkeypatch):
    """The PR 129 review, finding 5: Add job skipped the capture route's daily cap, so a BDE at the cap kept adding."""
    candidate = _candidate(anonymous_client, world)
    first = _add(anonymous_client, world, candidate).json()
    monkeypatch.setattr(limits, "CAPTURES_PER_BDE_PER_DAY", 1)
    other = _add(anonymous_client, world, candidate, {**JOB, "title": "Data Engineer", "url": "https://boards.example.test/acme/456"})
    assert other.status_code == 429 and "jobs today" in other.json()["detail"], other.text
    again = _add(anonymous_client, world, candidate)
    assert (again.status_code, again.json()["id"]) == (200, first["id"])
    assert test_db.query(JobPosting).count() == 1 and test_db.query(ScrapeJob).count() == 1


def test_the_same_link_and_title_with_other_text_is_the_job_the_candidate_has(anonymous_client, test_db, world):
    candidate = _candidate(anonymous_client, world)
    first = _add(anonymous_client, world, candidate).json()
    again = _add(anonymous_client, world, candidate, {**JOB, "description": "<p>Reworded since.</p>", "url": f"{JOB['url']}/#apply"})
    assert (again.status_code, again.json()["id"], again.json()["job_created"]) == (200, first["id"], False)
    other = _add(anonymous_client, world, candidate, {**JOB, "title": "Staff QA Engineer", "description": "<p>Another role.</p>"})
    assert (other.status_code, other.json()["job_created"]) == (201, True)
    assert test_db.query(JobPosting).count() == 2


def test_the_same_role_at_the_same_company_is_the_job_they_have_at_any_link(anonymous_client, test_db, world):
    candidate = _candidate(anonymous_client, world)
    first = _add(anonymous_client, world, candidate).json()
    copy = {**JOB, "title": "senior QA engineer", "company": " acme  bank ", "url": "https://jobs.example.test/copy/9",
            "description": "<p>The same role, posted again elsewhere.</p>"}
    again = _add(anonymous_client, world, candidate, copy)
    assert (again.status_code, again.json()["id"], again.json()["job_created"]) == (200, first["id"], False)
    elsewhere = _add(anonymous_client, world, candidate, {**copy, "location": "Boston, MA"})
    assert (elsewhere.status_code, elsewhere.json()["job_created"]) == (201, True)


def test_the_same_job_code_in_another_link_is_the_job_they_have(anonymous_client, test_db, world):
    candidate = _candidate(anonymous_client, world)
    board = {**JOB, "url": "https://boards.greenhouse.io/acmebank/jobs/8329677"}
    first = _add(anonymous_client, world, candidate, board).json()
    careers = {**board, "url": "https://careers.acmebank.com/open-roles?gh_jid=8329677", "title": "QA Engineer (Payments)",
               "description": "<p>Our own page for the role.</p>"}
    again = _add(anonymous_client, world, candidate, careers)
    assert (again.status_code, again.json()["id"], again.json()["job_created"]) == (200, first["id"], False)
    other = _add(anonymous_client, world, candidate, {**careers, "url": "https://careers.acmebank.com/open-roles?gh_jid=1111111"})
    assert (other.status_code, other.json()["job_created"]) == (201, True)


def test_a_job_code_from_another_employer_or_another_requisition_is_another_job(anonymous_client, test_db, world):
    """CodeRabbit #129: two employers on Workday share the site, not their codes; two requisitions for one role at one
    employer are two jobs."""
    candidate = _candidate(anonymous_client, world)
    acme = {**JOB, "url": "https://acme.wd5.myworkdayjobs.com/External/job/Remote/QA-Engineer_R123456"}
    first = _add(anonymous_client, world, candidate, acme).json()
    globex = {**acme, "company": "Globex Corp", "url": "https://globex.wd1.myworkdayjobs.com/Careers/job/Remote/QA-Engineer_R123456"}
    assert _add(anonymous_client, world, candidate, globex).json()["job_created"] is True
    other = {**acme, "url": "https://acme.wd5.myworkdayjobs.com/External/job/Remote/QA-Engineer_R654321",
             "description": "<p>Another team.</p>"}
    again = _add(anonymous_client, world, candidate, other).json()
    assert again["job_created"] is True and again["id"] != first["id"]
    same = _add(anonymous_client, world, candidate, {**acme, "url": acme["url"] + "?source=LinkedIn"}).json()
    assert (same["id"], same["job_created"]) == (first["id"], False)


def test_an_added_job_keeps_what_its_page_stated_and_refuses_what_doesnt_hold(anonymous_client, test_db, world):
    """The extension's deterministic reading (2026-11-12): validated details stay flat in `content`; nothing else."""
    from backend.applications.postings import pay_text, posting_job
    from backend.models.job_search import JobPosting
    candidate = _candidate(anonymous_client, world)
    details = {"work_mode": "hybrid", "employment_type": "Full-time, Contract", "salary_min": 120000.0,
               "salary_max": 150000, "salary_currency": "USD", "salary_period": "year", "posted_at": "2026-11-10",
               "requisition_id": "R123456"}
    added = _add(anonymous_client, world, candidate, {**JOB, "source": "extension", **details})
    assert added.status_code == 201, added.text
    posting = test_db.query(JobPosting).one()
    assert {key: posting.content[key] for key in details} == {**details, "salary_min": 120000}
    job = posting_job(posting)
    assert (job.work_mode, job.salary_period, job.requisition_id) == ("hybrid", "year", "R123456")
    assert pay_text(job) == "USD 120,000–150,000 a year"
    for wrong in ({"work_mode": "sometimes"}, {"employment_type": "Gig"}, {"salary_min": 9, "salary_max": 5},
                  {"salary_currency": "usd", "salary_min": 5}, {"salary_period": "year"}, {"posted_at": "2999-01-01"},
                  {"requisition_id": "<b>"}):
        refused = _add(anonymous_client, world, candidate, {**JOB, "source": "extension", "title": "Other", **wrong})
        assert refused.status_code == 422, (wrong, refused.text)


@pytest.mark.no_db
def test_a_company_profile_keeps_only_what_the_page_stated():
    """What the employer's page states about it (2026-12-10): only the known keys, trimmed and cut to length, the
    website an http(s) link; nothing at all when nothing is left."""
    stated = read_content("extension", {**JOB, "company_profile": {
        "website": "https://acme.example.test", "about": "  Acme   builds\nbanks.\x00 ", "industry": "Banking",
        "size": "1,001-5,000 employees", "headquarters": "Atlanta, GA", "founder": "Jo", "logo": 3}}).company_profile
    assert stated == {"website": "https://acme.example.test", "about": "Acme builds banks.", "industry": "Banking",
                      "size": "1,001-5,000 employees", "headquarters": "Atlanta, GA"}
    assert company_profile({"website": "javascript:alert(1)", "about": "   "}) is None
    assert company_profile("Acme") is None and read_content("extension", JOB).company_profile is None
    assert len(company_profile({"about": "x" * 5000})["about"]) == 2000


def test_an_added_job_keeps_what_its_page_states_about_the_company(anonymous_client, test_db, world):
    """Add job's company profile (2026-12-10), kept in the posting's `content` and given back with the job, to the
    extension (the candidate's job) and the website (the firm's job). A website that isn't an http(s) link is refused."""
    candidate = _candidate(anonymous_client, world)
    profile = {"website": "https://acme.example.test", "about": "Acme builds banks.", "size": "1,001-5,000 employees",
               "headquarters": "Atlanta, GA"}
    added = _add(anonymous_client, world, candidate, {**JOB, "company_profile": {**profile, "industry": None}})
    assert added.status_code == 201, added.text
    posting = test_db.query(JobPosting).one()
    assert posting.content["company_profile"] == profile
    firm = world["firm"].id
    for path in (f"/api/firms/{firm}/candidates/{candidate['id']}/job-postings/{posting.id}",
                 f"/api/firms/{firm}/job-postings/{posting.id}"):
        shown = anonymous_client.get(path, headers=world["as"]["adnan"])
        assert shown.status_code == 200, shown.text
        assert shown.json()["company_profile"] == profile
    refused = _add(anonymous_client, world, candidate, {**JOB, "title": "Other", "company_profile": {"website": "javascript:x"}})
    assert refused.status_code == 422, refused.text


def test_an_added_job_keeps_its_logo_and_gives_back_what_its_page_stated(anonymous_client, test_db, world):
    """The page's employer logo (2026-11-28), flat in `content` beside what the page stated: the application gives it
    back, and the posting gives it with the page's details and description as given, for the extension's details page.
    A logo that isn't an http(s) link is refused."""
    candidate = _candidate(anonymous_client, world)
    logo = "https://boards.example.test/acme/logo.png"
    stated = {"work_mode": "hybrid", "salary_min": 60, "salary_currency": "USD", "salary_period": "hour",
              "requisition_id": "R1"}
    added = _add(anonymous_client, world, candidate, {**JOB, **stated, "logo_url": logo})
    assert added.status_code == 201, added.text
    assert added.json()["logo_url"] == logo
    posting = test_db.query(JobPosting).one()
    assert posting.content["logo_url"] == logo
    assert posting_job(posting).logo_url == logo
    listed = anonymous_client.get(f"/api/applications?status=saved&tracked_only=true&candidate_id={candidate['id']}",
                                  headers=world["as"]["adnan"])
    assert [row["logo_url"] for row in listed.json()["applications"]] == [logo]
    path = f"/api/firms/{world['firm'].id}/candidates/{candidate['id']}/job-postings/{posting.id}"
    shown = anonymous_client.get(path, headers=world["as"]["adnan"])
    assert shown.status_code == 200, shown.text
    body = shown.json()
    assert {key: body[key] for key in (*stated, "salary_max", "logo_url")} == {
        **stated, "salary_max": None, "logo_url": logo}
    assert body["description_html"] == JOB["description"]
    for wrong in ("javascript:alert(1)", "data:image/png;base64,AAAA", "/logo.png"):
        refused = _add(anonymous_client, world, candidate, {**JOB, "title": "Other", "logo_url": wrong})
        assert refused.status_code == 422, (wrong, refused.text)


def test_the_applications_list_gives_each_jobs_type_mode_and_posted_date(anonymous_client, test_db, world):
    """The extension's job cards (2026-11-29) say what each job states besides its title: read from its posting, and
    null when the source doesn't say."""
    candidate = _candidate(anonymous_client, world)
    stated = {"employment_type": "Full-time", "work_mode": "hybrid", "posted_at": "2026-11-10",
              "salary_min": 5000, "salary_max": 7000, "salary_currency": "EUR", "salary_period": "month"}
    assert _add(anonymous_client, world, candidate, {**JOB, **stated}).status_code == 201
    assert _add(anonymous_client, world, candidate, {**JOB, "title": "Other"}).status_code == 201
    listed = anonymous_client.get(f"/api/applications?status=saved&tracked_only=true&candidate_id={candidate['id']}",
                                  headers=world["as"]["adnan"])
    assert listed.status_code == 200, listed.text
    rows = {row["title"]: row for row in listed.json()["applications"]}
    assert {key: rows["Senior QA Engineer"][key] for key in stated} == stated
    assert {key: rows["Other"][key] for key in stated} == dict.fromkeys(stated)


def test_a_search_jobs_stated_work_mode_reads_like_an_added_jobs():
    """A job search source's own word for how the job is done (freehire's `work_mode`, Indeed's labels), else its
    remote mark: stated, never guessed from the rest of the posting."""
    content = {"title": "QA Engineer", "company": "Acme", "description": "Test the API.", "location": "Austin, TX",
               "url": "https://jobs.example.test/1", "work_mode": "hybrid", "enrichment": {"employment_type": "full_time"}}
    job = read_content("freehire", content)
    assert (job.work_mode, job.employment_type) == ("hybrid", "full_time")
    assert read_content("freehire", {**content, "work_mode": None, "location": "Remote - US"}).work_mode == "remote"
    assert read_content("freehire", {**content, "work_mode": None}).work_mode is None
    assert read_content("freehire", {**content, "work_mode": None, "location": "Austin, TX (Hybrid)"}).work_mode == "hybrid"


def test_adding_a_job_already_applied_to_keeps_its_application(anonymous_client, test_db, world):
    candidate = _candidate(anonymous_client, world)
    first = _add(anonymous_client, world, candidate).json()
    moved = anonymous_client.patch(f"/api/applications/{first['id']}/candidate-status",
                                   json={"status": "applied", "expected_revision": first["status_revision"]},
                                   headers=world["as"]["adnan"])
    assert moved.status_code == 200, moved.text
    assert moved.json()["applied_at"] is not None
    again = _add(anonymous_client, world, candidate).json()
    assert (again["id"], again["status"]) == (first["id"], "applied")
    assert test_db.query(Application).count() == 1


@pytest.mark.parametrize("job, problem", [
    ({**JOB, "url": "javascript:alert(1)"}, "an http(s) link"),
    ({**JOB, "source": "freehire"}, "source"),
    ({**JOB, "title": "  "}, "title"),
])
def test_an_added_job_needs_its_parts(anonymous_client, world, job, problem):
    candidate = _candidate(anonymous_client, world)
    r = _add(anonymous_client, world, candidate, job)
    assert r.status_code == 422 and problem in r.text


def test_a_job_is_added_only_for_a_candidate_in_scope_and_never_by_a_viewer(anonymous_client, world):
    candidate = _candidate(anonymous_client, world, bde="vikram", manager="priya")    # Priya's team
    assert _add(anonymous_client, world, candidate, who="adnan").status_code == 404   # not his candidate: not found
    assert _add(anonymous_client, world, candidate, who="rohan").status_code == 403


def test_only_the_candidates_bde_adds_a_job_for_them(anonymous_client, world):
    candidate = _candidate(anonymous_client, world)                                    # Adnan's, on Fatima's team
    assert _add(anonymous_client, world, candidate, who="fatima").status_code == 403   # their manager
    assert _add(anonymous_client, world, candidate, who="vikram").status_code in (403, 404)
    assert _add(anonymous_client, world, candidate, who="adnan").status_code == 201


# ── Saving one of the candidate's jobs, and reading applications ───────────

def test_saving_names_one_of_the_candidates_own_postings(anonymous_client, test_db, world):
    mine, theirs = _candidate(anonymous_client, world), _candidate(anonymous_client, world, bde="vikram", manager="priya")
    added = _add(anonymous_client, world, theirs, who="vikram").json()
    r = anonymous_client.post("/api/applications", json={"candidate_id": mine["id"], "job_id": added["job_id"],
                                                         "status": "saved"}, headers=world["as"]["adnan"])
    assert r.status_code == 404, r.text


def test_the_saved_list_reads_each_job_from_its_posting(anonymous_client, world):
    candidate = _candidate(anonymous_client, world)
    _add(anonymous_client, world, candidate)
    r = anonymous_client.get(f"/api/applications?status=saved&tracked_only=true&candidate_id={candidate['id']}",
                             headers=world["as"]["adnan"])
    assert r.status_code == 200, r.text
    [row] = r.json()["applications"]
    assert {k: row[k] for k in ("title", "company", "url", "location", "source", "salary_min", "has_cached_page")} == {
        "title": "Senior QA Engineer", "company": "Acme Bank", "url": "https://boards.example.test/acme/123",
        "location": "Atlanta, GA", "source": "extension", "salary_min": None, "has_cached_page": False}
    assert row["discovered_at"] and row["company_canonical"] == "Acme Bank"


def test_the_hand_log_with_no_candidate_is_retired(anonymous_client, world):
    r = anonymous_client.post("/api/applications", json={"title": "QA", "company": "Acme", "url": "https://a.test/1"},
                              headers=world["as"]["adnan"])
    assert r.status_code == 410 and "Add it for its candidate" in r.text
