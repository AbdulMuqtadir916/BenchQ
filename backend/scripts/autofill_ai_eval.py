"""The AI test (plan §6, v5 item 20): real form questions to Autofill's AI for one résumé, each asked 3 times.

Reads a question file (docs/research/autofill-ai-questions-*.json: label, kind, options, expected). `expected` is filled in
and checked by a person (you or Abdul) before it counts: an answer, or "unresolved" for a question AI must leave. Prints
each question's three answers, and per kind: answered, right every time, wrong. Calls the real model: run by hand only,
a few cents a run. No answers or labels are logged.

    docker compose exec -T backend python -m backend.scripts.autofill_ai_eval --firm <id> --candidate <id> --resume <id> \
        --questions docs/research/autofill-ai-questions-2026-12-12.json
"""
import argparse
import asyncio
import json
from collections import Counter
from uuid import UUID

from backend.candidates import autofill as autofill_answers
from backend.candidates import autofill_assist as assist
from backend.candidates import autofill_context, versions
from backend.models.candidates import Candidate
from backend.models.db import Resume, SessionLocal

RUNS = 3
BATCH = 20


async def ask(db, firm_id, candidate, resume, questions):
    content = versions.content_of(resume)
    context = autofill_context.saved_context(autofill_answers.merged(candidate, resume), content, candidate_name=candidate.full_name or "")
    answers = []
    for start in range(0, len(questions), BATCH):
        fields = [assist.FormQuestion(label=q["label"][:300], kind=q["kind"], options=[o[:180] for o in q["options"][:30]])
                  for q in questions[start:start + BATCH]]
        result = await assist.route(db, firm_id, fields, candidate.full_name or "", context=context)
        for item in result.get("results") or []:
            answers.append(item.get("answer") if item.get("status") == "matched" else "unresolved")
    return answers


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("--firm", "--candidate", "--resume"):
        parser.add_argument(name, required=True, type=UUID)
    parser.add_argument("--questions", required=True)
    args = parser.parse_args()
    questions = json.load(open(args.questions, encoding="utf-8"))
    with SessionLocal() as db:
        candidate, resume = db.get(Candidate, args.candidate), db.get(Resume, args.resume)
        runs = [asyncio.run(ask(db, args.firm, candidate, resume, questions)) for _ in range(RUNS)]
    tally = Counter()
    for index, question in enumerate(questions):
        got = [run[index] if index < len(run) else "unresolved" for run in runs]
        kind = question["kind"]
        tally[(kind, "asked")] += 1
        tally[(kind, "answered")] += all(answer != "unresolved" for answer in got)
        if question.get("expected") is not None:
            right = all(answer == question["expected"] for answer in got)
            tally[(kind, "right every time")] += right
            tally[(kind, "wrong")] += any(answer not in ("unresolved", question["expected"]) for answer in got)
    for kind in sorted({k for k, _ in tally}):
        print(kind, {measure: tally[(kind, measure)] for measure in ("asked", "answered", "right every time", "wrong")})
    print("Total answered every time:", sum(v for (k, m), v in tally.items() if m == "answered"), "of", len(questions))


if __name__ == "__main__":
    main()
