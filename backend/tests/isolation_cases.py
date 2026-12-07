"""F7's case table (07-auth F7): how to call every route as another firm, run by backend/tests/test_isolation.py.

**A track adds its routes here, not a new test.** For a FIRM route, a `Case` says which of a firm's rows its path
names and what body it sends (backend/tests/isolation_support.py builds those rows for firms A and B). The test then
proves, for every case: firm A's OWNER with B's ids gets the same 404 as for ids that exist nowhere and changes
nothing of B's; B's own OWNER gets through; a support view reads (GETs) and writes nothing; signed out is 401; and a
GET answers firm A exactly the same before and after firm B's rows exist.

Every route must be here or in `backend/auth/access.py`'s PLATFORM class, or the test fails, and so does an entry
whose route no longer exists.
"""
from dataclasses import dataclass, field
from typing import Callable
import uuid


@dataclass(frozen=True)
class Case:
    # Path parameter -> the kind of row it names (keys of isolation_support.build_firm). Unset parameters use PARAM.
    path: dict = field(default_factory=dict)
    # The JSON body, from the target firm's ids (B's, or ones that exist nowhere).
    body: Callable[[dict], dict] | None = None
    # The body names rows (by id), so another firm's ids must get the same answer as missing ones.
    body_ids: bool = False
    # Answers another firm's ids in a `not_found` list (200) rather than with 404.
    bulk: bool = False
    # A GET whose answer lists the firm's own rows: firm B's own answer must carry its canary.
    shows_rows: bool = False
    # A multipart upload instead of a JSON body.
    upload: bool = False
    # Only the candidate's BDE takes it (07 Q55): firm B's own call is made as its BDE, not its OWNER.
    as_bde: bool = False
    # Refused even for the firm's own rows, with this status (a candidate's application is never deleted: 409). Firm
    # B's own call gets it rather than getting through; still not the 404 firm A gets, so that one is isolation.
    refused: int | None = None
    # Optional action preconditions, applied independently to each tenant before assertions.
    prepare: Callable | None = None
    # The old job pool's write routes, retired (job search PR 2, backend/job_search/retired.py): every caller gets the
    # same 410 and nothing changes, until the clean-up PR deletes the route and this case.
    retired: bool = False


def _classification_ready(state):
    def prepare(db, ids):
        from backend.models.candidates import InboxMessage, CandidateMailbox
        message = db.get(InboxMessage, ids['inbox_message'])
        mailbox = db.get(CandidateMailbox, message.mailbox_id)
        mailbox.refresh_token_ciphertext = b'synthetic-test-only'
        message.source_address = mailbox.address
        message.classification_state = state
        db.commit()
    return prepare


def _irrelevant_ready(db, ids):
    """The email is classified Other (shown as Irrelevant) and has no review, so a BDE may open one."""
    from backend.models.candidates import InboxMessage
    from backend.models.db import EmailClassification
    message = db.get(InboxMessage, ids['inbox_message'])
    message.classification_state = 'DONE'
    message.classification_version = 1
    db.add(EmailClassification(firm_id=message.firm_id, candidate_id=message.candidate_id, inbox_message_id=message.id,
        result_version=1, content_revision=message.content_revision, category='other', confidence=0.95,
        probabilities={'other': 0.95}, model='synthetic-test-only', provider='openrouter', prompt_version='synthetic',
        category_version='synthetic', sender_auth_result='PASS', receive_time_verified=True, outcome='OTHER', reason='OTHER'))
    db.commit()


def _resume_country_us(db, ids):
    """The candidate's résumés say US, so a job search has a country (backend/job_search/country.py), and the
    candidate has a target role and a place, which a search needs since 2026-11-14 (backend/job_search/places.py)."""
    from backend.models.candidates import Candidate
    from backend.models.db import Resume
    db.query(Resume).filter(Resume.candidate_id == ids["candidate"]).update({Resume.country: "US"})
    db.query(Candidate).filter(Candidate.id == ids["candidate"]).update(
        {Candidate.target_roles: ["Java Developer"], Candidate.preferred_locations: ["Austin, TX"]})
    db.commit()


