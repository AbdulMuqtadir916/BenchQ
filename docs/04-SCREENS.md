# 04 — Screens

**Project:** BenchQ · frontend only
**Version:** 1.1 · 19 October 2026 (aligned with docs/07 v2, Phase L and §14 Admin)

Every route, its layout, its states, its permissions and its keyboard map. If a screen isn't in
here, it doesn't get built — propose it first.

---

## 0. Rules that apply to every screen

**Three states, always.** Skeleton while loading, empty when there's nothing, error when the
adapter throws. In a dev build, make mock calls fail from the browser console —
`window.__BENCHQ_MOCK_FAIL__ = ["candidates.list"]` (or `["*"]` for every call; clear it to recover;
`src/mocks/membership.ts`, inert in production builds) — and walk the app: every error state you hit
must already exist.

**Light first.** Light is the default render; dark is a preference the user opts into. Both are
first-class and both ship complete — but design and review in light, and treat dark as the theme
that must also be correct, not the one that leads. Given the 6:30 PM – 12:30 AM IST shift, expect
dark to get heavy real-world use, so it never becomes an afterthought.

**Density.** This is a production console, not a marketing site. Per design.md v3, default row height
is 36px, compact 32px, comfortable 44px. The setting persists per user in `localStorage`.

**Timezones.** Any timestamp that matters to a US-facing action renders as a `DualTimestamp` —
client-local time primary, IST secondary. Never show a bare UTC string.

**Permission rendering.** A control the current role cannot use is **not rendered at all**. Do not
render a disabled button as a hint that a feature exists. There are two exceptions, where the
disabled state *is* the message:

1. **The over-limit block** (docs/07 Q17, Q29): an action the role *may* take but the firm's plan limit
   blocks (add a member at the seat limit, add a candidate at the candidate limit) stays visible,
   disabled, with the reason inline (e.g. "Your plan allows 4 seats; 4 are in use.", §14.11). A role
   that may not take the action at all still sees nothing.

**Counts are derived.** Every number on every screen comes from `src/lib/derive/`. A fixture never
supplies a count.

---

## 1. Global chrome

