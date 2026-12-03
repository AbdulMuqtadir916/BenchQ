"""Representative business data, run INSIDE a release image so each version uses its own models:

    python - seed LABEL      add a firm with a candidate, résumé, job posting and application
    python - verify LABEL    read every mapped table and everyone's rows, change them, then seed its own

compatibility.py pipes this file to the previous and the candidate image, on an isolated database only. It uses the
image's own test helpers; if a version no longer provides them the release is held, which is the safe direction.
"""
import sys

from sqlalchemy.orm import undefer

from backend.models import candidates, db as models, job_search, tenancy  # noqa: F401  (registers every model)
from backend.tests.auth_support import make_firm, make_plan
from backend.tests.posting_support import posting_for
from backend.tests.resume_support import make_version


def seed(session, label: str) -> None:
    plan = make_plan(session, name=f"Release check {label}")
    firm = make_firm(session, plan, slug=f"release-{label}")
    resume = make_version(session, firm.id, candidate_name=f"Candidate {label}")
    posting = posting_for(session, firm.id, resume.candidate_id, title=f"Engineer {label}")
    session.add(models.Application(firm_id=firm.id, candidate_id=resume.candidate_id, job_id=posting.id,
                                   resume_id=resume.id, status="applied", notes=label))
    session.commit()


def verify(session, label: str) -> int:
    for mapper in models.Base.registry.mappers:  # a dropped or renamed column fails here, whichever table it is on
        session.query(mapper.class_).options(undefer("*")).limit(5).all()
    applications = session.query(models.Application).all()
    if not applications:
        raise SystemExit("No application survived from before this step")
    for application in applications:
        candidate = session.get(candidates.Candidate, application.candidate_id)
        if not candidate.full_name or not application.posting.content.get("title"):
            raise SystemExit("An application lost its candidate or its job")
        application.status, application.notes = "interview", label
        candidate.contact_notes = label
    session.commit()
    seed(session, label)
    return len(applications)


def main() -> None:
    phase, label = sys.argv[1], sys.argv[2]
    session = models.SessionLocal()
    try:
        if phase == "seed":
            seed(session, label)
        elif phase == "verify":
            print(f"business data ok: {verify(session, label)} earlier applications read and changed")
        else:
            raise SystemExit("Unknown phase")
    finally:
        session.close()


if __name__ == "__main__":
    main()