PARAM = {"firm_id": "firm", "invite_id": "invite", "job_id": "job", "app_id": "app", "interview_id": "interview",
         "resume_id": "resume", "cl_id": "letter", "slug": "slug", "user_id": "bde_user", "candidate_id": "candidate", "message_id": "inbox_message", "attempt_id": "oauth_attempt", "base_id": "base", "event_id": "auto_event",
         "posting_id": "posting", "run_id": "tailoring"}



def _new(prefix: str) -> str:
    return f"https://jobs.example.test/{prefix}-{uuid.uuid4().hex[:8]}"


CASES: dict[str, Case] = {
    # ── Session ──────────────────────────────────────────────────────────────
    "POST /api/auth/first-run-done": Case(),

    # ── Team (Phase M): the firm is in the path ──────────────────────────────
    "GET /api/firms/{firm_id}/members": Case(shows_rows=True),
    "GET /api/firms/{firm_id}/invites": Case(shows_rows=True),
    "POST /api/firms/{firm_id}/invites": Case(body=lambda i: {"email": f"new-{uuid.uuid4().hex[:6]}@example.test",
                                                              "role": "BDE", "manager_id": str(i["manager"])},
                                              body_ids=True),
    # The hierarchy (onboarding 06 PR 2): a BDE's manager, the firm's BDE capacity.
    "PATCH /api/firms/{firm_id}/members/{user_id}/manager": Case(body=lambda i: {"manager_id": str(i["manager"])},
                                                                 body_ids=True),
    # The firm's work hours (07 Q67): the OWNER's, in their own firm only.
    "PATCH /api/firms/{firm_id}/work-hours": Case(body=lambda i: {"work_start": "19:00", "work_end": "04:00"}),

    # ── Candidates (onboarding 06): the firm is in the path ──────────────────
    "POST /api/firms/{firm_id}/candidates/parse-resume": Case(upload=True),
    "GET /api/firms/{firm_id}/candidates": Case(shows_rows=True),
    "POST /api/firms/{firm_id}/candidates": Case(body=lambda i: {
        "full_name": "New candidate", "primary_role": "Data Engineer", "email": "new@example.test", "work_auth": "GC",
        "phone": "+1 555 0100", "country": "US", "years_experience": 5, "needs_sponsorship": False,
        "needs_transfer": False, "target_roles": ["Data Engineer"], "employment_types": ["W2"],
        "preferred_locations": ["Austin, TX"],      # the job search needs a place (decided 2026-11-14, Q14)
        "manager_id": str(i["manager"]), "bde_id": str(i["bde_user"]),
        "resume_parse_id": str(i["pending_parse"])}, body_ids=True),
    "GET /api/firms/{firm_id}/candidates/{candidate_id}": Case(),
    # The candidate has a BDE, so only that BDE edits its details; an edit leaves a place for the job search (decided
    # 2026-11-14, Q17, Q20), and this candidate's résumé has no city, so the edit sends a preferred location.
    "PATCH /api/firms/{firm_id}/candidates/{candidate_id}": Case(
        body=lambda i: {"rate_target": 90, "preferred_locations": ["Austin, TX"]}, as_bde=True),
    "POST /api/firms/{firm_id}/candidates/{candidate_id}/assign": Case(
        body=lambda i: {"manager_id": str(i["manager"]), "bde_id": str(i["bde_user"])}, body_ids=True),
    # The firm's résumés across candidates (résumé versioning PR 7): read-only, in the principal's scope.
    "GET /api/firms/{firm_id}/resumes": Case(shows_rows=True),
    "GET /api/firms/{firm_id}/resumes/{resume_id}": Case(path={"resume_id": "version"}),
    # Résumé versions and bases (résumé versioning PR 5): under the candidate; writes are the candidate's BDE's.
    "GET /api/firms/{firm_id}/candidates/{candidate_id}/resumes": Case(shows_rows=True),
    "GET /api/firms/{firm_id}/candidates/{candidate_id}/resumes/{resume_id}": Case(path={"resume_id": "version"}),
    "POST /api/firms/{firm_id}/candidates/{candidate_id}/resumes/{resume_id}/autofill/route": Case(
        path={"resume_id": "version"}, as_bde=True, body=lambda i: {"fields": [{"label": "Job title", "kind": "text"}]}),
    "POST /api/firms/{firm_id}/candidates/{candidate_id}/resumes/{resume_id}/autofill/draft": Case(
        path={"resume_id": "version"}, as_bde=True, body=lambda i: {"question": "project"}),
    # The Autofill screen's save (07 Q14): the candidate's BDE changes a version's answers in place.
    "PATCH /api/firms/{firm_id}/candidates/{candidate_id}/resumes/{resume_id}/autofill": Case(
        path={"resume_id": "version"}, as_bde=True, body=lambda i: {"add": {"Why do you want to work here?": "Payments."}}),
    # The upload's own v1 ("resume"): only an uploaded base's first version has a file (07 Q49).
    "GET /api/firms/{firm_id}/candidates/{candidate_id}/resumes/{resume_id}/file": Case(),
    "POST /api/firms/{firm_id}/candidates/{candidate_id}/resumes/{resume_id}/save": Case(path={"resume_id": "version"}, as_bde=True,
                                       body=lambda i: {"full_name": i["candidate_name"], "email": "priya@example.test", "summary": "An edited summary"}),   # the name and email are fixed (07 Q68)
    "POST /api/firms/{firm_id}/candidates/{candidate_id}/resumes/{resume_id}/use-as-base": Case(path={"resume_id": "version"}, as_bde=True),
    "POST /api/firms/{firm_id}/candidates/{candidate_id}/resumes/upload": Case(upload=True, as_bde=True),
    "GET /api/firms/{firm_id}/candidates/{candidate_id}/resumes/{resume_id}/removal": Case(path={"resume_id": "version"}),
    "DELETE /api/firms/{firm_id}/candidates/{candidate_id}/resumes/{resume_id}": Case(path={"resume_id": "version"}, as_bde=True),
    "GET /api/firms/{firm_id}/candidates/{candidate_id}/resumes/bases/{base_id}/removal": Case(),
    "DELETE /api/firms/{firm_id}/candidates/{candidate_id}/resumes/bases/{base_id}": Case(as_bde=True),
    "POST /api/firms/{firm_id}/candidates/{candidate_id}/resumes/bases/{base_id}/show": Case(as_bde=True),
    # Résumé tailoring: the BDE starts one on the candidate's posting; anyone who sees the candidate reads them.
    "POST /api/firms/{firm_id}/candidates/{candidate_id}/resumes/tailor": Case(
        as_bde=True, body=lambda i: {"job_posting_id": str(i["posting"])}, body_ids=True),
    "GET /api/firms/{firm_id}/candidates/{candidate_id}/resumes/tailorings": Case(),
    "GET /api/firms/{firm_id}/candidates/{candidate_id}/resumes/tailorings/{run_id}": Case(),
    # The signed-in user's own tailorings (their panel): another firm's URL is the same 404 as a missing one.
    "GET /api/firms/{firm_id}/tailorings": Case(),
    # Job search (job search PR 1): a search is the candidate's BDE's, with the résumé country it searches in.
    "POST /api/firms/{firm_id}/candidates/{candidate_id}/job-searches": Case(
        as_bde=True, body=lambda i: {"place": "Austin, TX"}, prepare=_resume_country_us),
    "GET /api/firms/{firm_id}/candidates/{candidate_id}/job-searches": Case(shows_rows=True),
    "GET /api/firms/{firm_id}/candidates/{candidate_id}/job-postings": Case(shows_rows=True),
    "POST /api/firms/{firm_id}/candidates/{candidate_id}/job-postings": Case(
        as_bde=True, body=lambda i: {"source": "manual", "title": "Java Developer", "company": "Example Corp",
                                     "description": f"Captured job {uuid.uuid4()}", "url": "https://jobs.example.test/c"}),
    "GET /api/firms/{firm_id}/candidates/{candidate_id}/job-postings/{posting_id}": Case(shows_rows=True),
    # The BDE pastes a posting only for a job that came without its text (a LinkedIn job); the sweep's job has its
    # text, so firm B's own call is refused with 409, and firm A's is the 404 of isolation.
    "PUT /api/firms/{firm_id}/candidates/{candidate_id}/job-postings/{posting_id}/posting": Case(
        as_bde=True, refused=409, body=lambda i: {"text": "Java Developer at Example Corp. " + "Build services. " * 5}),
    "GET /api/firms/{firm_id}/job-postings": Case(shows_rows=True),
    "GET /api/firms/{firm_id}/job-postings/{posting_id}": Case(shows_rows=True),
    "POST /api/firms/{firm_id}/invites/{invite_id}/resend": Case(),
    "POST /api/firms/{firm_id}/invites/{invite_id}/revoke": Case(),

    # ── Ledger (track 01) ────────────────────────────────────────────────────
    "GET /api/firms/{firm_id}/ledger": Case(shows_rows=True),
    "GET /api/firms/{firm_id}/ledger/people": Case(),
    "GET /api/firms/{firm_id}/ledger/candidates": Case(),
    "GET /api/firms/{firm_id}/ledger/days": Case(),

    # ── Jobs (track 02): the firm's links in firm_jobs ───────────────────────
    "GET /api/jobs": Case(shows_rows=True),
    "GET /api/jobs/feed-stats": Case(),
    "GET /api/jobs/unscored-ids": Case(),
    "GET /api/jobs/companies/list": Case(shows_rows=True),
    "GET /api/jobs/sources/list": Case(),
    "GET /api/jobs/verdicts/list": Case(),
    "GET /api/jobs/facets": Case(),
    "GET /api/jobs/{job_id}": Case(),
    "PATCH /api/jobs/{job_id}": Case(retired=True, body=lambda i: {"status": "saved"}),
    "GET /api/jobs/{job_id}/cached-page": Case(),
    "GET /api/jobs/{job_id}/frame-check": Case(),
    "GET /api/jobs/{job_id}/live-page": Case(),
    "POST /api/jobs/bulk-update": Case(retired=True, body=lambda i: {"job_ids": [str(i["job"])], "updates": {"status": "saved"}},
                                       body_ids=True, bulk=True),
    "POST /api/jobs/manual": Case(retired=True, body=lambda i: {"title": "Manual role", "company": "Manual Co", "url": _new("manual")}),
    "POST /api/jobs/save-from-extension": Case(retired=True, body=lambda i: {"title": "Captured role", "company": "Captured Co",
                                                                "url": _new("captured")}),
    "POST /api/jobs/cache-applied": Case(),
    "POST /api/analyze/{job_id}": Case(retired=True, body=lambda i: {}),

    # ── Applications (track 03) ──────────────────────────────────────────────
    "GET /api/firms/{firm_id}/candidates/{candidate_id}/inbox": Case(shows_rows=True),
    "GET /api/firms/{firm_id}/candidates/{candidate_id}/email-reviews": Case(),
    "PATCH /api/firms/{firm_id}/candidates/{candidate_id}/inbox-messages/{message_id}/review": Case(path={"message_id":"review_message"}, body=lambda i: {"review_id": str(i["review"]), "command_id": "22222222-2222-4222-8222-222222222222", "expected_review_revision": 0, "expected_content_revision": 0, "application_id": str(i["review_app"]), "expected_application_revision":0, "action": "SET_STATUS", "status":"assessment"}),
    "POST /api/firms/{firm_id}/candidates/{candidate_id}/inbox-messages/{message_id}/review/open": Case(prepare=_irrelevant_ready),
    "POST /api/firms/{firm_id}/candidates/{candidate_id}/inbox-messages/{message_id}/classification/retry": Case(prepare=_classification_ready("ERROR"), body=lambda i: {"command_id": "22222222-2222-4222-8222-222222222222", "expected_content_revision": 0, "expected_result_version": 0}),
    "POST /api/firms/{firm_id}/candidates/{candidate_id}/inbox-messages/{message_id}/classification/reclassify": Case(prepare=_classification_ready("DONE"), body=lambda i: {"command_id": "22222222-2222-4222-8222-222222222222", "expected_content_revision": 0, "expected_result_version": 0}),
    "GET /api/firms/{firm_id}/candidates/{candidate_id}/mailbox/confirm/{attempt_id}": Case(),
    "POST /api/firms/{firm_id}/candidates/{candidate_id}/mailbox/confirm/{attempt_id}": Case(),
    "DELETE /api/firms/{firm_id}/candidates/{candidate_id}/mailbox/confirm/{attempt_id}": Case(),
    "DELETE /api/firms/{firm_id}/candidates/{candidate_id}/inbox-content": Case(),
    "POST /api/firms/{firm_id}/candidates/{candidate_id}/mailbox/oauth": Case(body=lambda i: {"return_to": f"/acme/candidates/{i['candidate']}?tab=inbox"}),
    "POST /api/firms/{firm_id}/candidates/{candidate_id}/mailbox/sync": Case(),
    "DELETE /api/firms/{firm_id}/candidates/{candidate_id}/mailbox": Case(),
    "PATCH /api/firms/{firm_id}/candidates/{candidate_id}/inbox-messages/{message_id}/read": Case(),
    "GET /api/applications": Case(shows_rows=True),
    "GET /api/applications/counts": Case(),
    "GET /api/applications/{app_id}": Case(),
    "PATCH /api/applications/{app_id}/review": Case(path={"app_id": "review_app"}, body=lambda i: {"review_id": str(i["review"]), "status": "assessment", "expected_revision": 0, "expected_review_revision": 0}),
    "POST /api/applications": Case(body=lambda i: {"candidate_id": str(i["candidate"]), "job": {
        "source": "manual", "title": "Added role", "company": "Added Co", "description": "The added role's text.",
        "url": _new("added")}}, body_ids=True, as_bde=True),
    "POST /api/applications/extract": Case(body=lambda i: {"url": _new("posting")}),
    "POST /api/applications/{app_id}/status-events/{event_id}/undo": Case(path={"app_id": "auto_app", "event_id": "auto_event"}, body=lambda i: {"expected_revision": 1, "command_id": str(uuid.uuid4())}),
    "PATCH /api/applications/{app_id}/candidate-status": Case(body=lambda i: {"status": "saved", "expected_revision": 0}),
    "PATCH /api/applications/{app_id}": Case(body=lambda i: {"notes": "Edited"}),
    "DELETE /api/applications/{app_id}": Case(path={"app_id": "legacy_app"}, refused=409),
    "POST /api/applications/bulk-update": Case(body=lambda i: {"ids": [str(i["app"])], "status": "interview_scheduled", "expected_revisions": {str(i["app"]): 0}},
                                               body_ids=True, bulk=True),
    "POST /api/applications/bulk-delete": Case(body=lambda i: {"ids": [str(i["legacy_app"])]}, body_ids=True, bulk=True,
                                               refused=409),
    "GET /api/applications/{app_id}/prep": Case(),
    "POST /api/applications/{app_id}/interviews": Case(body=lambda i: {"what": "Panel"}),
    "PATCH /api/applications/interviews/{interview_id}": Case(body=lambda i: {"what": "Panel two"}),
    "DELETE /api/applications/interviews/{interview_id}": Case(),

    # ── Cover letters (track 04) ─────────────────────────────────────────────
    "GET /api/cover-letters": Case(shows_rows=True),
    "POST /api/cover-letters": Case(retired=True, body=lambda i: {"name": "New letter", "job_id": str(i["job"]),
                                                    "resume_id": str(i["resume"])}, body_ids=True),
    "POST /api/cover-letters/generate": Case(retired=True, body=lambda i: {"resume_id": str(i["resume"]), "job_id": str(i["job"])},
                                             body_ids=True),
    "GET /api/cover-letters/{cl_id}": Case(),
    "PATCH /api/cover-letters/{cl_id}": Case(body=lambda i: {"name": "Renamed letter", "job_id": str(i["posting"]),
                                                             "resume_id": str(i["resume"])}, body_ids=True),
    "DELETE /api/cover-letters/{cl_id}": Case(),
    "GET /api/cover-letters/{cl_id}/pdf": Case(),
    "GET /api/cover-letters/{cl_id}/tracer-stats": Case(),

    # ── Analytics (track 05) ─────────────────────────────────────────────────
    "GET /api/stats": Case(),
    "GET /api/stats/sankey": Case(),
    "GET /api/stats/timeline": Case(),
    "GET /api/stats/score-distribution": Case(),
}