### 1.1 AppShell

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Topbar  [account menu]    [⌘K search]   [shift clock] [notifications] [theme]│
├────────────┬─────────────────────────────────────────────────────────────────┤
│  Sidebar   │                                                                 │
│  Dashboard │                     route content                               │
│  Managers  │  (OWNER)                                                        │
│  BDEs      │  (MANAGER)                                                      │
│  Candidates│                                                                 │
│  Jobs      │                                                                 │
│  Apps      │                                                                 │
│  Outreach  │                                                                 │
│  Ledger    │                                                                 │
│  ───────   │                                                                 │
│  Settings  │                                                                 │
└────────────┴─────────────────────────────────────────────────────────────────┘
```

There is **no firm switcher** (a user belongs to one firm, docs/07 Q9; the firm comes from the URL) and
**no role switcher** (removed with the dev principal switcher, Q25). The **account menu** (user menu)
shows who is signed in — name, role, firm — and holds **Sign out**. In the admin shell (§14) it
shows the Super Admin, and the topbar has no notifications and no shift clock.

Sidebar: 208px expanded, 60px collapsed, 48px mobile icon rail, state in `localStorage`. Items carry live badge counts
(pending notification requests). Badges are derived, and a badge of zero is
hidden, not rendered as "0".

**Shift clock** in the topbar is not decoration. It shows current US Eastern time alongside IST and
how much of the 6:30 PM – 12:30 AM IST window remains. At 11:45 PM IST it turns amber. The BDE is
working against a clock; the product should acknowledge it.

Sidebar visibility by role:

| Item | OWNER | MANAGER | BDE | VIEWER |
|---|---|---|---|---|
| Dashboard | ✓ | ✓ | ✓ | ✓ |
| Managers | ✓ | — | — | — |
| BDEs | — | ✓ | — | — |
| Candidates | all | all | assigned only | all, read-only |
| Jobs | ✓ | ✓ | ✓ | ✓ |
| Applications | all | all | own only | all, read-only |
| Outreach | ✓ | ✓ | own only | ✓ read-only |
| Ledger | ✓ | ✓ | own actions | ✓ read-only |
| Settings → Firm | ✓ | — | — | — |
| Settings → Team | ✓ | ✓ | — | — |
| Settings → Templates | ✓ | ✓ | — | — |
| Settings → Preferences | ✓ | ✓ | ✓ | ✓ |

### 1.2 Command palette (`⌘K` / `Ctrl+K`)

One input, grouped results, arrow keys to move, `Enter` to run, `Esc` to close. Groups in order:

1. **Actions** — New candidate, Capture job, New application, Start outreach
2. **Candidates** — fuzzy over name, title, skills
3. **Jobs** — fuzzy over title, company
4. **Navigation** — every route

Recent items show when the input is empty. The palette is the fastest path to everything and it
gets built in Phase 1, not as a nice-to-have at the end.

### 1.3 Global keyboard map

| Key | Action | Scope |
|---|---|---|
| `⌘K` | Command palette | Global |
| `g` then `d` | Go to dashboard | Global |
| `g` then `m` | Go to managers (OWNER) | Global |
| `g` then `b` | Go to BDEs (MANAGER) | Global |
| `g` then `c` | Go to candidates | Global |
| `g` then `j` | Go to jobs | Global |
| `g` then `a` | Go to applications | Global |
| `J` / `↓` | Next row | Any list |
| `K` / `↑` | Previous row | Any list |
| `Enter` | Open focused row | Any list |
| `Space` | Toggle row selection | Any list |
| `x` | Select / deselect row | Any list |
| `/` | Focus the list's filter input | Any list |
| `T` | Tailor resume for focused job | Job feed, job detail |
| `A` | Mark applied | Job detail, application detail |
| `O` | Open outreach composer | Job detail, application detail |
| `N` | New (context-dependent) | Any list |
| `Esc` | Close panel / clear selection / go back | Global |
| `?` | Keyboard shortcut sheet | Global |

`?` opens a modal listing every shortcut available in the current context. Build it in Phase 1 and
keep it accurate — it's the cheapest documentation in the product.

---

## 2. Auth and onboarding

### 2.1 `/sign-in`, `/invite/[token]`

`AuthShell`: centred card, product mark, no sidebar. Invite-only, no public sign-up (docs/07 Q11).
Until real auth (Phase D), the form signs in against the **seeded accounts** in the mock layer (docs/03
§3.2: one per fixture user plus the Super Admin, one shared demo password; docs/07 Q25). The session is
shared by every tab (Q27). An unknown email, a wrong password and a deactivated account all get the same
error, "Email or password is incorrect.", so the page never reveals which accounts exist; a service
failure says "Couldn't sign in right now. Try again."

On success: a firm user lands on **`/{slug}/dashboard`** (an OWNER on first run on `/{slug}/welcome`,
§2.2); the Super Admin lands on **`/admin`**. **`returnTo`:** a guard that sends a signed-out visitor
here adds `?returnTo=<path>`. After sign-in it is honoured only if it is a same-origin path **and the
account that just signed in can open it** (`signInTarget`); otherwise — another firm's URL, `/admin` for
a firm user, an external URL — the account's own landing.

Build the states properly anyway: field-level validation, a submit-pending state, a form-level
error banner, and a "check your email" confirmation on the forgot-password request. These are cheap now and expensive
to retrofit.

`/invite/[token]` (07 P4) shows the inviting firm's name and the role being offered, the invite's email
(read-only) and the name the inviter gave (`inviteeName`, prefilled and editable, 07 Q31). The person
sets their name and a password (8+ characters) and accepts: the account is created and signed in (any
other account in this browser is signed out, Q27); an OWNER lands on `/welcome` and makes an
ONBOARDING firm ACTIVE; a staff invite lands on `/admin`. Every other state has its own screen with a
way to sign in: **invalid** (unknown or replaced token — says nothing about any invite), **expired**
("ask the person who invited you to resend it"; resending is the inviter's action), **revoked**,
**already accepted**, and **workspace suspended** (blocked, the invite stays pending, Q28). The link
comes from "Copy link" on a pending invite (admin users tab, owner card, staff invites); a resend issues a
new token and the old link stops working.

### 2.2 `/welcome` — onboarding wizard

Four steps, progress rail on the left, back/next, resumable (step index in `localStorage`).

1. **Firm** — confirms the firm the Super Admin created (§14.4): name, timezones, shift window
   (defaults to 18:30–00:30 IST), each editable here
2. **Invite team** — email rows with role selects; skippable. **Waits for Phase M** (the firm-side
   invite flow, docs/07): until then the wizard skips this step
3. **First candidate** — name, title, work authorisation, resume upload (drop zone simulates a
   parse with a 3s progress state, then shows the extracted fields for review)
4. **Done** — three suggested next actions, routes to dashboard

The resume-parse simulation in step 3 shows the extracted fields as "Filled from résumé" until the person edits
them. Nothing is verified or unverified: the person reads them over and creates the candidate.

---

## 3. `/dashboard`

Role-dependent. Same route, four compositions; OWNER, MANAGER and VIEWER also have the Activity tab (§3.5).

### 3.1 BDE view — "tonight"

The BDE's dashboard answers one question: *what do I do next?*

```
┌─────────────────────────────────────────────────────────────┐
│ Tonight · 4h 12m left in shift          [Start a run ▸]     │
├──────────────┬──────────────┬──────────────┬────────────────┤
│ Applications │ Interviews   │ Responses    │ Candidates         │
│ 23 / 40      │ 7 due        │ 3 new        │ 6 assigned     │
│ ████████░░   │              │              │                │
├──────────────┴──────────────┴──────────────┴────────────────┤
│ My candidates (6)                                            │
│ ┌──────────────────────────────────────────────────────────┐ │
│ │ Adnan Khan · Sr. Java Dev · H1B   12 apps  2 int  ●●●○○  │ │
│ │ Priya Raman · Data Eng · GC        8 apps  1 int  ●●○○○  │ │
│ └──────────────────────────────────────────────────────────┘ │
├──────────────────────────────────────────────────────────────┤
│ Queue — highest-match jobs not yet applied                   │
│ [job row]  [match 87]  [T tailor] [A applied] [O outreach]   │
└──────────────────────────────────────────────────────────────┘
```

The **queue** is the centre of gravity. It's a keyboard-driven list: `J`/`K` to move, `T` to
tailor, `A` to mark applied, `O` to open outreach, `Enter` for detail. A BDE should be able to work
twenty jobs without touching the mouse. Time the interaction yourself — if it takes more than two
keystrokes per job to progress, the design is wrong.

"Start a run" opens focus mode (§9).

**Empty:** no candidates assigned → a single card pointing at the manager. No jobs in queue → an
illustration and a "capture jobs" action.

### 3.2 MANAGER view — "the floor"

Same shell, different content. Team throughput today versus the trailing seven-day average, a
per-BDE strip (applications, responses, interviews, offers), candidates with no
applications in 48 hours flagged in amber, and the pipeline funnel. Every per-BDE row clicks
through to that BDE's filtered application tracker.

This is the transparency feature made concrete. The manager should be able to answer "who is
behind, and on which candidate" in under five seconds of looking at this screen.

### 3.3 OWNER view — "the business"

Manager content plus offers this quarter, time to an offer, and
seat / usage against plan. Read-only rollups; the owner drills into the manager views for detail.
The usage card is **"Seats used x / seatLimit"** with the breakdown "N users + M pending": a seat is an
active user or a pending, unexpired invite (A1). It comes from `deriveFirmUsage` on the firm's users,
invites and candidates, the function `/admin` uses, so the firm number never disagrees with `/admin`'s
(07 M3, asserted in `seats-agree.test.ts`). The invites query is one of the rollups group's reads.

### 3.4 VIEWER view

Manager view with every action stripped. No buttons in the DOM, not disabled buttons.

### 3.5 The Activity tab (07 Q60)

The OWNER and a VIEWER have two tabs, kept in the URL (`?view=finance|activity`): their overview (§3.2, §3.4) and
**Activity**. A MANAGER has the Activity dashboard only (§3.5b). Activity drills from the firm to a manager's team to one BDE (`?manager=`, `?bde=`; `Esc` goes up a
level), with a period of 24 hours, 7, 30 or 90 days (`?period=`). The OWNER and a VIEWER start at the firm; a MANAGER
starts and stays at their own team, with no way up.

- **Firm:** what needs attention (chips); applications, interviews and offers with their shape and change against
  the period before; bench placed as a meter; the pipeline funnel with the share that made each step; managers ranked;
  bench aging in three bands with the longest waits; open jobs by role against the bench; time between stages; job
  sources (from Analytics); every BDE in one table.
- **Manager's team:** the same tiles; submissions by BDE, stacked; the queue waiting for a BDE; one card per BDE with
  their workload against the firm's capacity; the funnel, bench aging, stage speeds and demand for the team.
- **BDE:** the last 24 hours against an ordinary day (a ring); where their applications are now; each candidate's
  furthest stage, today's count and a quiet flag; the funnel and bench aging.

**Every count opens its records**: a tile, funnel stage or stage count opens `/applications` filtered (`status`,
`reached` (Applied to Offer), `period` with `by` (submitted, heard back, interview, offer), `manager`, `bde`, `candidate`); a bench band, a role or a queue opens `/candidates`
filtered (`status`, `bench`, `manager`, `bde`, `role`, `assignment`). The lists show the filters as removable chips with
**Clear all**, and use the dashboard's own counting rules (`src/lib/derive/list-filters.ts`), so the list always shows the
number that was clicked. People open their own level of the dashboard; candidates open their profile. Two cards do not
link: **job sources** (the lists have no source filter) and **time between stages** (a duration, not a set of records).

### 3.5b A manager's dashboard (07 Q62)

A MANAGER's dashboard is the Activity dashboard only: no floor, no tab buttons. Next to the BDE cards is a bar chart of
how far each BDE's applications of the period got (applied, shortlisted, interview scheduled, offer, counted like the
pipeline: each is the applications that reached that stage, a skipped stage included). Opening a card or a bar goes to that BDE's dashboard.

### 3.6b `/bdes` — MANAGER (07 Q62)

The manager's own BDEs as a table (workload, candidates, applications, responses, interviews, offers for the
period), with a name search (`?q=`) and the period (`?period=`). A row opens that BDE on the dashboard. Skeleton, empty
(none yet / no match) and error states.

### 3.6 `/managers` — OWNER (07 Q60)

Search by name (`?q=`), and **Table** or **Cards** (`?view=`). Each manager: active or not, BDEs, candidates, the queue
waiting for a BDE, and their team's applications, interviews and offers in the last 30 days. Opening one goes to
the dashboard's Activity tab at that manager's level. Skeleton, empty (none yet / no match) and error states.

---

## 4. Candidates

### 4.1 `/candidates` — list

Toolbar: search, filters (status, work auth, employment type, assigned BDE, skills), density
toggle, view toggle (table / cards), `New candidate`.

Table columns: name + avatar, title, work auth chip, status, assigned BDE, applications (30d),
active applications, interviews, last activity, match-ready resume count. Sortable, multi-select
with a bulk bar (reassign, change status, export CSV).

A BDE sees only assigned candidates and the assigned-BDE filter is hidden for them — there's
nothing to filter by.

**Hierarchy (07 Q40–Q47, `docs/candidate-onboarding/`):** a candidate has a manager and at most one BDE. The BDE
column shows the BDE, or a **"Needs a BDE"** tag when the candidate waits in its manager's queue; an
`?assignment=needs-bde` filter lists that queue (onboarding module 05). A MANAGER sees their team's candidates only
(module 03). Bulk reassign comes later: the list has no multi-select yet.

**Empty:** first-run illustration + `Add your first candidate`. Filtered-to-nothing is a *different*
empty state with a `Clear filters` action — don't reuse the first-run one.

### 4.2 `/candidates/new`

**Replaced by the five-step new-candidate flow** (07 Q48–Q49): résumé → basic details → work and rate → preferences →
assign, then a done screen. The specification, the designs and the build plan are in
[`docs/candidate-onboarding/`](./candidate-onboarding/README.md) (modules 04 and 05). Until module 05 lands, the
single form described here before stays in place.

Q49: the backend parses the résumé and saves nothing until the candidate is created; parsed fields show
"Filled from résumé" until edited. There are no claim states (dropped 2026-11-05), so there is no "Mark as reviewed".

### 4.3 `/candidates/[id]` — detail

The page a BDE lives in for one candidate. It answers, in order: *what needs me now*, *where does
every submission stand*, *what did recruiters say*, *where do I submit next*.

**Header.** Initials avatar, name, work-auth chip, candidate status, role · location · years ·
target rate, availability and relocation. The owning BDE shows to managers and owners only — a BDE
looking at their own candidate doesn't need it. Actions: `Find jobs` (runs the matching
sequence inside the Jobs tab — never navigates away) and `Build resume`. Since job search PR 3 (docs/02 §6.z) `Find
jobs` is the candidate's BDE's only and really searches, for the candidate's main role (else the first target role):
under it, the work day's usage only ("17/50 jobs · 3/20 searches · 2/20 added manually · resets 6:30 PM IST", the
reset in the firm's time zone; since 2026-11-17 no per-source, seen-again, over-limit or left-out counts), plus a note
only when the last search failed or a source didn't answer ("LinkedIn didn't answer: try again"); disabled with the reason when there is no role, no résumé country, or the
day's searches are used. Below it, the derived
stat strip (applications, active, interviews, offers, response rate, days on bench); **every stat
is a button** that opens the tab behind it.

**Tabs** — sticky under the top bar, selection slides between tabs, the active tab is kept in the
URL (`?tab=inbox`) so back/forward and shared links work. Arrow keys move between tabs. Counts
show on Applications and Resumes; a dot marks Overview and Inbox when something is new.

| # | Tab | Why it sits here |
|---|---|---|
| 1 | **Overview** | What needs the BDE tonight, then the pipeline and the facts he quotes on calls |
| 2 | **Applications** | Where every submission stands — the working board |
| 3 | **Inbox** | What recruiters said, matched to applications, with suggested status updates |
| 4 | **Jobs** | Where to submit next, ranked for this profile |
| 5 | **Resumes** | What to submit — the base résumés, their versions and the copies tailored from each |
| 6 | **Additional candidate details** | Every onboarding answer that isn't on the résumé (07 Q66, 2026-11-14), edited in the new-candidate flow's own fields |
| 7 | **Documents** | What vendors ask for: visa papers, ID, certificates, screening answers. **Planned to be dropped** (see Documents below) |
| 8 | **Activity** | The audit trail a manager opens |

There is no separate Profile/Record tab: it duplicated the base résumé and left the BDE unsure where to fix a line.

#### Overview
Left: **Needs your attention** — upcoming recruiter calls and interviews, recruiter emails whose
stage the pipeline hasn't caught up with (one-click *Move to …*), 
"connect the inbox" when it isn't, and visa / ID / certificate files expiring within 60 days. Five show, the rest behind
*Show more*; resolving one animates it out. Then **Pipeline** (current count per stage, animated
bars, each row opens the board) and **Latest from recruiters** (four newest emails, or the connect
prompt). Right: **Submission facts** (work authorization + validity, rate and floor, availability
and notice, employment types, relocation, the target role — read-only since 2026-11-14 (07 Q66): *Edit* opens the
**Additional candidate details** tab for whoever may edit them), **Base résumé** (its name, newest version and how many tailored copies hang off it, with *Open*), **Best new matches**.

#### Additional candidate details
Decided 2026-11-14 (07 Q66). What onboarding asked that isn't on the résumé, in the new-candidate flow's own fields:
**Role** ("Marketed as", years), then the flow's step 3 (work authorization and its expiry, engagement types, target
rate and floor, available from, notice) and step 4 (the target role, **read-only**; work setting; preferred locations;
relocation; industries; deal breakers; notes for the BDE). The target role and the extra search titles are fixed once
the candidate is added (07 Q68, 2026-11-18); the titles show, read-only, in a *Job search* card to the OWNER and a
MANAGER only, never to the BDE. The same rules as onboarding: a place for the job search (the résumé's city and state,
or a preferred location; the hint says which the search will use).
*Save details* and *Discard changes* sit in a bar at the bottom, enabled once something changed. Edited by the
candidate's BDE once one is assigned, before that by the OWNER and the candidate's MANAGER (the résumé rule); everyone
else sees the same details read-only, with a line saying who edits them.

#### Applications
Toolbar: *Active / All* and *Board / List*, plus a one-line summary. When emails suggest updates, a
violet strip lists them as one-click chips. **Board** — the shared `ApplicationBoard`: one column
per stage, drag one stage forward (anything else snaps back with the reason), a read-only *Closed*
column under *All*. Cards show role, company, the latest recruiter email as a chip, days in stage
(amber at 3, red at 7) and the owner. **List** — role, company, status, six-dot stage
progress, latest email, applied date. Enter or click opens the **application drawer**: stage
progress with dates, the suggested update, *Move to next stage* / *Mark not selected*, the
**resume sent** (the exact version the client received — master or tailored, template, ATS, with a
warning when the resume has been edited since), every matched email, and a link to
`/applications/[id]`.

#### Inbox
The candidate's Google account, connected by the BDE (candidates apply from their own address).
Not connected → a connect card: what it does, a read-only consent step, then a staged first sync
("Connecting → Reading → Matching to N applications → Found N updates"). Connected → address, last
sync, *Sync now*, *Disconnect*; filter chips with counts (All, Needs update, Interviews,
Shortlisted, Calls, Offers, Not selected); list + reader. The reader shows the proposed call or
interview time (IST, relative), the matched application with its progress, and either *Move to …*
or "pipeline is up to date". Nothing changes on its own — every update is confirmed.

Signals detected per email: `SHORTLISTED`, `CALL_REQUEST`, `INTERVIEW_SCHEDULED`, `ASSESSMENT`,
`OFFER`, `REJECTED`, `CONFIRMATION`. A suggestion is **derived**: it exists only while the
application's stage is behind the stage the email implies.

#### Jobs
The profile-locked job explorer: the candidate's own jobs (job search PR 3). `Find jobs` plays the matching sequence (read profile → filter by
work authorization → score → rank) with real counts, then the ranked list staggers in. While the candidate's search
runs, the last step holds on "Searching for new jobs…" until it ends; Skip opens the list and the search goes on.
A job whose work authorization is unknown (a searched job's) is shown, never filtered out.
**Since 2026-11-14 (docs/02 §6.w):** the list holds every job the candidate has, 50 first and 10 more with each **Load more**,
sorted and filtered by the backend; it opens at "Any score", best Match first, and a score held at 40 says why on
hover ("Held at 40: no C2C…"). Beside **Find jobs**, the BDE picks where to search: the résumé's city and state, a
preferred location, or Remote.
**Since 2026-11-16 (docs/02 §6.w, Q53, Q56):** beside the place, the BDE also picks the source, Indeed (first) or
freehire.me. The job lists show only jobs posted in the last 14 days. (The source filter's opening order changed on 2026-11-21, below.)
**Since 2026-11-16 (Q75–Q86):** LinkedIn is the third source in both lists. A LinkedIn job shows "—" for its Match until
its posting arrives on the first open (a loading bar, then the text); "Open on LinkedIn" is there at once. The
result line also counts "N left out: level".
**Since 2026-11-17 (Q90–Q124):** no source picker: the place dropdown lists places only, as before ("Austin, TX",
each preferred location, "Remote (anywhere in the US)"); a city is searched on-site or hybrid by the candidate's work
settings, never shown; one click asks every source that mode names; the header names only a source that didn't
answer (each source's count shows on the Jobs list's source filter). The Jobs list has a **Day and
batch** picker (2026-11-17, Q152–Q174): the candidate's Days, newest first ("Day 3 · Nov 17–18", counted from their
assignment to their BDE in the firm's work days; picking a Day lists all its batches), each Day's batches under it
("Batch 4 · 7:42 PM", numbered on across Days), "Earlier searches" (before this assignment, by date and time), then
"All days"; it opens on **All days** (decided 2026-11-22), and changing the candidate returns to it. The OWNER and MANAGER also see the empty Days, folded ("Days 2–39 · no
searches"), never pickable; a BDE sees only Days with work. The source filter shows each source's count and one source
at a time (2026-11-21; a search still asks every source). It opens on freehire.me, else Indeed, else LinkedIn, else the
first other source with jobs, and opens that way again when the candidate or Day changes. A pick is kept in the URL
(`?source=`).
LinkedIn jobs show LinkedIn's own page in the pane (the extension), and tailoring one asks for its posting.

#### Resumes
This candidate's résumés as a collapsible tree (the same component as the Resume Builder library): each **base**
is a folder showing its versions, and the **tailored** copies made from it grouped by job. The active base starts
open and the others closed; a hidden base sits in a "Hidden" row for the assigned BDE only. Clicking a version or a
tailored copy opens that exact one in the studio. **Names** (decided 2026-11-05, derived, never stored;
`src/lib/derive/resume-name.ts`): a base is `<Candidate> · <Role> · Base 2` (the role is the base's newest headline up
to its first "|", else the candidate's "Marketed as"), a version adds `· v3`, a tailored copy is
`<Candidate> · <Company> – <Job title> · v2`, and the studio's title and its PDF file
(`Candidate-Name_Role_Base2_v3`) use the same name. Deleting asks only "Do you want to delete <name>?". Above the tree, the assigned BDE has **Upload résumé** (a later
résumé becomes a new base, the one in use; the same file again names the base it already is, offers a hidden one
back, or brings a deleted one back). Row actions, by who may (07 Q55): **Use this base** (pick), **Use as base** on a
version after v1, **Delete** on a base or a version (the backend's warning first; a base in use is hidden, and "also
delete what nothing uses" asks a second time), **Show again** on a hidden base.

#### Documents
> **Planned to be dropped (Abdul, relayed by Zuhair 2026-11-07):** the candidate's Documents section — uploading visa copies, ID, certificates and other files, and the Screening answers panel. It may come back in a later version, not now. Nothing is removed yet: its owners remove it (the tab, its adapter, hooks and mocks; `docs/team/abdul.md` §3). Don't build on it.

Left: an upload area (drop or browse; the type is detected from the file name and can be changed;
expiry is asked for visa, ID and certificates), then files grouped by type — work authorization,
identity, resumes, certifications, education, employment letters. Each row: title, file, size,
added, an expiry badge (expired / expires in N days / valid to), *Copy link*, and remove with an inline confirm. An amber banner lists
anything expired or expiring within 60 days. Right (sticky): **Screening answers** — the
candidate's saved answers to standard vendor questions, each with *Copy*, plus *Copy all*.

#### Activity
Status changes and recruiter emails, newest first, grouped by day under sticky day headers, with
actor ("Adnan Khan" / "Automated"). Filter: Everything / Status changes / Emails. Any row opens its
application.

---

## 5. Jobs

### 5.1 `/jobs` — feed

Two panes: filter rail (240px) + virtualised list. Filters: candidate context, match score range,
work-auth fit, client type, remote mode, rate, posted within, source type, hide already-applied.

**Candidate context is the important control.** Selecting a candidate at the top of the rail
re-scores the whole feed against that candidate and enables `T` / `A` / `O` on every row. Without a
candidate selected, the feed is just a list; with one, it's a work queue.

Row: title, company + verification badge, location + remote mode, rate, posted age, source chip,
`MatchScoreBar`, and inline actions. Selecting a row opens a peek panel on the right without
leaving the list — the BDE evaluates most jobs without ever navigating.

Virtualise past 100 rows. 500 rows must scroll at 60fps.

> **Built 2026-11-14 (docs/02 §6.w):** the toolbar's search, candidate, source, work mode and score filters and the
> sort are the backend's request, so the list is every job they match, 50 first and 10 more with each **Load more**, and the
> header counts all of them. With a candidate picked, each job shows their **Match** (docs/team/ats-score.md), best
> first, starting at "Any score"; a score held at 40 says why on hover. The single job page's picker lists only the
> candidates who have the job, and a search's job is labelled "Indeed".

**Empty:** no jobs captured → a card explaining the two capture paths with a link to `/jobs/capture`.
Filtered to nothing → clear-filters state.

**Tailoring (tailoring part 3, docs/02 §8.3).** With a candidate picked, their BDE gets **Tailor** in the job pane
(the same control on the job page opened for that candidate, and as the sparkle in the dashboard queue): a picker
beside it lists the candidate's visible bases' versions (default the active base's v1; a version whose base is hidden
is shown unavailable with the reason). "Tailor again" plus **Open tailored** once a copy exists for that base and job;
dimmed while that tailoring runs; a refused start says why in one line. **The tailoring panel**, on every firm page
(the studio and Focus mode included), lists the BDE's tailorings running or finished in the last 30 minutes: the open
one with its real step and timer, the rest as rows (step and timer, or **Open**, or the reason and **Try again**);
**Hide** folds it to a pill, **×** dismisses a finished row. Nothing shows for someone with no tailorings.

### 5.2 `/jobs/capture`

> **Since job search PR 3 (docs/02 §6.z):** one form, the candidate's BDE's only: the candidate (one of theirs), the
> job URL, title, company, location (optional) and description, the fields the backend keeps. The same job again for
> that candidate links to the one they have. The tabs below were the earlier design.

Three tabs.

**Paste** — a textarea that accepts a URL or a raw job description. On submit, a 2–4s parse
simulation, then a review form with the extracted fields, side by side with the
source text so the BDE can check the parse. Confirm to save.

**Bulk paste** — multiple URLs, one per line. A progress list with per-row status (queued →
parsing → parsed → duplicate → failed). Duplicates surface the existing job with a "view" link
rather than silently dropping.

**Extension** — an install/status panel. Not connected to anything in this repo; renders the
"not installed" and "connected" states from a store flag.

Dedup runs on capture. A duplicate shows a comparison card: what you pasted, what already exists,
and a choice of merge or keep separate.

### 5.3 `/jobs/[id]`

Header: title, company, verification badge, source chip with legal basis, posted and captured
timestamps. Two columns: description with matched requirements highlighted, and a right rail with
the match panel (`ScoringRecord` — requirement-by-requirement HAVE / MISSING / ADJACENT), company
card (H-1B / LCA data, client type, prior applications from this firm), and the action stack
(`Tailor resume`, `Mark applied`, `Start outreach`, `Save`, `Dismiss`).

**For one candidate (`?candidate=<id>`, 2026-11-12).** A link from a candidate's screen (the dashboard queue, the
candidate's matches, the job pane, a capture) names the candidate. The page then reads that candidate's own job
(another candidate's is not-found), shows "For <candidate>" instead of the scoring dropdown, and acts for them.
Opened without one (⌘K, "All candidates"), the dropdown only scores. **Only that candidate's jobs (Zuhair, 2026-11-12).** A screen about one candidate reads only that candidate's jobs (`useJobs({ candidateId })`, the backend's per-candidate read); each job's id is that candidate's own posting. Only screens that span candidates (the Jobs page's "All candidates", the owner's dashboard, ⌘K) read more than one candidate's.

If the match is `LIGHT` depth, the panel shows a `Run full analysis` action that upgrades it —
matching the JobNavigator cost-control split. The upgrade is an AI simulation per
`03-MOCK-DATA.md §5`: staged progress, 2–5s.

---

## 6. Resume builder — `/resumes` and `/resumes/[id]`

**Library — `/resumes`.** Every résumé in the firm as a collapsible tree: candidate → **base** → its versions, and the
**tailored** copies made from that base, grouped by job. A row carries the version number, who saved it and when;
a base's folder line says how many versions and tailored copies it holds. Bases start closed. Search, a candidate filter and a "show
tailored" toggle sit above the tree, and the same row actions as a candidate's tab. There is no page action: a later
résumé is uploaded on the candidate's page. Clicking a version or a tailored copy opens that exact one in Builder
mode; **View** opens it in Viewer mode. The studio's URL names the version.

**The studio — `/resumes/[id]`.** Opens full screen, outside the app shell: no sidebar, no top nav.
A close button (and `Esc`) returns to wherever it was opened from. `?mode=view` opens in Viewer mode;
`/resumes/new` starts a new resume from a candidate's record or blank, and
`/resumes/new?upload=<file>` opens a parsed upload. Its tabs are **Builder**, **Viewer** and, on a saved version,
**Autofill answers** (`/resumes/[id]/autofill`, below). A switch to or from Autofill answers replaces the URL, as a
save does, so the history holds one entry for the studio: close goes back to the page that opened it, never to another
tab. Opened directly (a new tab, a link from the extension, a reload), close goes to the Resumes library instead of
leaving BenchQ. The bar's two sides share the room the tabs leave; the actions never shrink and the name gives way
first, so nothing overlaps. Labels fold into their icons as the window narrows (Tailor below 1280px, Export below
1024px, the tabs and Save on a phone). The Autofill tab keeps Save and drops Tailor and Export, which act on the page.

```
┌ ✕ │ Base [Base]   [ Builder | Viewer | Autofill answers ]   Unsaved changes [Save]  [Export ▾]                    ┐
├──────────────────────────────┬─────────────────────────────────────────────────────────────────┤
│ ▸ Header                     │ Template ‹ Classic Serif ▾ ›   − Fit · 91% +   2 pages · Letter  │
│ ▸ Summary                    │ ┌─────────────────────────────┐                                 │
│ ▾ Experience (4)             │ │  live page, chosen template │                                 │
│    ▸ Sr. Java Dev · Acme …   │ │  page-break guides          │                                 │
│ ▸ Skills (7)                 │ └─────────────────────────────┘                                 │
├──────────────────────────────┴─────────────────────────────────────────────────────────────────┤
│ 92 words                                                                                        │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Section order** (every template, the Builder form and the Viewer outline; decided 2026-11-06,
  `src/lib/resume-doc/section-order.ts`): header, then Summary, Skills, Experience, Awards, Projects, Education,
  Certifications. Two Column keeps contact and skills in its side column; the rest follow the order in the main one.
