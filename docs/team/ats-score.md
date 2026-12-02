# The Match score

How well a candidate's résumé fits one job, 0–100: the number on the job list, the job pane, the job page, the
application page, Overview's best matches, Focus, the BDE dashboard, and the "Resume sent" tag. Decided by Zuhair on
2026-11-14 (Q30–Q49 in the job-search grilling); built in `feat/job-search-indeed-and-candidate-details`.

It is called **Match**, not "ATS score": it ranks a candidate's jobs; it doesn't predict any employer's applicant
tracking system.

## What it is

Plain code, no AI model: nothing leaves the server, it costs nothing, and it takes about 10 ms a job. It is the ATS
lab's "v18" of 2026-11-13: JobNavigator's match-1.1 with the lab's patches and three BenchQ changes, copied into
`backend/match/` (the list of files and changes is in [`backend/UPSTREAM.md`](../../backend/UPSTREAM.md)).
`backend/match/score.py` is the only door into it; `backend/match/store.py` stores what it works out.

The version is `match-1.7+benchq.3` (`backend/match/ats_match.py` `VERSION`; benchq.2 on 2026-11-16, Q58–Q62;
benchq.3 on 2026-11-25, below). Changing the calculator means changing the version: every stored score is then worked
out again (below).

### Measured (benchq.3, 2026-11-25)

The first version measured against a reference: 51 real jobs of two candidates (Adnan, .NET; Zuhair, GenAI), each
judged 0–100 by three AI recruiters (Claude Haiku 5.5, GPT-6 Luna Pro, DeepSeek V4.1 Flash; they agree with each
other at 0.73–0.87 rank correlation). Benchmark, labels and scripts: `~/Downloads/match_benchmark` (README there).

| Calculator | Rank agreement with the judges | Mean error | Scored ≥80, judges <50 | Scored <50, judges ≥75 |
|---|---|---|---|---|
| match-1.6+benchq.2 | 0.35 | 23.5 | 4 | 1 |
| **match-1.7+benchq.3** | **0.65** | **13.8** | **0** | **0** |
| TF-IDF cosine (open-source checkers) | 0.43 | 19.9 | 1 | 4 |
| Keyword coverage, whole dictionary (SkillNER-style) | 0.35 | 18.6 | 1 | 3 |
| 70% TF-IDF + 30% coverage | 0.47 | 17.3 | 1 | 3 |
| Jaccard of words / of skills | 0.46 / 0.26 | — | 0 | 9 |

What changed, each found in the benchmark and pinned in `backend/tests/test_match_17.py`:

1. **The dictionary's tags count.** 14,196 of its 14,540 names are lower-case Stack Overflow tags, and all were left
   out, so a job's headline platform (Sitefinity, OpenText, CRM) was invisible and the job scored 99 without it. A
   tag now counts when the posting writes it as a product name (a capital, a digit or symbol), except a few place
   names (`PLACE_OR_NOISE`); on the résumé's side every tag counts (`technologies(any_tag=True)`).
2. **"US Citizen or Green Card holder (required)"** and "USC/GC holders required" rule out an H-1B candidate.
3. **A job located abroad that takes US candidates** ("for candidates based in the United States or Canada") is not
   abroad.
4. **"2–5 years of relevant work"** is read as years asked.
5. **A role for enrolled students** ("currently enrolled in…") is held at 40. "Intern" in the title alone isn't.
6. **Under half the years asked** (2+) keeps 70% of the total; before, it only cost the years part.
7. **The title** is half `title_fit`, half the Jaccard of the title's words against the wanted title's, so
   "… (Sitefinity CMS)" or "… & Martech" no longer fits "AI Engineer" 100%. The caps still read `title_fit` alone.
8. **Soft skills are soft skills**: the dictionary's "other" keywords ("data pipelines", "monitoring") are left out,
   and a soft-skill word used about software ("API communication") doesn't count.
9. **Thin evidence**: a posting with one or two recognised technologies no longer reads as certain (a high share is
   pulled toward 60%; never raised).
10. **Main-skill scaling** keeps 60 / 75 / 90% (was 40 / 60 / 85%).

## What it compares

One résumé against one job's text. The résumé is the candidate's **active résumé's version 1** (the one tailoring
starts from), read as tailoring reads it. A tailored version is scored against its own job.

The parts, each worth points when the posting states it (a part the posting says nothing about is left out and its
points shared among the rest):