@dataclass(frozen=True)
class Gap:
    """A FIRM route that isn't isolated yet, on purpose until a track lands (07-auth F4 "Known gaps")."""
    reason: str
    removed_by: str


_PERSONA = Gap("The Persona is one global row: every firm reads and writes the same one (07-auth F4)",
               "Candidates track (D1): the Persona becomes per-candidate data")
_SHARED_JOB = Gap("A job's status and scores sit on the shared pool's row, so one firm's change shows in the other's "
                  "(07-auth F4)", "Jobs track: JobMark (Q36)")

# Routes skipped by the matrix: they don't read or write by firm at all.
KNOWN_GAPS: dict[str, Gap] = {
    "GET /api/persona": _PERSONA,
    "PATCH /api/persona": _PERSONA,
    "POST /api/persona/qa-bank": _PERSONA,
    "GET /api/autofill/config": _PERSONA,
    "POST /api/autofill/answer": _PERSONA,
    "POST /api/autofill/answer/stream": _PERSONA,
}

# Routes that are isolated (they're in CASES), except on a job both firms link to. test_isolation checks the gap is
# still there, so the entry fails once the Jobs track closes it.
SHARED_JOB_GAPS: dict[str, Gap] = {}     # bulk-update was the last; it is retired (job search PR 2)