- **Builder mode** — collapsible section forms on the left (Header, then the sections in that order), live page on the right: every field of the parser's strict format
  but languages (kept, never shown). The header has the name, title, email, phone, city, state, country, LinkedIn
  and GitHub; the name, email and work authorization are shown read-only (the profile's; the name and email are fixed
  once the candidate is added, 07 Q68, so the page shows them but never edits them either). A job has its printed dates and its start,
  end and "current role"; projects and jobs have bullets. Rows reorder and remove in place. Enter in a bullet starts
  the next one.
- **Save** — explicit (no autosave; `⌘S`). It makes the résumé's next version and the studio moves to it; if another
  version was saved meanwhile, the notice says so. Saving v2 or later of a base asks **"Use this as the base?"**.
  The header's name and email are required. Closing with unsaved edits asks "Discard unsaved changes?". The design
  (template) is a view choice and isn't saved; the résumé's name isn't edited here.
- **Viewer mode** — the page itself, centered, with a slim outline rail. Click any text to edit it
  where it sits. Selecting text raises a floating toolbar: bold, italic, underline and
  **Ask AI** (improve wording, make concise, add measurable impact, fix grammar; `⌘J` opens it).
- **Templates** — six styles (Classic Serif, Modern, Minimal, Executive, Compact, Two Column). The
  ‹ › arrows (or `[` `]`) step through them; the name opens a strip of live thumbnails rendered from
  this resume's own content. The page is always white in both themes — it is the printed document.