| Part | Points | What counts |
|---|---|---|
| Technologies the job asks for | 35 | each one the résumé names: in full when a role used it, 0.4 when only the skills list names it. Core concepts count too (multithreading, concurrency, JVM, OOP, design patterns, memory management, data structures, algorithms, system design, distributed systems; Q59), and TypeScript used in a role counts as JavaScript used (Q61) |
| Job title | 20 | how close the job's title is to the titles the candidate wants (target roles, "Marketed as") and the résumé's |
| Requirement lines covered | 10 | the posting's requirement lines the résumé covers |
| Years of experience | 10 | the years asked against the candidate's years |
| Level | 5 | junior / mid / senior against the candidate's |
| Degree | 5 | the degree asked against the résumé's |
| Certifications | 5 | the ones asked that the résumé names |
| Soft skills | 5 | the soft skills the posting asks for that the résumé shows (a technical use of the word doesn't count) |
| Industry | 5 | |

The total is then scaled by the share of the job's main technologies the candidate has used in a role (keeping no
less than 60% of it), and by 70% when the candidate holds under half the years asked. A core concept is never a main
technology.

## What holds it at 40

A score is **held at 40** (never more) when a recruiter would screen the candidate out before reading:

- the job's title names another subject ("Sales Account Executive" for a Java developer), or it is another kind of
  role;
- it asks far more years than the résumé covers, or its level is two rungs away;
- it requires a degree, a certification or a language the résumé doesn't have;
- it is for enrolled students ("currently enrolled in a Bachelor's or Master's program");
- the posting is in another country;
- it says no C2C and the candidate works only C2C or 1099;
- its work-authorization terms rule the candidate out (below).

The first reason is stored with the score (`match_note`) and shown when the pointer rests on a held score: "Held at
40: no C2C or third-party candidates; the candidate works only C2C or 1099".

## The wrong level: left out of a search

Since 2026-11-16 (Q70), a search also leaves out a job held at 40 for the candidate's level (far more years asked
than the résumé covers, or a level two rungs away), counted on the result line ("N left out: level"); freehire.me is
asked only for jobs within `score.most_years_asked` (Q74). A capture is never left out.

## LinkedIn jobs: never scored

A LinkedIn job comes without its posting, and BenchQ never fetches it (2026-11-17, Q114): it has no Match ("—"), even
after a BDE pastes its posting to tailor (`store.UNSCORED_SOURCES`). It skips the text-based filters; the level check
reads its title (Q97).

## Work authorization: left out, not held

A search **leaves out** a job whose text rules the candidate out on work authorization (`score.ruled_out`): no
sponsorship for a candidate who needs it, US citizens only, citizens or green-card holders only, a list of the only
statuses taken that leaves theirs out (or one that excludes it), an active clearance for a non-citizen, no H-1B
transfers for a candidate who needs one ("not able to offer visa transfer or sponsorship" says both, Q58). The search's result counts them ("N left out: work authorization"). A
capture is never left out; its score is held at 40 instead. A posting that says nothing keeps the job.

## When it is worked out

Each stored score keeps `match_basis`: a SHA-256 of everything it was worked out from (the calculator's version, the
résumé version, the candidate's fields it reads, the job's text). A score is worked out again only when that no
longer matches. So:

- a search or a capture scores each job as it saves it;
- a finished tailoring scores its version against the job;
- a résumé change (save, use as base, upload, delete a base) or an edit to a field the score reads (role, target
  role, years, work authorization, sponsorship, transfer, engagement types) re-scores the candidate after the
  response;
- when the backend starts, one thread scores every job and tailored version whose score is missing or out of date
  (a Postgres advisory lock, so one process does it; logs counts only). `MATCH_PASS_ON_START=false` turns it off.

A score that can't be worked out never fails a save: the job stays unscored ("—") and the next pass tries again.

## On the screens

- A candidate's job list opens at "Any score", best Match first; the score filter offers 70+, 85+ and 95+. The list
  is sorted and filtered by the backend, 50 first and then 10 with each "Load more".
- "All candidates" has no Match (there is no one candidate); picking a candidate shows theirs.
- The job page's candidate picker lists the candidates who have the job; each has their own Match.
- The job page's "Run full analysis" is a placeholder kept for later (its Have / Missing / Adjacent list compares
  words in the browser; no AI runs). The Match card's number is the real score.

## Limits

- A posting cut short scores lower than the whole posting would: Indeed and freehire.me's agent search (since
  2026-11-16) send whole postings (freehire.me's search leaves out Adzuna's listings, which it has only as a
  500-character preview, Q64); freehire.me jobs saved before 2026-11-14 keep the ~1,000 characters the old search
  gave.
- Each list read reads every visible job's fields (not its description) to filter and sort: fine for a candidate's
  or a team's few thousand jobs; a firm with far more would need these fields as columns.
- A job title that names no subject ("Full Stack Developer") still counts against a candidate whose title does
  ("Senior Full Stack Java Developer": 47%). Leaving the title out then was asked and put off on 2026-11-16 (Q60);
  on one real posting it would move the score from 73 to about 84.
- The calculator reads text, not meaning: a job that is the same work under a very different title can score low.
  The lab tried an AI "decider" for that (2026-11-13); it isn't part of this (Q31).