# ── The other classes: why each is open to more than one firm ─────────────────
SIGNED_IN_CASES: dict[str, Case] = {
    # A firm user gets only their own firm; another firm's slug is the same 404 as an unknown one.
    "GET /api/firms/by-slug/{slug}": Case(),
    # Global reference data, but its application and job counts are the caller's firm's.
    "GET /api/companies": Case(),
}
SIGNED_IN_REASONS: dict[str, str] = {
    "GET /api/oauth/google/callback": "one-use state bound to initiating firm/user and current candidate scope",
    "GET /api/auth/me": "the caller's own session",
    "GET /api/searches/countries": "global reference data",
    "GET /api/llm/efforts": "global reference data",
    "GET /api/cover-letters/templates": "global reference data: the template files",
    # 07 Q54: filtered to the caller as recipient (and their firm); another account's id is a 404
    # (test_password_reset.py, test_password_reset_approval.py).
    "GET /api/notifications": "the caller's own notifications",
    "PATCH /api/notifications/{notification_id}/read": "the caller's own notifications",
    "POST /api/notifications/{notification_id}/password-reset-decision": "the caller's own notifications",
    "POST /api/notifications/{notification_id}/password-reset-link": "the caller's own notifications",
}
PUBLIC_REASONS: dict[str, str] = {
    "GET /health": "health check, no data",
    "GET /ready": "readiness probe: the schema's revision is compared, never sent; the body says only ready or not",
    "GET /": "tracer links (?cv=): found by the link's own token, the click logged on the link's firm",
    "GET /cv/{token}": "tracer links: found by the link's own token, the click logged on the link's firm",
    "POST /api/telegram/webhook": "Telegram, with its own secret header; a platform integration",
    "POST /api/auth/sign-in": "signing in",
    "POST /api/auth/sign-out": "signing out ends the caller's own session only",
    "POST /api/auth/password-reset/request": "forgot password: the same generic answer for any email (07 Q54)",
    "POST /api/auth/password-reset/complete": "a reset link: its one-use token is the secret (07 Q54)",
    "GET /api/invites/{token}": "an invite link: its 256-bit token is the secret",
    "POST /api/invites/{token}/accept": "an invite link: its 256-bit token is the secret",
}
DEV_ONLY_REASONS: dict[str, str] = {
    "GET /docs": "API docs, absent in production",
    "GET /docs/oauth2-redirect": "API docs, absent in production",
    "GET /redoc": "API docs, absent in production",
    "GET /openapi.json": "API docs, absent in production",
}