- **AI output** — a rewrite from the selection toolbar flashes the text it changed. The studio doesn't tailor: a
  tailoring starts from a job (§5, tailoring part 3 Q2).
- **Export** opens a menu (arrows, Home / End, Esc). **Export PDF** prints a clean copy of the page through the browser's
  print dialog. **Export Word** downloads the saved version as an editable `.docx` in the design on show (docs/02 §8.2);
  with unsaved edits, or on a new draft, the status bar says why not yet.

**Export.** Any résumé that is not deleted can be exported (no claim states, no export block).

**The Autofill answers tab — `/resumes/[id]/autofill`** (07 Q6, Q13; docs/02 §8.4). The studio's third tab, with its
access; also opened from **Autofill** on each version of the résumé tree. It shows what the extension fills on
application forms from this version, every question once, by topic:

```
┌ ✕ │ Base [Base]   [ Builder | Viewer | Autofill answers ]                     Saved [Save] ┐
│ Topics          │ Autofill answers                                                                            │
│ ⚠ Needs a look 1│ What the extension fills on application forms from this resume version…                        │
│ Contact  •    5 │ 31 of 37 questions answered ▓▓▓▓▓▓▓▓▓▓▓▓░░░                             6 not answered yet │
│ Location      3 │ [All 37 | To answer 6 | Needs a look 1 | Yours 2]                     [🔍 Search questions  /] │
│ …               │ ┌ Contact 5 · 1 to answer ───────────────────────────────────────────────────────────────┐ │
│ Your questions 2│ │ What is your GitHub profile URL?                                [To answer] [+ Add answer] │ │
│                 │ │ Not answered · The resume doesn't say. Forms that ask this are left to you…             │ │
└─────────────────┴────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Topics**, in this order: **Needs a look** (an answer of the user's that the résumé or the profile replaced, 07 Q15:
  "Your answer “Texas” was replaced when the resume changed it to “TX”", with **Keep mine** and **Use the new one**),
  Contact, Location, Work authorization, Experience, Education, Skills and languages, Rate and preferences, Other
  questions (a key added later), and **Your questions** (the user's own, oldest first, with their other wordings, **Add
  a question**, **Edit** and **Delete**, which asks first). Each topic is a card with its count and how many are still to
  answer; on a wide screen a side rail lists the topics and jumps to them.
- **A row** is the question, then the answer as the extension writes it on a form (Yes/No, 12/01/2026, $85/hr, "14 days"
  or "Immediately"; a list as tags, the first 12 then "Show all"; a list of records — the work history, education,
  projects, awards — as two lines each, the first four then "Show all"), then where it comes from ("From the resume",
  "From the candidate's profile", "Counted from the work history"). The user's answer shows **Yours**, BenchQ's answer
  under it and **Reset**; an unanswered one shows **To answer** and **Add answer**; a list of records is changed in the
  résumé itself (07 Q42): **Edit in Builder** opens its section on the Builder tab.
- **The top:** how many questions are answered (counted from the answers, never stored), and the filters **All**,
  **To answer**, **Needs a look**, **Yours** with their counts and a search over the questions,
  their other wordings and the answers. The filter and the search are in the URL (`?show=`, `?q=`) and stay in view while
  the list scrolls.

Each answer is edited in the control its type takes: a line, a box (the summary, the user's own questions), one item per
line for a list, a number, a date, Yes/No. A card's **Edit section** opens every answer in it the user may change at once
(no edit control on each answer, 2026-12-10); the footer's **Save changes** saves them and **Cancel** closes the section.
There the name and email show disabled, with "Name and email are managed by the candidate profile." Degree, field of
study, school, graduation year and GPA aren't listed: they come from the Education records (2026-12-10). A change is saved to this version only, never to the résumé's other
versions (decided 2026-11-11; the save sends `only_this`). A save's outcome shows in the studio's status bar; a 409 (an answer changed meanwhile) shows a note with **Reload**. With unsaved résumé edits, a note says the
answers come from the last saved version. Editing follows `canChangeResume`; a viewer and a support view read, with "You
can view these answers. The candidate's BDE changes them." Keyboard: `J`/`K` move through the questions, `Enter` opens
the focused one's section for editing, `Enter` saves a one-line answer and `Ctrl+Enter` a box, `/` searches, `Esc` cancels an edit (in an open section it
puts the answer back; elsewhere focus goes back to its row) and, outside one, closes the studio. States: a skeleton in the tab's shape while it loads, an error with
retry, not-found for a missing version or one outside the user's scope, an empty filter or search ("Every question has
an answer.", "No question matches …" with **Show every question**), and "No questions of your own yet." for an empty
**Your questions**.

---

## 7. Applications — `/applications`

Three views over one dataset, toggled in the toolbar, selection preserved across the switch.

### 7.1 Kanban
Columns per `ApplicationStatus`. Cards: candidate, job, company, days in stage, owner,
owning BDE. Drag between columns transitions status optimistically and writes a ledger event; an
invalid transition snaps back with a toast naming why. Column headers carry derived counts and
column WIP is visible at a glance.

### 7.2 Table
TanStack Table, virtualised, grouping by candidate / BDE / company / status, column visibility and
order persisted, CSV export of the current view. This is the manager's view.

### 7.3 Calendar
Month and week. Applications on their submitted date, interviews on their scheduled date,
follow-ups on their due date. Click any item for the peek panel. Useful for spotting the days
nobody worked.

### 7.4 `/applications/[id]`
Header with candidate → job → company and the current status. Body: the status timeline with dual
timestamps and actor, the resume version used (with a link to the exact version, not the latest),
the outreach thread, follow-ups, screening answers pulled from the Q&A bank, and notes.

Status changes happen here or on the kanban; both write the same ledger event.

---

## 8. Outreach and ledger

### 8.1 `/outreach`
Left: contact list per application. Right: composer with template
selection and merge-field preview. Sent items show channel, timestamp, and result.

There is no sending in this repo. "Send" logs the outreach locally and advances the mock thread.

### 8.2 `/followups` — removed (removed, 07 Q61, 2026-11-10)
It ran on demo data only and its actions saved nothing. The page, its sidebar item, `g f`, the dashboard
numbers and the board's "Follow-up in" line are gone.

### 8.3 `/analytics` — removed (07 Q60, 2026-11-10)
Its funnel, per-BDE numbers and job sources moved to the dashboard's Activity tab (§3.5). The route is gone.

### 8.4 `/ledger`
Append-only, immutable, virtualised. Filters: actor, entity type, action, date range. Row: dual
timestamp, actor, action, entity, and a diff expander showing before and after. No edit, no delete,
no exceptions — the ledger is the thing the manager trusts.

---

## 9. Focus mode

Triggered by "Start a run" on the BDE dashboard. Full-screen, chrome hidden, one job at a time
against the selected candidate:

```
┌──────────────────────────────────────────────────────────────┐
│ Adnan Khan · job 7 of 24 · 18 min elapsed        [Esc exit]  │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│   Sr. Java Developer · Acme Corp · Remote · $75/hr C2C       │
│   Match 87 — 9 of 11 requirements                            │
│   [requirement chips]                                        │
│                                                              │
│   [T] Tailor    [A] Applied    [O] Outreach    [S] Skip      │
└──────────────────────────────────────────────────────────────┘
```

The queue is the selected candidate's own jobs, read again when the candidate changes (2026-11-12: only that
candidate's jobs). While they load it shows a skeleton; a failed read shows the error with Retry; a candidate with no
unapplied jobs shows "No jobs to work".

**The BDE's only** (07 Q64). **T** starts a real tailoring of the active base for this job and moves on at once; it
runs in the tailoring panel. A refused start says why under the actions. On the last job T waits for the answer, so
a refused start keeps that job open with the reason. The summary's "Tailored" counts the run's tailorings that saved a
résumé, and says how many are still tailoring.

Single keystroke per decision, auto-advance, progress across the top. `Esc` exits and returns to
the dashboard with a session summary: jobs reviewed, applications logged, time spent.

This screen is the time-compression feature in its purest form. If it works, the product works.
Build it in Phase 5, after the pieces it composes are solid — but design everything before it with
the knowledge that it exists.

---

## 10. Settings

| Route | Role | Content |
|---|---|---|
| `/settings` | all | No content: redirects to the first section the role may open (docs/07 Q1) |
| `/settings/firm` | OWNER | Read-only: the firm's name and timezones (a Super Admin changes them), and a Plan and usage card: BDE seats and candidates against the plan's limits (07 Q59, Q63). There is no BDE capacity. One exception: a **Work hours** card the OWNER changes (Change → start and end times, Save; Esc cancels; 07 Q67) |
| `/settings/team` | OWNER, MANAGER | Member table and candidate assignment matrix. **OWNER** invites, removes and deactivates members and changes roles; **MANAGER** sees the team read-only and assigns candidates to BDEs (docs/07 Q15). BDE and VIEWER don't see it |
| `/settings/templates` | OWNER, MANAGER | Resume templates and outreach templates, with preview and merge-field reference |
| `/settings/preferences` | all | Theme, density, keyboard shortcut sheet, notification preferences, timezone display |

`/admin/…` is the platform tier, `PLATFORM_ADMIN` only (not-found for everyone else): see **§14**.
It never appears in the sidebar for any other role.

---

## 11. Responsive

| Width | Behaviour |
|---|---|
| ≥ 1440px | Full layout, all panes, peek panels |
| 1024–1439px | Sidebar auto-collapses, three-pane becomes two with a preview toggle |
| 768–1023px | Sidebar becomes a drawer, tables scroll horizontally with a pinned first column |
| < 768px | Read-mostly: dashboard, candidate detail, application detail. Kanban becomes a status-filtered list. The resume builder stacks: Builder mode shows the section forms full width; Viewer mode fits the page to the screen. |

Mobile is for checking, not for working. Be honest about that in the UI rather than shipping a
cramped builder nobody can use.

---

## 12. Error and edge states to build explicitly

- Adapter 500 → error card with retry, never a blank screen
- Adapter 404 on a detail route → not-found state with a back link
- Role-forbidden route → a clear "you don't have access" screen, not a redirect loop
- Offline → a topbar banner, queued actions held in the store
- Slow AI simulation → staged progress with a cancel action after 8 seconds
- Empty after filtering → distinct from empty because nothing exists
- Optimistic update rejected → revert with a toast naming the reason
- Duplicate job on capture → comparison card, merge or keep
- Principal changes mid-flight (sign-out, another account signed in, another tab) → the query cache is
  cleared and the app remounts, so no data from the previous account stays on screen

---

## 13. Multi-card pages — loading and error (decided 2026-10-18)

Pages made of several cards fed by several queries (the four dashboards today; the `/admin`
overview in Phase P) follow one pattern. Code: `src/lib/query/query-group.ts` (`queryGroup`,
`hasPageFailed`) and `src/components/app/card-group.tsx` (`GroupBody`, `GroupRowError`). Test:
`src/features/dashboard/dashboard-errors.test.ts`.

1. **A card group is the unit.** A group is the smallest set of cards that read the same queries: a
   row of stat cards fed by the same data is one group; a table, a chart and a list each are their
   own. Each group declares its queries: `const throughput = queryGroup(candidatesQuery, …)`.
2. **Loading:** the group shows its skeleton while any of its queries is loading.
3. **Error, per group:** if any query the group reads has failed, the group shows an inline error
   with **Retry** in place of its content (a stat row shows one error card spanning the row). Retry
   refetches only the failed queries. An error wins over loading, so a failed query is never drawn
   as data while a sibling query is still in flight.
4. **Never a number from failed data.** A group renders only when every query it reads succeeded:
   no zeros, no "Nothing due", no empty list standing in for "didn't load". Titles that carry a
   count (`My candidates (8)`) drop the count unless the group loaded. Content is passed to
   `GroupBody` as a function so it isn't even built from missing data.
5. **Everything failed → one page-level error.** When every query the page reads has failed, the
   page shows its header and a single page-level error with Retry (refetching everything), not one
   identical error per card.
6. **Partial failure stays partial.** Groups whose queries loaded keep rendering their real data
   next to the failed ones; a Retry that fixes a shared query recovers every group that reads it.

Groups on today's dashboards: OWNER — rollups (applications, candidates, team) + the floor groups;
MANAGER / VIEWER — throughput (candidates, applications, team), per-BDE performance,
pipeline funnel (applications), at-risk (candidates, applications); BDE — tonight's numbers
(candidates, applications), my candidates (candidates, applications), queue
(candidates, applications, jobs).

---

## 14. Admin (platform tier) (decided 2026-10-19)

Built from `docs/07` §2.3, §2.5, §4 and decisions Q17–Q24 (seat/limit rules A1–A4, slug rules A7,
invites A9–A11, support view A12, ledger A13–A14); the open points were decided in 07 Q29. Phases:
the screens and their writes are P3; the support view (14.10) is P4; ⌘K for admins is P5.

Applies to every screen below, in addition to §0:

- **Who:** `PLATFORM_ADMIN` only. Everyone else gets the plain not-found (07 §2.3). No Forbidden screens here.
- **Shell:** the admin shell from P2 (frosted shell, admin nav, no firm notifications, no shift clock —
  the BDE's shift isn't the admin's).
- **Numbers:** every count, total and flag is derived (`deriveFirmUsage` and friends). Never a literal.
- **States:** every data surface has skeleton, empty and error; `[firmId]` routes also have not-found.
  Multi-card pages use the §13 per-group pattern.
- **Permission rendering (§0):** an action that doesn't apply to a row or a state is not rendered
  (Reactivate on an active firm, Deactivate on the OWNER). The exception is the over-limit block, §0's
  second exception: visible, disabled, with the reason inline (14.11).
- **Timestamps:** admin actions aren't US-facing, so `DualTimestamp` isn't required: IST, with relative
  time ("3 h ago") and the full date on hover. Times shown *about a firm's work* (last activity) follow
  the same rule.
- **Writes:** in the mock layer (UI-first). Every write appends the matching ledger entry (A13). Every
  destructive or hard-to-reverse action goes through a confirm dialog.
- **Lists:** filters, sort, search and page live in the URL, parsed with Zod. `J`/`K` move, `Enter` opens,
  `/` focuses the filter (§1.3). Row density per §0.
- **Widths:** per §11. The admin area is desk work: full layout at ≥ 1440, two-pane at 1024; below 768,
  read-mostly — lists and firm detail are readable, create/edit forms still work, but nothing is designed
  for heavy use on a phone.

## 14.1 Admin nav and keyboard

Nav order: Overview · Firms · Plans · Activity · System · Team.

| Key | Action |
|---|---|
| `g o` | Overview|
| `g f` | Firms|
| `g p` | Plans|
| `g a` | Activity|
| `g s` | System|
| `g t` | Team|
| `n` | New firm (on Firms)|
| `⌘K` | Firm search by name or slug; "View workspace of {firm}"; admin nav. No firm-scoped commands outside a support view (P5) |

`g a` means Applications in the firm area (§1.3). Inside a support view the admin
is in the firm's UI, so the firm map applies there; the admin map applies only under `/admin`. The `?`
sheet always shows the map for where you are.

## 14.2 `/admin` — Overview

**Purpose:** what needs the Super Admin's attention right now, then the health of the business.

**Layout (top to bottom):**

1. **Needs attention** (one card, list). Each row links to the firm:
   - firms **over a limit** (`isOverLimit`), with which limit and by how much;
   - **onboarding firms whose owner invite has expired** (the firm can't go ACTIVE until it's resent);
   - **onboarding firms older than 7 days** with the owner invite still pending;
   - support views **currently open** by any admin.
   Empty: "Nothing needs attention."
2. **Firms by status** (stat group): Active · Onboarding · Suspended, each a link to the firms list filtered.
3. **Seats** (stat group): seats used vs. seat limits summed over ACTIVE firms; active users (all firms).
4. **AI spend:** not shown until its `AiUsage` contract is approved (14.9).
5. **Recent platform activity:** last 10 entries from `/admin/audit`, "View all" link.

**States:** §13 per group. A firm count of zero is a real zero only once the firms query has loaded.

## 14.3 `/admin/firms` — Firms list

**Columns:** name · slug (monospace) · status badge · plan · seats used / limit · over-limit flag ·
owner (name, or "Invite pending" / "Invite expired") · created · last activity.

**Controls (in the URL):** search (`q`, name or slug) · status (`all | ACTIVE | ONBOARDING | SUSPENDED`) ·
over limit only (`overLimit=1`) · sort (`name | created | lastActivity`, default `lastActivity` desc) · page.

**Actions:** "New firm" (primary, `n`). Row → `/admin/firms/[firmId]`.

**Empty:** with no firms at all, "No firms yet" plus "Create the first firm". With filters, "No firms match"
plus "Clear filters".

**Last activity** = latest ledger entry with that `firmId`. Derived.

## 14.4 `/admin/firms/new` — Create firm

**Fields:**

| Field | Rules |
|---|---|
| Firm name | required |
| Slug | required. Suggested from the name as you type (until edited). Live check as you type: pattern and length (A7), reserved word (07 §2.4), taken. Each failure has its own message. Shows the resulting URL: `benchq…/{slug}/dashboard` |
| Plan | required, active plans only. Shows the limits that will be copied onto the firm (A3) |
| Primary timezone | default `Asia/Kolkata` |
| Client timezone | default `America/New_York` |
| Work hours start, end | required, no default (07 Q67): "HH:MM" in the primary timezone; the end may be past midnight; not the same. A work day runs from one start to the next |
| Contact phone | optional |
| Owner name | required |
| Owner email | required, valid email |

Not on this form: application expiry days. It takes its default; the firm's OWNER
changes them in `settings/firm`.

**Submit:** creates the firm (`ONBOARDING`), copies the plan's limits, creates the OWNER invite (7 days,
sent by this admin), writes `FIRM_CREATED` and `INVITE_SENT`, then goes to `/admin/firms/[firmId]` with a
toast "Firm created. Invite sent to {email}."

**Cancel / `Esc`:** back to the firms list. If fields were edited, confirm discard.

## 14.5 `/admin/firms/[firmId]` and its tabs

**Header (all tabs):** firm name, slug, status badge, over-limit badge when set. Tabs as sub-routes:
Overview · Users · Plan · Activity.

**Header actions:**

| Action | Behaviour |
|---|---|
| View workspace | Opens the support-view dialog (14.10, P4). Shown for an ONBOARDING firm with no users too: the workspace just shows its empty states |
| Edit | Dialog: name, contact phone, timezones. Writes `UPDATE` |
| Change slug | Separate dialog. Same live checks as create. Warns: "Every link to this firm's workspace will stop working. There is no redirect." Requires typing the new slug to confirm. Writes `UPDATE` with old → new in the summary |
| Suspend | Confirm dialog with a required reason (min. 10 chars). Explains: firm users can sign in but see "Workspace suspended"; nothing is deleted. Writes `FIRM_SUSPENDED` (reason in summary) |
| Reactivate | Confirm dialog. Not blocked by being over a limit. Writes `FIRM_REACTIVATED` |

Suspend shows only for ACTIVE firms; Reactivate only for SUSPENDED.

**Not-found:** unknown `firmId` → not-found inside the admin shell.

### Overview tab

- **Profile:** name, slug, timezones, contact phone, created.
- **Plan and usage** (group): plan name; **Seats used** `N / limit` with breakdown "X active users + Y
  pending invites"; **Active candidates** `N / limit` ("ON_BENCH, INTERVIEWING, OFFER"). Over a limit: the
  number in the danger colour with label, plus "New additions are blocked. Existing users keep working."
- **Owner:** name and email, status (Active / Invite pending, expires {date} / Invite expired). If the
  invite is pending or expired: "Resend invite".
- **Recent activity:** last 5 of this firm's ledger entries, "View all" → Activity tab.

### Users tab — `/admin/firms/[firmId]/users`

- **Members table:** name · email · role · status (Active / Deactivated) · last active.
  Row action: **Deactivate** (confirm; logs `STATE_CHANGE`, 07 Q30). Reactivate (confirm; **blocked when the firm can't add a seat**, A4,
  rendered as §0's over-limit exception: visible, disabled, the reason inline, e.g. "Your plan allows 4
  seats; 4 are in use.").
  The OWNER cannot be deactivated (ownership transfer is out of scope, A10); on the OWNER's
  row the action is not rendered (§0) and the role cell reads "Owner".
- **Pending invites table:** email · role · sent by · sent · expires · status.
  Actions: **Resend** (new token, +7 days, logs `INVITE_SENT` "Invite resent to …", Q24) and **Revoke**
  (confirm; logs `INVITE_REVOKED`). Expired invites show "Expired" and offer Resend only.
- No "invite member" here: firms invite their own members (Phase M). The admin only sends the OWNER invite
  at creation.

Empty: members "No users yet — the owner hasn't accepted their invite."; invites "No pending invites."

### Plan tab — `/admin/firms/[firmId]/plan`

- **Current:** plan name and the firm's effective limits.
- **Change plan:** select a plan → preview shows the new limits and, if current usage exceeds them, a warning:
  "This firm will be over its seat limit (7 / 4). Existing users keep working; new additions will be blocked."
  Allowed (A4: never auto-remove). Confirm writes `PLAN_CHANGED` with before → after in the summary (A14).
- **Custom limits:** "Adjust limits" sets limits different from the plan's (e.g. Starter with 6 seats; the
  Firm holds the effective limits, A3). Same over-limit preview as a plan change. Logged as `PLAN_CHANGED`
  with before → after; the firm is marked "custom limits" on this tab, the firm header and the firms list.
  The mark is derived (07 Q30): the firm's latest `PLAN_CHANGED` is a limits adjustment (`entityType:
  "firm_limits"`); a plan change (`entityType: "firm"`) clears it.
- **History:** derived from this firm's `PLAN_CHANGED` entries: date, by whom, before → after.

### Activity tab — `/admin/firms/[firmId]/activity`

This firm's ledger, newest first, every action including support views (`ADMIN_ACCESS` /
`ADMIN_ACCESS_END`, with admin name and reason). Filters in the URL: action type, actor type, date range.
Read-only.

## 14.6 `/admin/plans` — Plan catalogue

**Table:** name · seat limit · candidate limit · features (labels) · status (Active / Hidden) · firms on
this plan (derived count).

**Actions:** New plan · Edit · Hide (isActive false) / Show.

The edit dialog states plainly: "Changes apply to firms assigned this plan from now on. Existing firms keep
their current limits." (A3)

Writes `CREATE` / `UPDATE` with `entityType: "plan"` (lowercase, like every ledger entity type), `firmId` null.

No prices, no billing fields.

## 14.7 `/admin/audit` — Platform audit log

Every ledger entry, platform and firm (A13). Columns: when · actor (name, type) · action · firm (link, or
"Platform") · entity · summary.

Filters in the URL: firm, action, actor type, platform-only (`firmId` null), date range. Default: last 7
days.

Empty: "No activity in this period."

## 14.8 `/admin/team` — BenchQ staff

- **Staff table:** name · email · status · last active. Action: Deactivate (confirm).
  You can't deactivate yourself, and the last active admin can't be deactivated.
- **Invite staff:** email only (role is always `PLATFORM_ADMIN`, A11). Pending staff invites with Resend /
  Revoke, as on the firm users tab.

Never empty (you are on it).

## 14.9 `/admin/system` — placeholder until its contracts are approved

07 §2.3 lists backend health, scraper runs and AI spend by firm and model. **None of these have a data
contract**, and CLAUDE.md requires one (with sign-off) before any schema or fixture. Agent and tailoring
runs carry `firmId` (A17), but no approved field records cost or tokens.

P3 builds `/admin/system` as a placeholder page ("Being specified") holding the **Reset demo data** card
(docs/03 §3.3, moved from the `/admin` placeholder); AI spend stays hidden on the overview. Three contracts
are drafted for sign-off separately — `HealthCheck`, `ScraperRun`, `AiUsage` (firmId, model, tokens in/out,
cost, run reference, timestamp) — and the page is built after approval. The contracts are now
approved, not built (`docs/02` §3.2, 07 Q33, Q34).

## 14.9a `/admin/ai-presets` — AI presets (2026-11-22)

Super Admin only; `g i`. Rules: [integration/08-ai-presets.md](./integration/08-ai-presets.md).

- **Provider and API key:** the provider dropdown (OpenRouter), a write-only key field, "Key set · ending 1234", and
  **Test and save**. A rejected key or model shows the reason; an unreachable OpenRouter offers **Save anyway**.
- **Running at once:** résumé tailoring and parser limits, per backend process.
- **Approved models:** the catalog, with **Add model** searching OpenRouter's live list. A model in use can't be removed.
- **One card per use case** (parser, tailoring, search titles, email classification): its presets with version, model and
  an **Active** tag; **Make active**, **Test**, **Edit**, **Archive**, **New preset**, and an **Archived** list with **Restore**. A use case with none active shows
  "Needs setup". The dialog shows each prompt in its own box, locked until that box's pencil is clicked, with its required
  placeholders. **History** lists the versions with an **In use** tag; **Use v2** makes that version the one in use without saving a new one. One box is open at a time: opening another locks the last and keeps its unsaved text until Save or Cancel. Email classification's boxes are **State** and **Question**, as JSON.
- States: skeleton while loading, an error with retry, and an empty state if no use case exists.

## 14.9b `/admin/usage` — Usage and costs (2026-11-27, Phase S)

Super Admin only; `g u`. Contract: `docs/02` §3.2 (AiUsage, UsageSummary).

- **Filters, in the URL:** firm (**All firms**: client firms only; **Platform**: the platform's own cost, preset tests and
  the assistant; or one firm) and period (Today, Last 7 days, Last 30 days,
  This month (default), Last month, Custom range with From and To). Periods are IST days, both ends included.
- **Totals:** AI cost, AI calls (and how many failed), cost per tailoring (and tailorings completed and failed), job
  searches (and jobs found).
- **Tabs, one table each** (the tab in the URL, `tab`): AI cost by firm, By use case, By model, By day, Job search. A tab
  shows only when it applies; one the view lacks (Job search after choosing Platform) falls back to the first.
- **AI cost by firm** (All firms only): every client firm's cost for parsing, tailoring, email classification and job
  search (its AI search titles, search's only cost), its firm total, then an **All firms** row; tokens aren't shown here.
- **Platform:** AI cost and calls, preset tests (split by what they tested) and the assistant; no tailoring or search.
- **AI spend** split by use case, by model and by IST day (only for a period longer than one day). Each table shows calls, failed, tokens in and out, cost and share,
  its Total row last. Spend by preset version is not on the page (the admin assistant answers it).
- **Job search:** searches, failed, extension captures, jobs found and kept, and a table by source (found, kept, left
  out). No search source is paid: search costs only its AI search titles, named in the card.
- States: skeleton tiles and tables while loading, an error with retry, an empty table when the period has nothing,
  and a prompt for both dates when a custom range is incomplete.

## 14.9c Ask AI — the admin assistant's panel (2026-11-27)

Super Admin only, on every admin page; no page of its own. Contract: `docs/02` §3.6.

- **Ask AI** in the admin top bar, between Search (⌘K) and the notifications bell, opens a panel docked at the right of
  the frame: the page narrows beside it instead of being covered (full screen on a phone). **⌘J** (Ctrl+J) opens and closes it; **Esc** closes it.
- **Empty:** centred in the panel, the sparkle, **Ask AI** in bold and, small below it, "Ask about firms, plans, AI
  spend, tailorings, searches, presets and system health, or pick a question below. Every number is read, never
  guessed." **Suggestions** sit just above the box as cards in two columns (one on a phone); one click asks one.
- **Chatting:** the admin's questions on the right, answers on the left with the tools each read ("Read: ai_spend,
  list_firms"). The suggestions fold behind a small **Suggestions** button above the box. The box is one rounded field
  with the send arrow inside; it grows to a few lines. Enter asks; Shift+Enter starts a new line. The header holds
  **New chat** and close. At 30 messages the chat is full and asks for a new one.
- **An answer** sits in its own box, a shade apart from the panel and the input: the headline figure, what it covers,
  aligned "label · value · share" rows (the breakdown, the related figures, the previous period and its change), a
  sentence on what stands out and which admin page to look at, then "From: AI spend". Under the latest answer, two or
  three **follow-up questions**, each asked in one click.
- A soft glow in the panel's background, from the primary and violet tones, in both themes.
- The chat survives moving between admin pages; a refresh, a sign-out or New chat ends it. Nothing is saved.
- Under the box: "Firm names, people and contact details stay on BenchQ's server; the AI model sees placeholders.
  Nothing is saved." Answers show firm names, from the placeholders the server sends back with their names.
- States: "Reading the data…" while it answers; an error with **Try again** (the question is kept); a prompt to ask or
  pick a question when the chat is empty.
- Its model and prompt are the **Admin assistant** use case on `/admin/ai-presets` (no Test there: it is tried here).

## 14.10 Support view

**Start from the firm page:** "View workspace" opens a dialog: firm name, a required reason (min. 10
chars, live counter), and the notice "The firm will see your name and this reason in its activity log."
Start → creates the view (60 minutes), writes `ADMIN_ACCESS`, goes to `/{slug}/dashboard`.

**Start from a firm URL (interstitial, 07 §2.5 row 4):** same content as a full page in place of the firm
screen, with "Back to {firm} in admin". Replaces P2's "Support view required" screen.

**Banner (every firm page while active, not dismissible; fixed to the bottom of the screen so it never covers the page header):** "Support view of {firm} · read-only · started
{time} by {admin} · {mm} min left · Exit". At 5 minutes left the remaining time switches to the warning
colour.

**Exit / expiry / sign-out:** ends the view, writes `ADMIN_ACCESS_END`, returns to `/admin/firms/[firmId]`.
On expiry, a notice there: "Your support view of {firm} ended after 60 minutes." To continue, start a new
view (A12).

**One at a time:** starting a view of firm B while viewing firm A ends A first (both entries logged).

## 14.11 Decisions (07 Q29, 2026-10-19)

1. **System and AI spend:** `/admin/system` is a placeholder; `HealthCheck`, `ScraperRun` and `AiUsage`
   contracts are drafted for sign-off separately; the demo-data reset moves onto the placeholder; AI spend is
   hidden on the overview until its contract is approved (14.9).
2. **Custom limits** per firm: allowed, logged as `PLAN_CHANGED`, the firm marked "custom limits" (14.5).
3. **View workspace** of an ONBOARDING firm with no users: allowed; it shows empty states.
4. **Suspend:** ACTIVE firms only.
5. **Stalled onboarding** shows in Needs attention after 7 days.
7. **Over-limit block:** the second §0 exception. The action (Reactivate user here; Invite and New candidate
   on firm pages in Phase M) stays visible but disabled, with the reason inline: "Your plan allows 4 seats; 4
   are in use." The block is the message.
8. **Defaults accepted:** the OWNER can't be deactivated; you can't deactivate yourself or the last active
   admin; a slug change needs the new slug typed to confirm; the `g`-shortcuts in 14.1; the 5-minute warning
   on the support banner.
