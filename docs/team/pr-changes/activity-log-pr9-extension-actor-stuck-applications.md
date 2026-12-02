# Activity log PR 9: the extension in Activity, a time zone choice, and stuck applications

Branch: `activity-log/pr9-extension-actor-stuck-applications`, from `main` (`d6e6504e`, 2026-12-01).
Owner: Mohammed Abdul Ahad Umamah ([umamah.md](../umamah.md)). Decided with Umamah on 2026-12-01; **for Abdul to
confirm** the `docs/02` §10 contract lines (no new field, one new filter value).

## 1. What the extension does shows as the extension

The Chrome extension names itself on every request with `X-BenchQ-Client: extension` (Arbaz's #169 sends it). The
backend reads it per request (`backend/auth/client.py`, set in `backend/request_log.py`) and the Activity entry says so
in the actor's name, with **no new column**:

| What happened | Actor on the entry |
|---|---|
| A person acts in the website | `Adnan Shaikh` (as before) |
| A person acts in the extension (adds a job, marks applied, saves autofill answers) | `Adnan Shaikh (Extension)` |
| The AI agent works for a person from the website (autofill answer, tailoring) | `AI agent (Adnan Shaikh)` |
| The same, started in the extension | `AI agent (Adnan Shaikh, Extension)` |

The person stays the actor (or the one the AI agent worked for), so the entry still counts towards them and their
manager. A tailored résumé's entry ("Tailored Base 2 for QA Engineer") is now the AI agent's for the person who asked,
from the website as well as the extension; the run remembers where it was started (`from_extension`), since it writes
its entry after the request is over. The header is the extension's own word: it labels an entry and grants nothing.

The actor dropdown has **Extension** (`actor_type=EXTENSION`): every entry whose actor name ends "(Extension)" or
", Extension)", whoever sent it. On the screen an AI agent row reads as its person, tagged AI, with "(Extension)".

`X-BenchQ-Client` is added to CORS's allowed headers, in case the extension's calls are not exempt from CORS.

## 2. Activity's time columns and time zone

- **Date and time** is the first column: the full date and time in the chosen zone, named ("28 Nov 2026, 11:42 PM
  IST"). **When** ("2 hours ago") is the last column.
- A **time zone** dropdown: IST (the default) or the firm's own time zone. It sets the times shown and where each day
  starts and ends for the From / To filter, the calendar's dots and "Today" (every read takes `tz=ist|firm`).
- The choice is remembered in the browser until changed; a link's `?tz=` wins for that visit.
- The Super Admin gets the dropdown when narrowed to one firm, team or person; across all firms it is IST.

## 3. Applications stuck in one status

- The dashboards show one notice (see "Stuck notice, changed 2026-12-02" below for how it is worded and placed). It
  opens Applications with `?stuck=<days>` (table view, with an "In this status" column), where a "Stuck after [n] days"
  field (1 to 3650) changes the days; it lives in the URL.
- The rule (`backend/applications/stuck.py`, `src/lib/derive/stuck.ts`, kept the same): full days (24 hours) in the
  current status, from the last status change when it led there, else from `applied_at`. Saved, Offer and Move on never
  count.
- Owner and Viewer: the whole firm. Manager: their team. BDE: their candidates, in a new "Needs attention" row at the
  top of their dashboard. `GET /api/applications?stuck_days=N` gives the API the same list.

## Tests

- Backend: `test_activity_extension.py`, `test_applications_stuck.py`, a tailoring-from-the-extension test in
  `test_resume_tailor_routes.py`; `test_activity_logs.py` (days are IST unless `tz=firm`, the actor lists have
  Extension), `test_cors.py`.
- Frontend: `stuck.test.ts`, `timezone.test.ts`, Extension cases in `actor.test.ts`, `rail.test.ts` and
  `use-activity-params.test.ts`; `dashboard-errors.test.ts` knows the BDE's new row.

## Review fixes and main (2026-12-01)

- `main` merged in, with Arbaz's #169: the extension now sends `X-BenchQ-Client: extension` on every call, so its
  actions reach Activity as "(Extension)".
- **A BDE gets Extension in the actor filter too** (CodeAnt): every reader's actor types end with `EXTENSION`, a BDE's
  being only that.
- **A malformed history date can't break the list** (CodeAnt): a last move whose `at` isn't a timestamp counts as no
  move (`pg_input_is_valid`, Postgres 16), so the count runs from `applied_at`. The website's DTO mapper already
  refuses such a date.
- **Tests** (CodeAnt): the move-back test moves Applied → Screening → Applied and counts from the move back; a new
  test for a bad history date; the days test is named for what it refuses (not a whole number from 1 to 3650).
- **Links keep only 1 to 3650 days** (CodeAnt): `?stuck=` in the Applications and dashboard URLs refuses 3651–9999,
  as the filter does, so a pasted 3651 is dropped instead of kept and ignored.
- **CI:** the two error lints list old code by line number. The CORS comment now sits on its own line's end, so
  `main.py` doesn't move; the one leftover in `routes_applications.py` that did (1040 → 1047) is renumbered.

## CodeRabbit's review (2026-12-01)

- **A name with its own brackets** ("Alex (QA)"): `ledger.agent_person` takes off only the wrapping's closing bracket
  (", Extension)" or ")"), so "AI agent (Alex (QA), Extension)" gives back "Alex (QA)".
- **One unreadable history date no longer stops the applications list** on the website: the DTO mapper leaves out a
  status history row whose time can't be read (`toIsoIfReadable`), as it does for the stage dates. The backend's
  stuck rule now counts from the last history row with a readable time too, so both sides skip the same rows and the
  dashboard's count still matches the list.

## Stuck notice, changed 2026-12-02

- The dashboard shows **one number, for the longest stuck**: "3 applications stuck in one status for 13 days", where 13
  is the most days any application has sat in its current status and 3 is how many are stuck that long
  (`stuckAttention`). Nothing shows when no application has been in its status a full day.
- It sits under "Whole firm" and **just above one box** that holds the period tabs and everything the period changes
  (the period doesn't move the notice), on the owner and manager Activity dashboards; the box's "nothing submitted this
  period" chips share the tabs' line, and the bench, queue and demand cards sit below the box. The dashboard's days
  field is gone (and `stuck` from the dashboard's URL). On the BDE dashboard it is the "Needs attention" row.
- Clicking it opens Applications with `?stuck=13`; the days are changed there, in the "Stuck after [n] days" field.
- Saved, Offer and Move on are still left out. The backend is unchanged.

## Status-age review fix (2026-12-02)

- Same-status email review confirmations record a human decision, but do not restart time in that status. The
  backend and website skip those entries when finding the last actual status change, keeping the existing
  `applied_at` fallback and unreadable-date handling.
- Regression tests cover repeated confirmations after 20 days, confirmation-only history, and a genuine later
  status change that starts a new clock.
- Validation: 1,112 frontend tests and all 16 backend stuck-application tests passed; typecheck passed; lint
  completed with two existing unused-variable warnings in the extension.
