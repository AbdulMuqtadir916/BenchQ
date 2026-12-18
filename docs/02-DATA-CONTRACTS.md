# 02 — Data Contracts

**Project:** BenchQ · frontend only
**Version:** 1.1 · 2026-10-14

Zod schemas are the single source of truth. Types are **inferred**, never written twice.
Everything here lives under `src/lib/schemas/`.

---

## 1. Alignment with JobNavigator

You asked to follow the meta fields and structure of
[`vesaias/JobNavigator`](https://github.com/vesaias/JobNavigator) for AI-related features — its
field shapes, not its UI.

**What JobNavigator is:** a self-hosted, **single-user, candidate-side** job search automation
platform. Python/FastAPI + React, scraping across seven discovery tiers, LLM resume scoring with
prompt caching, tailored resume and cover letter generation with PDF export and tracer links, Gmail
response monitoring.

**What BenchQ is:** **multi-tenant, recruiter-side.** A firm, many BDEs, each managing many
candidates. So the alignment is: adopt its AI-feature field shapes, then wrap them in the
firm → BDE → candidate hierarchy that JobNavigator has no concept of.

### 1.1 What we adopt from it

| JobNavigator concept | How it lands in BenchQ | Why it's worth taking |
|---|---|---|
| **Scoring record** — provider, depth (`light` \| `full`), keyword analysis, requirement mapping, ATS tips | `ScoringRecord` attached to a `Match` | The light/full split is a genuinely good cost control. Light for bulk ranking, full only when the BDE opens a job. |
| **Dedup hash** — URL-based and content-based, tracking params stripped before hashing | `Job.dedupe.urlHash` + `contentHash` | Same requirement, same solution. Reposts across sources are constant. |
| **H-1B sponsorship indicator**, LCA data per company | `Company.h1b` block | **The single most valuable borrow.** Work authorisation is the central filter in bench sales; JobNavigator already models it. |
| **Persona** — profile grounding AI answers for autofill | `Candidate.preferredIndustries`, `dealBreakers`, the base résumé's summary, `qaBank` (the `persona` field was dropped in migration 0015) | Maps onto the screening-question prefill panel. |
| **Q&A Bank** — reusable question/answer pairs | `QaBankEntry[]` per candidate | This *is* the prefill panel. Reusing answers across applications is a real time saving. |
| **Tracer links** — unique per resume/letter combo, open/click tracking | `ResumeVersion.tracer` | Lets a BDE see whether a submission was opened. Free signal. |
| **Template selection + tailoring history per job** | `ResumeVersion.templateId` + `tailoring` | Same shape. |
| **Status transitions with history** | `ApplicationEvent[]` | Already in the BenchQ spec; this confirms the pattern. |

### 1.2 What we deliberately do not take

- **Its single-user model.** No `firmId`, no assignment, no roles. Everything in BenchQ carries
  tenancy.
- **Its UI.** Stated requirement, and correct — it's a candidate's personal dashboard, not a
  recruiter's production console.
- **Auto-apply / cloud submission.** BenchQ is deliberately assisted, not automated, for ToS
  reasons.
- **Gmail polling.** Deferred well past MVP.

> **Note on fidelity:** the repo does not publish its schema files, so the field names below are
> BenchQ's own, modelled on JobNavigator's documented *concepts* and metadata. Where you later get
> access to its actual models, reconcile the AI-feature blocks (`ScoringRecord`, `tailoring`,
> `persona`, `qaBank`) first — those are the ones meant to line up.

---

## 2. Enums

```ts
// src/lib/schemas/enums.ts
import { z } from 'zod';

export const FirmRole = z.enum(['OWNER', 'MANAGER', 'BDE', 'VIEWER']);

export const WorkAuth = z.enum([
  'H1B', 'H4_EAD', 'OPT', 'CPT', 'GC', 'GC_EAD', 'USC', 'TN',   // no 'OTHER' since 0015 (Abdul, 2026-11-06)
]);

export const EmploymentType = z.enum(['C2C', 'W2', 'TEEN99', 'FTE']);

export const CandidateStatus = z.enum([
  'ON_BENCH', 'INTERVIEWING', 'OFFER', 'PLACED', 'PAUSED', 'INACTIVE',
]);

// No ClaimState or FieldSource (dropped 2026-11-05): BenchQ has no claim states, no evidence record and no export gate.

export const JobSourceType = z.enum([
  'CONNECTOR', 'AGGREGATOR', 'USER_SUBMITTED', 'MANUAL',
]);

export const LegalBasis = z.enum([
  'PUBLIC_DOCUMENTED', 'LICENSED_API', 'USER_SESSION',
]);

export const RemoteMode = z.enum(['ONSITE', 'HYBRID', 'REMOTE']);

export const VerificationVerdict = z.enum([
  'VERIFIED', 'CAUTION', 'REJECTED', 'UNKNOWN',
]);

export const ClientType = z.enum([
  'DIRECT_CLIENT', 'PRIME_VENDOR', 'IMPLEMENTATION_PARTNER', 'STAFFING_AGENCY', 'UNKNOWN',
]);

// Target new-write vocabulary (D3, 2026-11-04): exact mapping awaits Abdul's sign-off.
// Read compatibility retains legacy values/history separately; see section 2.1.
export const ApplicationStatus = z.enum([
  'SAVED', 'APPLIED', 'SCREENING_CALL', 'SHORTLISTED',
  'INTERVIEW_SCHEDULE_REQUEST', 'INTERVIEW_SCHEDULED', 'ASSESSMENT',
  'OFFER', 'MOVE_ON', 'INCOMPLETE_APPLICATION',
]);

export const OutreachChannel = z.enum([
  'EMAIL', 'LINKEDIN_CONNECT', 'LINKEDIN_MESSAGE', 'PHONE', 'OTHER',
]);

export const OutreachResult = z.enum(['SENT', 'OPENED', 'REPLIED', 'BOUNCED', 'NO_RESPONSE']);

// FollowUpKind and FollowUpState: removed, 07 Q61 (2026-11-10), with FollowUpTask.

/** JobNavigator-aligned: two scoring depths for cost control. */
export const ScoringDepth = z.enum(['LIGHT', 'FULL']);

export const RequirementKind = z.enum(['MANDATORY', 'PREFERRED', 'ADJACENT']);
export const RequirementMatch = z.enum(['HAVE', 'MISSING', 'ADJACENT']);
```

---

### 2.1 Application-status vocabulary and legacy mapping — D3

**Decision record: 2026-11-04.** Source: [Abdul’s issue #110 reply](https://github.com/AbdulMuqtadir916/BenchQ/issues/110#issuecomment-6624344616)
and the stage display order confirmed by Samad. The target vocabulary and no-loss mapping policy are recorded below.
**Abdul’s sign-off on this exact list/mapping is pending before PR 4 UI work.** This documentation does not change
runtime schemas, status writers or stored rows. PR 3 makes no application-status writes.

#### Target: ten selectable candidate application statuses

| Backend / new command value | Frontend target value | User-facing label | Display/meaning |
|---|---|---|---|
| `saved` | `SAVED` | Saved | Draft/favorite; not proof of submission; not an email category |
| `applied` | `APPLIED` | Applied | Submitted application |
| `screening_call` | `SCREENING_CALL` | Screening call | Initial screening stage |
| `shortlisted` | `SHORTLISTED` | Shortlisted | Explicit advancement |
| `interview_schedule_request` | `INTERVIEW_SCHEDULE_REQUEST` | Interview schedule request | Availability/request to schedule; not a confirmed booking |
| `interview_scheduled` | `INTERVIEW_SCHEDULED` | Interview scheduled | Explicit confirmed interview booking |
| `assessment` | `ASSESSMENT` | Assessment | Hiring assessment/task |
| `offer` | `OFFER` | Offer | Offer outcome; always BDE review before applying an email suggestion |
| `move_on` | `MOVE_ON` | Move On (rejected) | Rejection/closing outcome; always BDE review before applying an email suggestion |
| `incomplete_application` | `INCOMPLETE_APPLICATION` | Incomplete application | Conditional stage, visible only with explicit incomplete-application email evidence |

Forward display order: Saved -> Applied -> Screening call -> Shortlisted -> Interview schedule request ->
Interview scheduled -> Assessment -> Offer. Move On is a separate closing outcome, not a step after Offer.
Incomplete application is conditional; omit it when no explicit evidence exists. Display order is not a transition
allowlist, and it must not reinterpret legacy records or fabricate status changes.

There is **no new Response stage**. **BDE review is a queue/indicator, not an application status**; preserve the
last confirmed application status while review is pending. Repeated rounds, backwards/old/ambiguous decisions go
to review; email presence alone is not a status write.

#### Separate email taxonomy

Ten email categories: `applied`, `screening_call`, `shortlisted`, `interview_schedule_request`,
`interview_scheduled`, `assessment`, `offer`, `move_on`, `incomplete_application`, `other`.
`other` belongs only to the email taxonomy, never the selectable application-status set; `saved` belongs only to
application statuses. A classified email can remain unmatched or require review without inventing an application
stage. `other` never changes application status, even at high confidence.

Required backend correction: remove `other` from the new-write `STATUSES` set in
`backend/applications/tracking.py` and enforce the same rule through candidate-status, review, legacy candidate
PATCH and bulk paths. Preserve reads, immutable history and identical historical command replay separately;
retaining `other` in a new-write allowlist is not required for legacy compatibility. Do not rewrite old events.

#### Explicit frontend/backend/legacy mapping policy

The first table defines the exact bidirectional spelling for new candidate commands. The following table covers
all old D3 values and known legacy backend values. **Mapping is read/display compatibility unless stated; it is
not an instruction to backfill stored statuses or rewrite event history.**

| Stored / old frontend value | Read/display mapping | New-write / automation behavior |
|---|---|---|
| `saved` / `SAVED` | Saved -> `SAVED` | Exact target value; no automatic match to a never-submitted draft |
| `applied` / `APPLIED` | Applied -> `APPLIED` | Exact target value |
| `offer` / `OFFER` | Offer -> `OFFER` | Exact target value; email outcome always BDE review |
| `rejected` / `REJECTED` | Display as Move On (rejected), retaining original `rejected` in stored history | New candidate rejection commands use `move_on`; email outcome always BDE review. This alias needs the pending mapping sign-off |
| `response` / `RESPONSE` | Preserve as Recruiter reply (legacy) | No equivalent target stage; no automatic conversion to Applied/Shortlisted; an authorized human chooses the current stage |
| `screening` / `SCREENING` | Preserve as Screening (legacy) | Ambiguous between old shortlist/screening meanings; do not assume `screening_call` or `shortlisted` |
| `interview` / `INTERVIEW` | Preserve as Interview (legacy) | Does not prove request versus confirmed booking; no automatic conversion to `interview_scheduled` |
| `placed` / `PLACED` | Preserve as Placed (legacy), closed outcome | Placement is not merely an offer; never collapse it into Offer or rejection |
| `withdrawn` / `WITHDRAWN` | Preserve as Withdrawn (legacy), closed outcome | Withdrawal is not rejection; no automatic conversion to Move On |
| `expired` / `EXPIRED` | Preserve as Expired (legacy), closed outcome | Expiry is not rejection; no automatic conversion to Move On |
| `other` / `OTHER` already on an application | Preserve as Other (legacy), outside progress/normal target choices | Read-only legacy value; reject new candidate commands selecting it; Other email never overwrites it |
| `phone_screen` | Preserve as Phone screen (legacy) if encountered | Do not silently remap; known historical migration may already have rewritten it, so inspect actual provenance before any future remediation |
| `final_round` | Preserve as Final round (legacy) if encountered | Not proof of a scheduled booking or an offer; review/manual correction |
| `null`, blank or any unknown value | Preserve the raw value; show a safe Unknown/legacy label and require review | Never fall back to Applied, Other or a guessed target; no automatic transition |

All additional modern backend/frontend spellings (`screening_call`/`SCREENING_CALL`, `shortlisted`/`SHORTLISTED`,
`interview_schedule_request`/`INTERVIEW_SCHEDULE_REQUEST`, `interview_scheduled`/`INTERVIEW_SCHEDULED`,
`assessment`/`ASSESSMENT`, `move_on`/`MOVE_ON`, `incomplete_application`/`INCOMPLETE_APPLICATION`) use the exact
mapping in the target table; no ambiguity or legacy rewrite is implied by the spelling conversion.

The frontend read mapper must accept preserved legacy values/history separately from the new-selectable-status
schema. It must not crash on an old transition or silently turn an unsupported status into Applied. Exact target
spelling applies at the adapter/DTO boundary; the backend does not start accepting arbitrary uppercase commands.
Candidate commands may correct a legacy application explicitly under current scope/revision/audit rules; the
classifier must not guess a forward rank for a legacy value. Existing legacy non-candidate APIs retain their
separate compatibility policy until explicitly changed; this decision does not expand or retire them.

#### Classification, automation and retention are different policies

- PR 3 records classification/review evidence and performs **no application-status writes**.
- PR 4 initial automatic forward targets: `screening_call`, `shortlisted`, `interview_schedule_request`,
  `interview_scheduled`, `assessment`; **confidence >=0.8**, trustworthy Gmail sender-authentication evidence,
  unique submitted-application match and freshness are independent requirements.
- `offer` and `move_on` always go to BDE review. No automatic return from closed/legacy states is inferred. Other
  and Saved are never automatic targets. Special email-driven Applied/Incomplete transitions described during
  discussion are not added to the approved five-target allowlist by this mapping document.
- Pending/failed classification is readable in the existing candidate scope with a **Not classified** badge.
  Hiding matched Other is separate: keep hidden Other encrypted for **30 days**, then purge only when enabled
  after evaluation proves zero job-related would-remove decisions; retain minimal exclusion references afterward.
- New-write status validation is not classification gating or purge authorization. Never use a confidence/status
  mapping change to silently enable real-mail AI, status automation or content deletion.
- Existing `applications.resume_id`, Notes, submission facts, status revisions and immutable events remain intact.

This section supersedes D3’s old four-vs-ten recommendation and original enum, earlier candidate
foundation wording that allowed new `other` stage selections, and any older module guidance to default unknown
status to Applied or map generic Interview to a confirmed booking. No such code/data conversion occurs in this
change. UI vocabulary/read compatibility and any new DTO details await Abdul’s sign-off before PR 4.

#### PR 4 as built (2026-11-06, branch `codex/pr4-code-correction`) — for Abdul's sign-off

Frontend vocabulary (`src/lib/schemas/enums.ts`): `ApplicationStatus` = the ten target values above (selectable, the only
values a command writes); `LegacyApplicationStatus` = `RESPONSE`, `SCREENING`, `INTERVIEW`, `PLACED`, `REJECTED`,
`WITHDRAWN`, `EXPIRED`, `OTHER`, `PHONE_SCREEN`, `FINAL_ROUND`, `UNKNOWN` (read-only, labelled "(legacy)", never hidden,
never guessed into a target); `StoredApplicationStatus` = either, used by `Application.status` and history events. The
mapper converts the ten exactly (upper case), maps the legacy table above, and turns blank/unknown into `UNKNOWN`.

New/changed fields and endpoints:

| Contract | Shape | Notes |
|---|---|---|
| `Application.statusRevision` | int ≥ 0 | server `status_revision`; sent back as `expected_revision` on every move |
| `Application.pendingReviewCount` | int ≥ 0 | length of server `pending_reviews`; a manual move is refused (409) while > 0 |
| `ApplicationEvent.source` / `.revision` / `.emailId` | `ui \| bde_review \| email_classifier \| email_undo` / int / id | `isAutomated` is true only for `email_classifier` |
| `GET /api/applications/counts?candidate_id=` | `{total, by_status}` | same scope as the list (firm, role, candidate) |
| `GET /api/applications` (frontend use) | all pages, 500 per request, de-duplicated | board/counters never built from a truncated list |
| `POST /api/applications/{id}/status-events/{event_id}/undo` | body `{expected_revision, command_id}` → application | only the latest `email_classifier` event; compensating `email_undo` event; idempotent by command id |
| `GET …/candidates/{id}/email-reviews` | `{reviews[], next_cursor, total_count}`; review adds `subject`, `from_name`, `received_at`, `created_at` | newest first; cursor `"<created_at>\|<id>"`; support view: count only |
| `PATCH …/inbox-messages/{id}/review` | unchanged body | Dismiss never links or checks an application; `SET_STATUS` accepts every stage except `saved` |
| Inbox message JSON | adds `content_revision`, `classification_version` | echoed by review/retry commands |
| `email_classifications.outcome` | adds `AUTO_APPLIED` | migration **0025** (renumbered 0016 → 0022 → 0026 → 0025 as main took those numbers; after main's 0024); guarded downgrade |
| Review reasons | adds `FORWARDED_EMAIL`, `INSUFFICIENT_CONTENT`, `CONFIDENCE_DISAGREEMENT`, `EMAIL_ALREADY_APPLIED`, `AUTOMATIC_CHANGE_UNDONE` | frontend labels in `review-reason.ts` |
| `GET /api/stats/llm-costs` | adds `candidate_email_classification.{unpriced_calls, unconfirmed_calls}` | unknown cost is never summed as 0 |
| `POST …/candidates/{id}/inbox-messages/{message_id}/review/open` (#127) | → `{review_id}` | `application.move`; opens a `MANUAL_REVIEW` for an email classified Other (Irrelevant), or returns the pending one; 409 when the email isn't a current Other result |
| Other (Irrelevant) mail (#127) | shown, not hidden | decided 2026-11-07: a confident Other is listed in the Inbox as Irrelevant with subject and sender in clear (no longer encrypted); `other_purge_after` is still set to 30 days and the purge stays gated and OFF; mail linked to an application is never purged. Mail hidden before #127 stays hidden |
| Classifier request (#127) | masked | `backend/inbox/masking.py`: before any network call the subject and body are masked in three layers (the candidate's and sender's known values; validated patterns for IN/US/GB phones, Aadhaar, bank, IFSC, UPI, PAN, addresses; Presidio 2.2.362 with `en_core_web_lg`, threshold 0.4, no network). It fails closed: if masking can't run, nothing is sent |
| Applications: stage dates (live mapper) | `firstResponseAt`, `interviewAt`, `offerAt` | the backend stores none: read off `status_transitions` and `interviews` (first move out of Applied, not back to Saved; earliest booking not cancelled, else first move to Interview scheduled; first move to Offer or legacy Placed) |

Automatic writes (switches OFF by default): the five approved targets at ≥ 0.8 (decision value = the lower of the
provider's two numbers), Gmail-verified sender, unique match, fresh email, plus one narrow rule pending sign-off
(DEBUG D-14): an `applied` email on an `incomplete_application` returns it to Applied. Offer and Move On always review.

---

## 3. Session & tenancy

```ts
// src/lib/schemas/session.ts
export const FirmSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  logoUrl: z.string().url().nullable(),
  primaryTimezone: z.string().default('Asia/Kolkata'),
  clientTimezone: z.string().default('America/New_York'),
  // The firm's work hours, "HH:MM" in primaryTimezone; required, no default (07 Q67, migration 0031)
  workStart: WorkClockSchema,
  workEnd: WorkClockSchema,
  applicationExpiryDays: z.number().int().default(30),
});

export const UserSchema = z.object({
  id: z.string(),
  firmId: z.string(),
  name: z.string(),
  email: z.string().email(),
  role: FirmRole,
  avatarUrl: z.string().url().nullable(),
  isActive: z.boolean(),
  lastActiveAt: z.string().datetime().nullable(),
});

export const SessionSchema = z.object({
  user: UserSchema,
  firm: FirmSchema,
  seatsUsed: z.number().int(),
  seatLimit: z.number().int(),
  activeCandidates: z.number().int(),
  candidateLimit: z.number().int(),
});

export type Session = z.infer<typeof SessionSchema>;
```

### 3.1 Tenancy contracts — APPROVED 2026-10-14 (schemas and fixtures implemented)

> **Status: signed off by the product owner on 2026-10-14** (changes requested, then approved with
> the answers in the decision table at the end of this section; recorded in `docs/07` §0 as Q16–Q21).
> **Implemented in Phase T PR 1 (T1–T3):** the Zod schemas (`src/lib/schemas/tenancy.ts`, `firmId` on
> the records below, `Firm` additions), the derived usage (`src/lib/derive/tenancy.ts`) and the fixtures
> (four firms, plans, invites, a platform admin). **Phase T PR 2 (T4–T5):** the firm session
> (`FirmSessionSchema`: principal + user + firm) in the client store, the dev principal switcher (removed in Phase L, Q25), the query
> key factory (`src/lib/query/keys.ts`, every firm key starts with `firmId`) and `firmId` on every adapter
> and mock. **Not yet:** platform sessions (Phase P) and firm URLs (`[firm]`, T6). Five rules the owner did not state
> but approved on 2026-10-16 are marked **(approved 2026-10-16)** and listed under *Implications*.
> **Numbering.** **A1–A17** are the owner's 17 answers (decision table at the end of this section).
> **`07 Qn`** is always a decision in `docs/07` §0. Both are recorded there as Q16–Q21.
> Shapes follow this file's conventions (Zod, ISO datetimes as `z.string().datetime()`).

#### Principal and SupportView — who is signed in (07 §3)

```ts
// src/lib/schemas/session.ts (replaces the user + role pair in the client session store)
export const SupportViewSchema = z.object({
  id: z.string(),                         // support-view id; also the `entityId` on its ledger entries
  firmId: z.string(),                     // the one firm being viewed (one view at a time, 07 §4)
  reason: z.string().min(10),              // required free text; the firm sees it exactly as written
  startedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),        // always startedAt + 60 minutes. No extension (A12)
});

export const PrincipalSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('firm'),
    userId: z.string(),                    // → User.id
    firmId: z.string(),                    // must equal the URL firm's id, else not-found (07 §3)
    role: FirmRole,                        // OWNER | MANAGER | BDE | VIEWER (unchanged)
  }),
  z.object({
    kind: z.literal('platform'),
    userId: z.string(),                    // → PlatformUser.id
    role: z.literal('PLATFORM_ADMIN'),     // code name (07 Q7); UI label "Super Admin"
    support: SupportViewSchema.nullable(), // null = not inside a firm; at most one view at a time
  }),
]);
```

To keep a support view going past 60 minutes the admin starts a **new** view: new reason, new
`SupportView`, new `ADMIN_ACCESS` ledger entry. The firm sees the **admin's name** and the **reason
as written**, never the admin's email (the ledger entry carries `actorName`, and the reason is in
its `summary`).

#### Firm — additions to the existing `FirmSchema` (07 §7)

```ts
// existing fields unchanged: id, name, slug, logoUrl, primaryTimezone, clientTimezone,
// applicationExpiryDays (truthGuardMode was dropped 2026-11-05, migration 0016)
status: z.enum(['ONBOARDING', 'ACTIVE', 'SUSPENDED']),
  // ONBOARDING → ACTIVE automatically when the OWNER accepts their invite (A5).
  // Only Super Admin suspends or reactivates (A5). No TRIAL state until billing exists.
  // SUSPENDED: firm users can still sign in and see "Workspace suspended" on every route (A8, 07 §2.5).
planId: z.string(),                       // → Plan.id. REQUIRED in every status, ONBOARDING included (A16)
seatLimit: z.number().int(),              // EFFECTIVE limit. Copied from Plan.seatLimit when the plan is assigned (A3)
candidateLimit: z.number().int(),         // EFFECTIVE limit. Copied from Plan.candidateLimit when assigned (A3)
contactPhone: z.string().nullable(),      // the only new profile field (A6). The OWNER is the primary
                                          // contact: derived, not stored. GST, billing email and address
                                          // wait for billing work
createdAt: z.string().datetime(),

// slug (A7). Pattern + length + reserved + unique, all four:
//   lowercase a-z, 0-9 and hyphens; 3 to 32 characters; starts with a letter;
//   no leading, trailing or double hyphens; not a reserved word (07 §2.4); unique across firms.
slug: z.string()
  .regex(/^[a-z](?:[a-z0-9]|-(?=[a-z0-9])){2,31}$/)   // tested: 3-32 chars, letter first, no -- and no trailing -
  .refine((s) => !RESERVED_SLUGS.includes(s)),          // uniqueness is checked by the backend / mock store
// Super Admin may change a slug after creation, behind a confirm dialog that warns old links
// break. No alias or redirect table for now (A7).
```

**Derived, never stored** (computed from the records, per CLAUDE.md "every number is derived"):

| Value | Definition |
|---|---|
| `seatsUsed` | *(replaced by §3.4 / 07 Q44: active BDEs + pending BDE invites)* number of **active users** (OWNER, MANAGER, BDE and VIEWER all count) **+ pending invites** (A1). Per A9, an invite that is `PENDING` but past `expiresAt` is treated as `EXPIRED` and does not reserve a seat **(approved 2026-10-16)** |
| `activeCandidates` | *(replaced by §3.4 / 07 Q45: a BDE is assigned and the status is working)* candidates whose status is `ON_BENCH`, `INTERVIEWING` or `OFFER`. `PLACED`, `PAUSED` and `INACTIVE` do not count (A2) |
| `canAddSeat` / `canAddCandidate` | `seatsUsed < seatLimit` / `activeCandidates < candidateLimit`. **These drive the block** on new additions: at the limit you can't add one more |
| `isOverSeatLimit` / `isOverCandidateLimit` | `seatsUsed > seatLimit` / `activeCandidates > candidateLimit`. Over, not at: a firm exactly at its limit is not flagged |
| `isOverLimit` | either of the two above. Shown as a flag on the admin firms list (A4) |

`SessionSchema.seatsUsed`, `seatLimit`, `activeCandidates` and `candidateLimit` stop being stored in
the session: usage is derived, and the two limits live on `Firm` (07 T2).

**Over-limit rule (A4).** When `canAddSeat` / `canAddCandidate` is false (at or over a limit), **block new additions**: sending an invite,
creating a candidate, reactivating a user, reactivating a candidate. ("Reactivating" here means a
*user* or a *candidate*, never the firm: reactivating a suspended firm is not blocked by a limit.) The message names the limit
("Your plan allows 10 seats; 10 are in use."). **Never auto-remove or deactivate anything.** After
a downgrade, existing users and candidates keep working.

#### Plan — a template, no billing (07 §7)

```ts
export const PlanSchema = z.object({
  id: z.string(),
  name: z.string(),                        // e.g. "Starter"
  seatLimit: z.number().int(),             // copied onto Firm.seatLimit when the plan is assigned (A3)
  candidateLimit: z.number().int(),        // copied onto Firm.candidateLimit when assigned (A3)
  features: z.array(z.string()),           // display labels only; no feature flags until something gates on them (A15)
  isActive: z.boolean(),                   // false = hidden from new firms, kept for existing ones
});                                        // no price fields: no billing in the frontend (CLAUDE.md)
```

**Copy, don't override (A3).** A plan is a template. Editing a plan **never changes existing firms**;
only assigning (or re-assigning) a plan copies its limits onto the firm. `Firm.seatLimit` and
`candidateLimit` are the limits that apply.

#### Invite — how every user joins (07 Q11)

```ts
// The fields, without the cross-field rule, so .extend / .pick / .omit keep working
// (a refined Zod schema can't be extended). Validate a whole invite with InviteSchema.
export const InviteBaseSchema = z.object({
  id: z.string(),
  firmId: z.string().nullable(),           // null = invite to the BenchQ platform team
  email: z.string().email(),               // who is invited; the token is sent here
  inviteeName: z.string().nullable(),      // the name the inviter gave, prefilled on /invite/[token];
                                           // the person may change it when accepting (07 Q31). null = not given
  role: z.union([FirmRole, z.literal('PLATFORM_ADMIN')]),
  invitedByUserId: z.string(),             // a firm user or a PlatformUser id
  status: z.enum(['PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED']),
  expiresAt: z.string().datetime(),        // createdAt + 7 days (A9)
  createdAt: z.string().datetime(),
});

// A11: firmId is null  ⇔  role is PLATFORM_ADMIN
export const InviteSchema = InviteBaseSchema.superRefine((invite, ctx) => {
  if ((invite.firmId === null) !== (invite.role === 'PLATFORM_ADMIN')) {
    ctx.addIssue({ code: 'custom', path: ['firmId'], message: 'firmId must be null exactly when role is PLATFORM_ADMIN' });
  }
});                                        // the `[token]` in /invite/[token] is an opaque secret the
                                           // backend owns: it is not a field here and never in a fixture
```

| Rule | Decision |
|---|---|
| Lifetime | 7 days (A9) |
| Resend | keeps the **same `Invite` row**, issues a **new token** (the old one stops working) and resets `expiresAt` to now + 7 days (A9) |
| Expiry in the UI | the frontend may treat `PENDING` with `expiresAt` in the past as `EXPIRED` (A9) |
| One OWNER | **exactly one OWNER per firm** (A10). Transferring ownership is a Super Admin action, out of scope for now |
| Who invites whom | an OWNER can invite `MANAGER`, `BDE` or `VIEWER`, **not** `OWNER` (A10). The firm's single OWNER is invited by a Super Admin when the firm is created **(approved 2026-10-16)**. No cap on VIEWERs beyond seats (A10) |
| Platform staff | any `PLATFORM_ADMIN` can invite platform staff; `PLATFORM_ADMIN` is the only platform role (A11) |
| Seats | a `PENDING`, unexpired firm invite reserves a seat (A1) |

*Who may send an invite* is a permission, decided in Phase C (`member.invite`: OWNER only for firm
roles; any `PLATFORM_ADMIN` for platform staff). The schema only constrains the shape above.

#### PlatformUser — BenchQ staff (07 §7)

```ts
export const PlatformUserSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().email(),
  role: z.literal('PLATFORM_ADMIN'),       // the only platform role (A11)
  isActive: z.boolean(),
  lastActiveAt: z.string().datetime().nullable(),
});                                        // no firmId: platform users belong to no firm (07 Q9)
```

#### Notifications and password-reset approvals — Q54

```ts
export const NotificationSchema = z.object({
  id: z.string(),
  type: z.string(),                        // extensible event kind; first: PASSWORD_RESET
  entityId: z.string(),                    // id of the typed entity; never a secret or reset URL
  requestStatus: z.string().nullable(),    // present for PASSWORD_RESET notifications
  canReissue: z.boolean(),                 // true only for the approver who approved the request
  title: z.string(),
  detail: z.string(),
  createdAt: z.string().datetime(),
  readAt: z.string().datetime().nullable(),
  resolvedAt: z.string().datetime().nullable(),
});

export const PasswordResetRequestSchema = z.object({
  id: z.string(),
  requesterUserId: z.string(),
  requesterRole: FirmRole,
  approverRole: z.enum(['OWNER', 'MANAGER', 'PLATFORM_ADMIN']),
  firmId: z.string(),
  status: z.enum(['PENDING', 'APPROVED', 'DENIED', 'EXPIRED', 'COMPLETED', 'CANCELLED']),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),         // approval request lifetime: 24 hours
  decidedAt: z.string().datetime().nullable(),
});
```

`notifications` is addressed to exactly one firm user or one platform user. Firm notifications carry their
`firmId`; platform notifications have no firm. `password_reset_requests` is firm-owned, points to the requesting
`User`, and records the designated approver (a same-firm `User` or the Super Admin tier). A BDE's approver is its
assigned active Manager, or its own firm Owner when no active same-firm Manager is assigned; a Manager's approver
is their own firm Owner; an Owner's approver is a Super Admin. A VIEWER follows the Owner path. The Super Admin
does not initiate this flow. A stale or inactive designated approver expires the request; a BDE Manager already
inactive at routing time goes to the same-firm Owner. No request crosses firms.

  If no eligible approver exists, no request is created and the account is not frozen; the requester can retry once
  an active same-firm Owner or Super Admin is available.

Creating a valid request immediately freezes the unchanged old password and revokes all sessions. Denial or request
expiry unlocks it; successful completion replaces it. The 24-hour request deadline is independent of the 30-minute
reset-link lifetime. The request row stores only a hash of the one-use link. On approval the raw URL is returned
once to the approver's UI for manual sharing; it is never emailed, logged, stored in a notification or included in
this DTO. A replacement link invalidates the previous link.

The public forgot-password response is generic for known/unknown, inactive, VIEWER and Super Admin emails. Only an
active eligible firm account with an approver creates a request. One pending request per account; per-IP and
per-keyed-email rate limits; repeated submissions do not extend expiry. Since the account is frozen before the
approver decides, someone who knows an email can temporarily lock that account; this trade-off is mitigated, not
eliminated, by rate limits, deduplication, notifications and expiry.

Approval permissions are `notification.approve` (OWNER/MANAGER; request recipient is checked too) and
`platform.notification.approve` (Super Admin only). A platform support view has no approval permission.

#### `firmId` on records (07 §7, 07 Q13, A17)

| Record | Change | Note |
|---|---|---|
| Candidate, User | none | already have `firmId` |
| Job, Application, Resume, Record (candidate record), Document, Inbox (`CandidateInbox`, `InboxMessage`, `MailboxConnection`) | add `firmId: z.string()` | required; every fixture gets one in Phase T (T3) |
| **Agent and tailoring runs** | add `firmId: z.string()` | **required** (A17): `/admin/system` needs AI spend by firm, and deriving it through joins is fragile |
| LedgerEntry | add `firmId: z.string().nullable()` | rule below |
| Company (and `CompanyVerification`) | none | global reference data (07 Q13) |

**Ledger `firmId` rule (A13).** Any event *about a firm* carries that firm's `firmId`; `null` only for
platform-only events.

| `firmId` set (appears in that firm's `/[firm]/ledger`) | `firmId` null (only in `/admin/audit`) |
|---|---|
| `FIRM_CREATED`, `FIRM_SUSPENDED`, `FIRM_REACTIVATED`, `PLAN_CHANGED`, firm invites (`INVITE_SENT` / `INVITE_ACCEPTED` / `INVITE_REVOKED` with a firm), `ADMIN_ACCESS`, `ADMIN_ACCESS_END` | admin sign-ins, platform-team invites, plan **catalogue** edits |

`/admin/audit` shows everything, null and non-null.

#### Ledger actions and actors (07 §4)

```ts
// LedgerEntrySchema.action — existing values kept, these added:
'ADMIN_ACCESS_END',    // a support view ended (exit, expiry or sign-out)
'FIRM_CREATED', 'FIRM_SUSPENDED', 'FIRM_REACTIVATED',
'PLAN_CHANGED',        // a firm's plan or limits changed. `summary` states before and after
                       // (A14), e.g. "Starter → Growth, seats 5 → 10"
'INVITE_SENT', 'INVITE_ACCEPTED', 'INVITE_REVOKED',
'ASSIGN',              // a candidate's manager or BDE set or changed (§3.4, 07 Q43)
// `actorType` already has 'PLATFORM_ADMIN'; `ADMIN_ACCESS` (support view started) and `LOGIN` already exist
```

**No `PlanChange` entity (A14).** A firm's plan history is *derived* from its `PLAN_CHANGED` ledger
entries.

**Ledger entity types for tenancy events (lowercase, like every `entityType` in the ledger fixtures;
07 Q30).** `entityType` stays `z.string()`; these are the values the platform tier writes:

| `entityType` | Written by | `firmId` |
|---|---|---|
| `firm` | `FIRM_CREATED`, `FIRM_SUSPENDED`, `FIRM_REACTIVATED`, `UPDATE` (edit, slug change), `PLAN_CHANGED` for a **plan change** | the firm |
| `firm_limits` | `PLAN_CHANGED` for **custom limits** ("Adjust limits"); the firm's "custom limits" mark is derived from it (07 Q30) | the firm |
| `invite` | `INVITE_SENT` (sent or resent), `INVITE_ACCEPTED`, `INVITE_REVOKED` | the firm, or null for a platform-team invite |
| `user` | `STATE_CHANGE` when a firm user is deactivated or reactivated (07 Q30) | the firm |
| `platform_user` | `STATE_CHANGE` when staff are deactivated; `LOGIN` | null |
| `plan` | `CREATE` / `UPDATE` on the plan catalogue (implication 3) | null |
| `support_view` | `ADMIN_ACCESS`, `ADMIN_ACCESS_END` (07 P4); `entityId` is the support view's id | the firm |
| `password_reset_request` | 07 Q54, existing actions only: `CREATE` (the request, actor `SYSTEM`: it comes from a signed-out page), `STATE_CHANGE` (approved or denied, under the approver's name, a Super Admin's included; expired, `SYSTEM`), `UPDATE` (a fresh link, under the approver's name); completed, `STATE_CHANGE`, `SYSTEM`. `entityId` is the request's id; no entry holds a link or token | the requester's firm |

#### Decisions — answers to the 17 open questions (2026-10-14)

| A# | Topic | Decision | Lands in |
|---|---|---|---|
| 1 | Seat | every active firm user counts; pending invites reserve a seat; `seatsUsed` = active users + pending invites, derived | *Derived* table |
| 2 | Active candidate | status `ON_BENCH`, `INTERVIEWING` or `OFFER`; derived | *Derived* table |
| 3 | Plan vs firm limits | copy, don't override; `Firm` holds the effective limits; editing a plan never changes existing firms | `Plan`, `Firm` |
| 4 | Over limit | block new additions with a message naming the limit; never auto-remove; downgrades leave existing users working; admin list shows a derived "over limit" flag | Over-limit rule |
| 5 | Trial / lifecycle | no TRIAL now (add with billing); ONBOARDING → ACTIVE when the owner accepts; only Super Admin suspends or reactivates | `Firm.status` |
| 6 | Firm profile | add `contactPhone: string \| null` only; owner = primary contact, derived; GST, billing email, address deferred | `Firm` |
| 7 | Slug | rules in `Firm`; Super Admin may change it behind a confirm dialog; no alias or redirect table | `Firm.slug` |
| 8 | Suspended firm | users can still sign in and see the suspended screen | `Firm.status`, 07 §2.5 |
| 9 | Invite lifetime | 7 days; resend keeps the row, new token, `expiresAt` + 7 days; UI may treat past-due PENDING as EXPIRED | `Invite` |
| 10 | Owner and roles | exactly one OWNER per firm; an OWNER invites MANAGER, BDE or VIEWER, not OWNER; ownership transfer is Super Admin, out of scope; no VIEWER cap beyond seats | `Invite` |
| 11 | Platform staff | any `PLATFORM_ADMIN` invites staff; only platform role; refinement `firmId` null ⇔ `PLATFORM_ADMIN` | `Invite` |
| 12 | Support view | fixed 60 minutes, no extension (start a new view); firm sees admin's name and the reason as written, not the email | `SupportView` |
| 13 | Ledger `firmId` | firm events carry the firm's id and show in `/[firm]/ledger`; null only for platform-only events; `/admin/audit` shows all | Ledger rule |
| 14 | Plan history | no `PlanChange` entity; derived from `PLAN_CHANGED` entries whose summary has before and after | Ledger actions |
| 15 | `Plan.features` | display labels only | `Plan` |
| 16 | `planId` | required in every status, ONBOARDING included | `Firm` |
| 17 | Agent / tailoring runs | firm-scoped: add `firmId` | `firmId` table |

#### Implications — approved 2026-10-16

These follow from the answers above but the owner did not state them. Each is drafted as the
obvious reading and marked **(approved 2026-10-16)** where it appears. Tell me if any is wrong.

1. **Expired invites free their seat.** A1 says pending invites reserve a seat and A9 says a past-due
   PENDING invite may be treated as EXPIRED, so an expired invite stops reserving one.
2. **The one OWNER is invited by a Super Admin** at firm creation (A10 says an OWNER cannot invite an
   OWNER, and A5 says the firm turns ACTIVE when the owner accepts). So `Invite.role = 'OWNER'` with a
   `PlatformUser` as `invitedByUserId` is valid, and the "not OWNER" rule applies to firm-user inviters.
3. **Plan catalogue edits** (create or edit a `Plan`, `firmId` null) use the existing `CREATE` /
   `UPDATE` actions with `entityType: 'plan'` (lowercase, see *Ledger entity types*); no new action was requested.
4. **An unexpired PENDING invite blocks the one-OWNER rule too:** a firm cannot hold both an active
   OWNER and a pending OWNER invite.
5. **Reactivating a firm** (SUSPENDED → ACTIVE) is not blocked by over-limit. In A4, "reactivating"
   means a **user or candidate**, never the firm; the block applies to new additions only.

---

### 3.2 System contracts — APPROVED (2026-10-19); AiUsage and UsageSummary BUILDING (2026-11-27)

> **Status: approved, not built.** Every open question (S1–S12) was answered on 2026-10-19 (07 Q33, Q34)
> and the answers are applied below. **Nothing is built from it yet** — no schema, fixture, adapter or
> screen; `/admin/system` stays a placeholder and AI spend stays hidden on the overview until it is built
> (07 Q29, docs/04 §14.9).
>
> **Grounded in the backend** (JobNavigator, `backend/`), so the mapper has something to map:
> `GET /health` (no DB; `{"status":"ok","commit":…,"mode":…}`, the baked build commit and the deployment mode the
> deployer reads, 2026-12-05; production layer step 5 dropped the app version from it, so the API row's `version`
> below needs a Super Admin-only source when this is built),
> `GET /ready` (the database answers at this code's schema), `scrape_log` (one row per search/company scrape:
> `jobs_found`, `new_jobs`, `error`, `is_warning`, `source_breakdown`, `duration_seconds`, `ran_at`),
> `job_runs` (scheduled jobs: `job_type`, `trigger`, `status`, times, `error`) and `llm_call_log`
> (`purpose`, `provider`, `model`, input/output/cache tokens, `cost_usd` float, `duration_ms`,
> `success`, `job_id`). **None of them carries a firm** — the backend is single-tenant (D1/D2).

All three are **platform data**: read by `PLATFORM_ADMIN` on `/admin/system` only, never shown to a
firm. Every total on that page is **derived** from these rows (CLAUDE.md), never stored.

#### HealthCheck — is each part of the system working?

```ts
export const HealthComponent = z.enum([
  'API',            // the FastAPI process (GET /health today)
  'DATABASE',       // Postgres reachable
  'SCRAPER',        // the last scraper run (rule below)
  'LLM_PROVIDER',   // the AI provider reachable
]);                 // S1 (answered, 07 Q33): only what the backend can actually report — nothing invented

export const HealthStatus = z.enum(['OK', 'DEGRADED', 'DOWN', 'UNKNOWN']);
// UNKNOWN = no check result yet, or the check itself failed to run

export const HealthCheckSchema = z.object({
  component: HealthComponent,
  status: HealthStatus,
  checkedAt: z.string().datetime(),
  latencyMs: z.number().int().nonnegative().nullable(),
  /** Short, human, no secrets or stack traces: "3 consecutive empty scrapes on LinkedIn". */
  detail: z.string().nullable(),
  /** Backend version for API; null elsewhere. */
  version: z.string().nullable(),
});
```

- **History (S2) and retention (S7):** checks are stored and kept **30 days**; `/admin/system` shows each
  component's current status and its uptime over 7 and 30 days, derived from the stored checks.
- **`SCRAPER` reports the last run** (S1: what the backend can report): `OK` when the latest ScraperRun
  succeeded, `DEGRADED` when it was a warning, `DOWN` when it failed, `UNKNOWN` before any run; `detail`
  names the run and its time.

#### ScraperRun — one scrape of one search or company

```ts
export const ScraperRunSchema = z.object({
  id: z.string(),
  /** S5 (answered, 07 Q33): the firm when the run was for a firm; null for a shared run. */
  firmId: z.string().nullable(),
  target: z.object({
    kind: z.enum(['SEARCH', 'COMPANY']),
    id: z.string().nullable(),       // null once the search/company is deleted (the backend keeps the row)
    label: z.string(),               // "Java developers · Dallas" / "Acme Corp careers"
  }),
  trigger: z.enum(['SCHEDULED', 'MANUAL']),
  status: z.enum(['SUCCEEDED', 'WARNING', 'FAILED']),   // WARNING = backend is_warning (one board empty)
  jobsFound: z.number().int().nonnegative(),
  newJobs: z.number().int().nonnegative(),
  /** Per board, for multi-board runs; empty for a single-source scrape. */
  sources: z.array(z.object({
    board: z.string(),                // "indeed", "linkedin", "zip_recruiter"
    seen: z.number().int().nonnegative().nullable(),
    new: z.number().int().nonnegative().nullable(),
    error: z.string().nullable(),
  })),
  error: z.string().nullable(),        // human summary, no stack trace
  startedAt: z.string().datetime(),
  durationSeconds: z.number().nonnegative().nullable(),
});
```

**Retention (S7, answered):** scraper runs are kept **90 days**.

#### AiUsage — one call to an AI model (updated 2026-11-27: Phase S restarted, Abdul approved)

The backend's `llm_call_log` row, one per model call. Read **only as period summaries** (`UsageSummary`
below); no screen lists raw calls. Two changes to the 2026-10-19 contract, both because of what was built since:

- **The use cases are the ones that exist** (they replace S8's list, whose job scoring, studio rewrite and job
  parsing were never built): `RESUME_TAILOR` (`resume_tailor`), `RESUME_PARSE` (`resume_parse`), `SEARCH_TITLES`
  (`search_titles`), `EMAIL_CLASSIFY` (`email_classification`), `PRESET_TEST` (`preset_test:<use case>`, 08 Q16),
  `ADMIN_ASSISTANT` (`admin_assistant`, the admin chat), `AUTOFILL` (`autofill_routing` and `autofill_draft`, the
  extension's Autofill: one use case for both, added 2026-12-10), and `OTHER` for any other purpose.
- **A call can have no firm (amends S6):** preset tests and the admin assistant are platform cost, charged to no
  firm (08 Q16). Every call made for a firm still carries its `firmId`.

Cost is **micro-US-dollars**, an integer: each row's `cost_usd` is rounded to whole micro-dollars before it is
summed, so totals never drift (S3). The backend prices each call (S4). Failed calls count when billed (S12). An
Autofill call makes one attempt and is logged at the charge OpenRouter reports for it, its cached input counted apart
(2026-12-10); every other call is priced from the price list as before.

#### UsageSummary — AI spend and search activity for a period (2026-11-27)

`GET /api/admin/usage?from=YYYY-MM-DD&to=YYYY-MM-DD[&firm=<firmId> | &scope=platform]` (Super Admin only). `from` and
`to` are IST calendar days, both included (S11). Three scopes (2026-11-27): **firms** (the default: every client firm,
platform cost left out), **firm** (`firm=`: one firm) and **platform** (`scope=platform`: the platform's own cost only,
preset tests and the admin assistant; it has no tailorings or searches). Every number is summed from the rows at
request time, never stored.

```ts
UsageTotals = {
  calls: number, failedCalls: number,
  inputTokens: number, outputTokens: number, cacheReadTokens: number, cacheWriteTokens: number,
  costMicroUsd: number,
}
UsageSummary = {
  period: { from: string, to: string },               // the IST days asked for
  scope: "firms" | "firm" | "platform",
  firmId: string | null,                                // the firm, for scope "firm"
  ai: {
    total: UsageTotals,
    byUseCase: ({ useCase: AiUseCase, tested: string | null } & UsageTotals)[],   // tested: what a preset test tested
    byFirm: ({ firmId: string | null, firmName: string | null } & UsageTotals)[],   // null = platform
    byModel: ({ modelId: string } & UsageTotals)[],
    byPreset: ({ useCase: AiUseCase, presetId: string, presetName: string, version: number } & UsageTotals)[],
    byDay: ({ date: string } & UsageTotals)[],          // IST days with at least one call
  },
  firmCosts: { firmId, firmName, resumeParse, resumeTailor, emailClassify, searchTitles, other, total }[] | null,
                                                      // scope "firms": every client firm's cost by step (micro-dollars)
  tailorings: { completed: number, failed: number,
                costPerCompletedMicroUsd: number | null } | null,   // null for scope "platform"
  search: {
    searches: number, failedSearches: number, captures: number,   // job searches; extension captures
    found: number, saved: number,                                 // jobs found and kept, every source
    bySource: { source: string, found: number, saved: number, skipped: number }[],
    byFirm: { firmId: string, firmName: string, searches: number, found: number, saved: number }[],
    titlesCostMicroUsd: number,                                   // the AI search titles: search's only cost
  } | null,                                                       // null for scope "platform"
}
```

Search has **no paid service** today (Indeed and LinkedIn are read directly, freehire.me is free): its only cost
is the AI search titles, which `ai.byUseCase` also counts. A paid source added later adds its own cost here.

**Retention (S7, answered):** AI usage rows are kept **13 months**.

#### Questions for sign-off — all answered (07 Q33, Q34)

| # | Question | Draft default |
|---|---|---|
| S1 | Which health components exist? | **Answered (07 Q33):** only what the backend can report — `API`, `DATABASE`, `SCRAPER` (last run), `LLM_PROVIDER` (reachability). Nothing invented |
| S2 | Keep health history (for uptime over time), or current state only? | **Answered (07 Q34):** keep the 30 days S7 retains; show uptime over 7 and 30 days per component |
| S3 | Currency and unit for AI cost | **Answered (07 Q33):** USD, stored as whole micro-dollars |
| S4 | Who prices an AI call? | **Answered (07 Q34):** the backend, at call time, from the provider's price list; the frontend never prices |
| S5 | Are scrapes firm-scoped or platform-wide? | **Answered (07 Q33):** `firmId` when the run was for a firm; null for a shared run |
| S6 | Can an AI call have no firm? | **Answered (07 Q33):** no — every AI usage row carries `firmId` (required) |
| S7 | Retention | **Answered (07 Q33):** AI usage 13 months; scraper runs 90 days; health checks 30 days |
| S8 | The full list of AI purposes; is `OTHER` acceptable? | **Answered (07 Q34):** resume tailoring, full job scoring, light job scoring, email classification, resume text rewrite (studio "Ask AI"), resume parsing (upload), job description parsing (capture), and `OTHER` |
| S9 | Is AI spend ever shown to a firm? | **Answered (07 Q34):** no — Super Admin only |
| S10 | Budgets or alerts now? | **Answered (07 Q34):** not now |
| S11 | Time zone for period boundaries | **Answered (07 Q34):** IST, like the rest of the admin area |
| S12 | Do failed AI calls count in spend? | **Answered (07 Q34):** yes, when the provider billed them |

### 3.3 Firm working rhythm — WITHDRAWN 2026-11-08 (07 Q59); work hours back 2026-11-17 (07 Q67)

> **Withdrawn, never built.** The product owner dropped the shift window and the follow-up cadence on 2026-11-08: no
> columns, no endpoint, and `settings/firm` shows neither. Kept below only as a record of what was proposed.
>
> **Work hours, 2026-11-17 (07 Q67, Zuhair; pending Abdul):** `firms.work_start`, `firms.work_end` (`Firm.workStart`,
> `workEnd`, "HH:MM" in `primaryTimezone`; migration 0031). **Required, no default**: the Super Admin enters them when
> creating the firm (`POST /api/admin/firms {work_start, work_end}`); every firm that existed got 18:30–04:00. The end
> may be past midnight; start ≠ end (400 "The work hours can't start and end at the same time."). The **OWNER** changes
> them on `settings/firm` (`PATCH /api/firms/{firm}/work-hours`, `firm.editHours`; one `UPDATE` ledger entry, entity
> `firm`, with the hours before). A **work day** runs from one start to the next (searches run at any time); the daily
> job-search limits reset at the start; a candidate's **Days** count from it (§6.w "Days"). Nothing else reads them.

Two additions to `FirmSchema` (§3.1). Both are set when a firm is created (to the defaults below) and
edited by the OWNER on `settings/firm`; a support view reads them.

```ts
// src/lib/schemas/tenancy.ts — FirmSchema additions (draft)
const ClockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);   // "HH:MM", 24-hour

shiftWindow: z.object({
  start: ClockTime,                       // default "18:30"
  end: ClockTime,                         // default "00:30"; end earlier than start = crosses midnight
}),                                       // read in the firm's primaryTimezone (no timezone of its own)

// followUpCadence: dropped with follow-ups (removed, 07 Q61).
```

| Value | Default | Rules |
|---|---|---|
| `shiftWindow` | 18:30 – 00:30 in `primaryTimezone` | Times only; the window may cross midnight; start ≠ end. Shown with the timezone's abbreviation (IST for the beachhead) |

**Questions with this draft** (proposed answers in brackets):

1. ~~Follow-up cadence questions~~: dropped with follow-ups (removed, 07 Q61).
2. **What the shift window drives.** *(Proposed: display only for now — the focus-mode timer and the
   "shift" range on dashboards read it; nothing is blocked outside the window.)*
4. **Ledger.** *(Proposed: editing either logs `UPDATE` with `entityType: "firm"`, as other firm edits do.)*

### 3.4 Firm hierarchy — APPROVED 2026-10-26 (07 Q40–Q51)

> **Status: approved by the product owner on 2026-10-26** (07 §0 Q40–Q50; Q51 on 2026-10-27). Plan and modules:
> `docs/candidate-onboarding/`. **Schemas in onboarding module 01; the derivations (seats, limit, load) change in
> module 02.** The Q50 fields (`workSettings`, `preferredLocations`, `contactNotes`) are final since migration 0015 (2026-11-04).

The firm's layers are fixed: **OWNER → MANAGER → BDE → candidate** (Q40).

```ts
// src/lib/schemas/session.ts — UserSchema (base) gains:
managerId: z.string().nullable(),      // the MANAGER this BDE reports to. null for every non-BDE. A BDE has one,
                                       // except a BDE from before the hierarchy, null until the OWNER sets one (Q51)

// src/lib/schemas/tenancy.ts — InviteBaseSchema gains:
managerId: z.string().nullable(),      // the BDE's manager-to-be (Q40). null for non-BDE invites. A new BDE invite
                                       // always names one (checked when sent); an older one may be null (Q51)
```

`UserSchema` and `InviteSchema` are refined like `InviteSchema` already is (a base object plus `superRefine`):
only a BDE (user or invite) has a `managerId`. That a **new** BDE or BDE invite has one, and that it is an active
MANAGER of the same firm, is a store/backend check: users and invites from before the hierarchy may lack one (Q51).

**Derived, never stored** (replaces the seat and candidate rows of §3.1's table):

| Value | Definition |
|---|---|
| `seatsUsed` | active users **with role BDE** + pending, unexpired invites **with role BDE** (Q44). OWNER, MANAGER and VIEWER are free and unlimited; `seatLimit` means BDE seats |
| working statuses | `ON_BENCH`, `INTERVIEWING`, `OFFER` (Q45). One list in `src/lib/derive/tenancy.ts` |
| assigned candidates | candidates with a BDE (`bdeId` not null) **and** a working status. What `candidateLimit` counts (Q45). Creating a candidate is never blocked; assigning a BDE is, at the limit |

Ledger: `ASSIGN` (`entityType: "candidate"`) whenever a candidate's manager or BDE is set or changed, summary
"Assigned to {BDE} ({manager})" or "Handed to {manager}", with "(from {previous})" on a move; its `note` is the
handoff note. Changing a BDE's manager logs `UPDATE` on the `user`.

---

### 3.5 AI setup — APPROVED 2026-11-22 (Zuhair with Abdul), BUILT (migration 0032)

Platform data, Super Admin only (`ai.manage`), never shown to a firm. The rules are in
[08-ai-presets.md](./integration/08-ai-presets.md).

```ts
AiSetup = {
  provider: { provider: "openrouter", isKeySet: boolean, keyLast4: string | null, updatedAt: string | null },
  providers: { id: string, label: string }[],
  models: { id, modelId, label, isHidden: boolean, inUse: boolean }[],
  limits: { resumeTailor: number, resumeParse: number },   // 1-200, per backend process
  efforts: string[],
  useCases: {
    key: "resume_parse" | "resume_tailor" | "search_titles" | "email_classification",
    label: string, takesEffort: boolean, modelIds: string[],
    prompts: { name, label, placeholders: string[], optional: boolean }[],
    presets: { id, module, name, notes, isActive, archivedAt: string | null,
               current: { version, modelId, effort, prompts: Record<string, string>, createdAt } }[],  // the version in use
  }[],
}
```

Tables: `ai_provider` (one row; `api_key_encrypted`, `key_last4`), `ai_models`, `ai_presets` (at most one active per use
case; `current_version`, 0036: the version in use), `ai_preset_versions` (never edited). `llm_call_log` gains `preset_id` and `preset_version`.

| Route under `/api/admin/ai` | What it does |
|---|---|
| `GET /`, `GET /available-models` | The setup; OpenRouter's live model list |
| `PUT /provider` | Tests, then saves the provider and key. 422 rejected; 409 unreachable, unless `force` |
| `POST /models`, `DELETE /models/{id}` | Approves a model from the live list; hides one no active preset uses |
| `POST /presets`, `PATCH /presets/{id}` | Creates or edits a preset; a model, effort or prompt change is a new version |
| `GET /presets/{id}/versions` | The preset's history: `{ versions: [...] }`, newest first, each in `current`'s shape plus `used` (a run used it; a preset test isn't a run) (2026-11-27) |
| `DELETE /presets/{id}/versions/{version}` | Deletes any version **but the one in use**; the versions after it move down a number, and so do the call-log records of their runs; the deleted version's calls keep their cost and lose their version. Refused while a tailoring runs, for a tailoring preset. Logged (2026-11-27) |
| `POST /presets/{id}/use-version` | `{ version, force }`: makes that version the one in use; **no new version is saved** and runs record the version they ran. Checked like an edit (approved model, prompt rules, a test for an active preset); logged as a switch (2026-11-27) |
| `POST /presets/{id}/activate`, `/archive`, `/restore` | Makes it active after testing it (refused if its model is no longer approved); archives one that isn't active; brings an archived one back, not active |
| `POST /presets/{id}/test-run` | Runs a pasted sample or a built-in fictional sample for either Autofill preset. The run records platform AI usage. |
| `PATCH /limits` | Sets the tailoring and parser limits, applied without a restart |

Email classification's `prompts` are `state` and `question`, each JSON text. A save is refused unless `state` uses
`{subject}` and `{body}` and `question` keeps its key, `choice` type and the 10 category names. A version from before
they were editable holds only `instructions` and is shown and run as the same State and Question.

### 3.6 Admin assistant — 2026-11-27 (Zuhair; Abdul approved restarting Phase S)

A chat in the **Ask AI** panel on every admin page (Super Admin only; docs/04 §14.9c) that answers questions about everything the admin panel shows. The
model (the `admin_assistant` AI preset, GPT-6 Luna by default) never guesses a number: it reads every one through
read-only **tools** on the server, which reuse the panel's own queries (`backend/usage/summary.py` for AI spend and
search). It has no write path.

**Nothing personal reaches OpenRouter.** Tools return counts, ids of nothing personal, roles and money; no person's
name, email, phone, résumé or message text, and no firm name: a firm is a placeholder such as `FIRM-3A9B1C`, stable
for that firm. The admin's own question has firm names and slugs swapped for their placeholders, and emails and phone
numbers replaced, before it is sent. The reply comes back with its placeholders, and the response lists each one's
firm name, so the browser shows names: they never leave the server for OpenRouter. **No history:** nothing is stored;
the page keeps the conversation until it is closed and sends it with each question.

`POST /api/admin/assistant`

```ts
AssistantRequest = {
  messages: { role: "user" | "assistant", content: string }[],   // the conversation so far, the question last
}                                                                // at most 30 messages, each at most 4,000 characters
AssistantReply = {
  reply: string,                                  // the answer, its firms as placeholders
  names: Record<string, string>,                  // placeholder -> firm name, for the browser only
  toolsUsed: string[],                            // the tools the answer read, in order
}
```

The tools: `list_firms`, `ai_spend` (firms' cost only), `platform_spend` (platform cost only: preset tests, the
assistant; used only when asked), `tailoring_summary`, `search_summary`, `activity_summary`, `plans_summary`,
`ai_setup`, `preset_history`, `audit_summary`, `system_status`, `pending_requests`, `team_summary`, `support_views`. `ai_spend` and
`platform_spend` take a `use_case` (one use case only, e.g. the parser's cost per firm). The cost, tailoring, search
and activity tools also give the previous period (the same days of the month before for a period from the 1st, else
the same number of days just before) and the change, ready to quote. Each takes IST days
(`from`, `to`) and a firm placeholder where it applies; no firm means every firm. A call to the model is logged with no
firm under `admin_assistant` (§3.2 `ADMIN_ASSISTANT`). `NOT_CONFIGURED` (503) when the assistant has no key or preset;
`UPSTREAM_FAILED` (502) when the model can't be reached.

## 4. Candidate

```ts
// src/lib/schemas/candidate.ts

/** JobNavigator-aligned: reusable Q&A pairs — this is the prefill panel. */
export const QaBankEntrySchema = z.object({
  id: z.string(),
  question: z.string(),
  answer: z.string(),
  category: z.enum([
    'WORK_AUTH', 'COMPENSATION', 'AVAILABILITY', 'RELOCATION',
    'EXPERIENCE', 'BEHAVIOURAL', 'OTHER',
  ]),
  useCount: z.number().int(),
  lastUsedAt: z.string().datetime().nullable(),
});

export const CandidateSchema = z.object({
  id: z.string(),
  firmId: z.string(),

  fullName: z.string(),
  email: z.string().email().nullable(),
  phone: z.string().nullable(),
  linkedinUrl: z.string().url().nullable(),
  city: z.string().nullable(),
  state: z.string().nullable(),
  country: z.string().nullable(),   // from the active base résumé (07 Q57); null when it names none; never defaulted
  willingToRelocate: z.boolean(),

  workAuth: WorkAuth,
  workAuthExpiry: z.string().datetime().nullable(),
  needsSponsorship: z.boolean(),
  needsTransfer: z.boolean(),

  employmentTypes: z.array(EmploymentType),
  rateMin: z.number().nullable(),
  rateTarget: z.number().nullable(),

  status: CandidateStatus,
  benchStartDate: z.string().datetime().nullable(),
  availableFrom: z.string().datetime().nullable(),
  noticePeriodDays: z.number().int().nullable(),

  yearsExperience: z.number().nullable(),
  primaryRole: z.string().nullable(),
  targetRoles: z.array(z.string()),

  managerId: z.string(),                 // the candidate's MANAGER. Always set (07 Q41)
  bdeId: z.string().nullable(),          // the one BDE (Q42); null = "Needs a BDE". When set, that BDE's
                                         // managerId equals managerId

  workSettings: z.array(RemoteMode),     // remote / hybrid / on-site, several allowed (Q50, final)
  preferredLocations: z.array(z.string()), // "City, ST"
  contactNotes: z.string().nullable(),   // how to reach them, interview windows ("Notes for the BDE")
  preferredIndustries: z.array(z.string()), // step 4 (was inside `persona`, dropped in 0015)
  dealBreakers: z.array(z.string()),     // step 4 (same)

  qaBank: z.array(QaBankEntrySchema),     // always [] on the backend since 0019 (no `candidates.qa_bank`; each résumé
                                         // version's `autofill` instead, §8.1); kept for the Documents tab until it goes

  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

/**
 * DERIVED — never stored in a fixture.
 * Computed in src/lib/derive/candidate-stats.ts from applications + events.
 */
export const CandidateStatsSchema = z.object({
  candidateId: z.string(),
  status: CandidateStatus,
  applicationsSubmitted: z.number().int(),
  distinctCompanies: z.number().int(),
  distinctRoles: z.number().int(),
  responsesReceived: z.number().int(),
  interviewsScheduled: z.number().int(),
  offersReceived: z.number().int(),
  applicationsOpen: z.number().int(),
  responseRatePct: z.number(),
  daysOnBench: z.number().int(),
  firstApplicationAt: z.string().datetime().nullable(),
  lastActivityAt: z.string().datetime().nullable(),
  isAtRisk: z.boolean(),                  // no activity in 7 days
  workAuthExpiringSoon: z.boolean(),      // < 90 days
});
```

**Writing a candidate** (07 Q41–Q43, Q48–Q49). `CreateCandidateSchema` is what the new-candidate flow sends;
`ReassignCandidateSchema` moves a candidate; `ResumeDraftSchema` is the parser's answer after the DTO mapper (it fills
the form and is never saved).

```ts
export const CreateCandidateSchema = CandidateSchema.pick({
  phone: true, linkedinUrl: true, city: true, state: true, yearsExperience: true,
  workAuth: true, workAuthExpiry: true, needsSponsorship: true, needsTransfer: true,
  employmentTypes: true, rateTarget: true, rateMin: true, availableFrom: true, noticePeriodDays: true,
  targetRoles: true, willingToRelocate: true, workSettings: true, preferredLocations: true, contactNotes: true,
}).extend({
  fullName: z.string().trim().min(1),
  primaryRole: z.string().trim().min(1),            // "Marketed as"
  email: z.string().trim().email(),                 // required in the flow (Q48)
  summary: z.string().trim().nullable(),
  skills: z.array(z.object({ name: z.string().trim().min(1), family: z.string().nullable() })),
  preferredIndustries: z.array(z.string()),
  dealBreakers: z.array(z.string()),
  resumeParseId: z.string().nullable(),             // the parse to keep; null = no résumé
  managerId: z.string().min(1),
  bdeId: z.string().nullable(),
  handoffNote: z.string().trim().max(1000).nullable(),
  // targetRoles: exactly one; and a place: city + state together, or a preferred location (2026-11-14, below)
}).refine((body) => hasCityAndState(body) || hasPreferredLocation(body), { path: ["preferredLocations"] });

export const ReassignCandidateSchema = z.object({
  managerId: z.string().min(1),
  bdeId: z.string().nullable(),
  note: z.string().trim().max(1000).nullable(),
});

// src/lib/schemas/resume-draft.ts — every field null when the résumé didn't have it
export const ResumeDraftSchema = z.object({
  parseId: z.string(), fileName: z.string(),
  fullName: z.string().nullable(), primaryRole: z.string().nullable(), email: z.string().nullable(),
  phone: z.string().nullable(), linkedinUrl: z.string().nullable(), city: z.string().nullable(),
  state: z.string().nullable(), yearsExperience: z.number().nullable(),
  workAuth: WorkAuth.nullable(), workAuthText: z.string().nullable(),
  summary: z.string().nullable(),
  skills: z.array(z.object({ name: z.string(), family: z.string().nullable() })),
});
```

**Candidates final schema — 2026-11-04 (Zuhair; Abdul reviews with the PR), migration 0015.** `persona` is removed
from the candidate: `preferredIndustries` and `dealBreakers` are flat lists, `will_relocate` and `notice_period_days`
inside it were stale copies of `willingToRelocate` and `noticePeriodDays`, `toneNotes` was never filled, and the summary
is the active base résumé's (`resumes.summary`). `candidates.skills` and `summary_state` are removed too (the skills are the
active base résumé's). **BenchQ has no claim states (2026-11-05):** the `claims` and `evidence` tables are dropped in the
same migration, and the frontend's claim, evidence and export-gate types went in PR 7. `needsSponsorship` and
`needsTransfer` are required booleans: the new-candidate flow works them out from `workAuth` (H-1B, H4 EAD, OPT, CPT,
TN need sponsorship; H-1B needs a transfer; GC, GC EAD and US citizen send `false`; there is no `OTHER`, so both are
always known) and sends them; the backend
works nothing out and only checks that they were sent (a missing one is a 422 naming the field). An edit that changes
`workAuth` must carry both. Required on create, in the form and in the backend alike: `fullName`, `primaryRole`, `email`,
`phone`, `yearsExperience`, `country` (any country; the flow's Country box starts empty, takes the parsed résumé's
country, else the person types one, so a TN candidate from Canada or Mexico is saved as such), `workAuth`, `needsSponsorship`, `needsTransfer`,
`employmentTypes` (at least one), `targetRoles` (at least one), `managerId`; a MANAGER also names the BDE. `resumeParseId` is required: no candidate without their résumé (07 Q58), whose file becomes their first base.

**One target role and a place — 2026-11-14 (Zuhair; Abdul reviews with the PR, Q1, Q3, Q10, Q14).** The job search looks
for the target role in a place the BDE picks, so the create takes **exactly one** `targetRoles` entry (two is a 422
naming the field) and needs **a place**: `city` and `state` together, or at least one non-blank `preferredLocations`
entry (a city alone is ambiguous). Without one, the create is refused (400, "…the job search needs a place.") and the
flow's step 4 doesn't continue. `targetRoles` stays a list: a candidate created before this keeps every role, and the
search uses the first.

**No default country — 2026-11-07 (Zuhair; raised by Abdul in the PR 7 review, #5, and approved in his re-review).**
BenchQ never invents a country. `Candidate.country` is the active base résumé's (07 Q57) and is `null` when that résumé
names none; the API sends `null`, never `"US"`. On create the country is required: the form starts empty, takes the
parsed résumé's country, else the person types it ("USA", "United States" and the like are sent as `US`). The Job
schema's own `country` default (§6) is a separate contract and is unchanged.

`ResumeDraftSchema` gains `country` with the new parser (§8.1). The skills a new candidate is created with go into
the first base résumé's version 1 (`resumes.skills`); they carry no source or state.

---

## 5. The Record

```ts
// src/lib/schemas/record.ts

export const RecordBulletSchema = z.object({
  id: z.string(),
  text: z.string(),
});

export const RecordExperienceSchema = z.object({
  id: z.string(),
  company: z.string(),
  title: z.string(),
  location: z.string().nullable(),
  startDate: z.string().datetime(),
  endDate: z.string().datetime().nullable(),
  isCurrent: z.boolean(),
  bullets: z.array(RecordBulletSchema),
  technologies: z.array(z.string()),
  sortOrder: z.number().int(),
});

export const RecordSkillSchema = z.object({
  id: z.string(),
  name: z.string(),                        // as stated
  canonicalName: z.string(),               // after taxonomy collapse
  family: z.string().nullable(),
  yearsUsed: z.number().nullable(),
  lastUsedYear: z.number().int().nullable(),
  proficiency: z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'EXPERT']).nullable(),
});

export const RecordEducationSchema = z.object({
  id: z.string(),
  institution: z.string(),
  degree: z.string().nullable(),
  field: z.string().nullable(),
  startDate: z.string().datetime().nullable(),
  endDate: z.string().datetime().nullable(),
});

export const RecordCertificateSchema = z.object({
  id: z.string(),
  name: z.string(),
  issuer: z.string().nullable(),
  issueDate: z.string().datetime().nullable(),
  expiryDate: z.string().datetime().nullable(),
  credentialId: z.string().nullable(),
  credentialUrl: z.string().url().nullable(),
});

export const RecordSchema = z.object({
  id: z.string(),
  candidateId: z.string(),
  headline: z.string().nullable(),
  summary: z.string().nullable(),
  experiences: z.array(RecordExperienceSchema),
  educations: z.array(RecordEducationSchema),
  skills: z.array(RecordSkillSchema),
  certificates: z.array(RecordCertificateSchema),
});

/** DERIVED — computed, never stored. */
export const RecordCompletenessSchema = z.object({
  percent: z.number().int().min(0).max(100),
  missing: z.array(z.object({
    field: z.string(),
    label: z.string(),                     // "no end date on Infosys"
    severity: z.enum(['BLOCKER', 'IMPORTANT', 'MINOR']),
  })),
});
```

---

## 6. Company & Job

```ts
// src/lib/schemas/company.ts

/** JobNavigator-aligned: LCA / H-1B sponsorship data. Central to bench sales. */
export const H1bDataSchema = z.object({
  sponsorsH1b: z.boolean().nullable(),
  lcaCount: z.number().int().nullable(),
  lcaYear: z.number().int().nullable(),
  medianLcaWage: z.number().nullable(),
  topLcaTitles: z.array(z.string()),
  dataSource: z.string().nullable(),       // e.g. 'MyVisaJobs'
  lastCheckedAt: z.string().datetime().nullable(),
});

export const VerificationRuleSchema = z.object({
  rule: z.string(),                        // 'WEBSITE_LIVE'
  label: z.string(),                       // 'Website responds'
  passed: z.boolean(),
  observed: z.string().nullable(),         // '200 OK'
});

export const CompanyVerificationSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  verdict: VerificationVerdict,
  rules: z.array(VerificationRuleSchema),
  firedRule: z.string().nullable(),        // the rule that produced a non-VERIFIED verdict
  isManual: z.boolean(),
  overrideReason: z.string().nullable(),
  checkedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});

export const CompanySchema = z.object({
  id: z.string(),
  name: z.string(),
  normalisedName: z.string(),
  domain: z.string().nullable(),
  websiteUrl: z.string().url().nullable(),
  linkedinUrl: z.string().url().nullable(),
  employeeBand: z.enum(['1-10','11-50','51-200','201-500','501-1000','1000+']).nullable(),
  hasUsPresence: z.boolean().nullable(),
  clientType: ClientType,
  atsProvider: z.string().nullable(),
  h1b: H1bDataSchema.nullable(),
  verification: CompanyVerificationSchema.nullable(),
});
```

```ts
// src/lib/schemas/job.ts

/** JobNavigator-aligned: dual-hash dedup, tracking params stripped before hashing. */
export const JobDedupeSchema = z.object({
  urlHash: z.string(),
  contentHash: z.string(),
  canonicalUrl: z.string().url().nullable(),   // after param stripping
  duplicateOfJobId: z.string().nullable(),
});

export const JobProvenanceSchema = z.object({
  sourceType: JobSourceType,
  sourceId: z.string(),                    // 'greenhouse' | 'jsearch' | 'extension' | 'manual'
  sourceUrl: z.string().url().nullable(),
  legalBasis: LegalBasis,
  capturedByUserId: z.string().nullable(),
  ingestedAt: z.string().datetime(),
});

export const JobRequirementSchema = z.object({
  id: z.string(),
  kind: RequirementKind,
  category: z.enum(['SKILL','CERTIFICATION','EXPERIENCE_YEARS','EDUCATION','CLEARANCE']),
  value: z.string(),
  canonicalValue: z.string().nullable(),
  isBlocker: z.boolean(),
});

export const JobSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  company: CompanySchema,                  // denormalised for the feed

  title: z.string(),
  normalisedTitle: z.string(),
  description: z.string(),

  city: z.string().nullable(),
  state: z.string().nullable(),
  country: z.string().default('US'),
  remoteMode: RemoteMode,

  employmentType: EmploymentType.nullable(),
  rateMin: z.number().nullable(),
  rateMax: z.number().nullable(),
  salaryMin: z.number().nullable(),
  salaryMax: z.number().nullable(),

  allowedWorkAuth: z.array(WorkAuth),
  excludesC2C: z.boolean(),

  postedAt: z.string().datetime().nullable(),
  applicantCount: z.number().int().nullable(),
  applyUrl: z.string().url().nullable(),

  requirements: z.array(JobRequirementSchema),
  dedupe: JobDedupeSchema,
  provenance: JobProvenanceSchema,

  isActive: z.boolean(),
  // The candidates this job was found or captured for, only the ones the viewer may see (job search PR 3, §6.z).
  candidateIds: z.array(z.string()),
});
```

---

### 6.x JobMark — a person's saved and hidden jobs (approved 2026-10-20, Phase B fix PR 2)

> **Approved 2026-10-20** by the product owner ("per person"). The job explorer's Save and Hide, and Save on
> the job page, used to live in component state and vanish on reload (audit W3).

```ts
// src/lib/schemas/job.ts
export const JobMarkKind = z.enum(['SAVED', 'HIDDEN']);

export const JobMarkSchema = z.object({
  id: z.string(),
  firmId: z.string(),                      // firm-scoped like every firm record
  userId: z.string(),                      // → User.id: marks are personal
  jobId: z.string(),                       // → Job.id, a job of the same firm
  kind: JobMarkKind,
  createdAt: z.string().datetime(),
});
```

- **Personal.** Each user sees and changes only their own marks; a BDE's hides never hide a job from anyone
  else. One mark per `(userId, jobId, kind)`; a job may be both saved and hidden.
- **Who:** the acting roles, by the existing `job.apply` action (OWNER, MANAGER, BDE). A VIEWER and a support
  view see no Save / Hide and the backend refuses the writes (403). A support view reads no marks (they belong
  to people, not to the firm's work).
- **Not in the ledger:** personal triage, like reading an email.
- Separate from `Match.isShortlisted` / `isDismissed` (§7), which are about one candidate and job.
- Endpoints: `GET /api/job-marks` (the signed-in user's), `PUT /api/job-marks/:jobId/:kind`,
  `DELETE /api/job-marks/:jobId/:kind`.

### 6.y `job_postings` — the job-search module's own jobs table (decided 2026-11-09; migrations 0020, 0022, 0023; on the screens: §6.z)

> Zuhair's track. Deliberately **not** `jobs`: this is a separate, candidate+batch-scoped table
> (`backend/models/job_search.py`), not the existing shared-pool `jobs` table above (`backend/models/db.py`) or its
> `JobSchema`/`JobMarkSchema` frontend contracts. One row per job a search found for one candidate — `(candidate_id,
> job_id)` is unique, so the same posting content found again for the same candidate updates the existing row
> (`batch_id`, `last_seen_at`) instead of inserting a duplicate. So `batch_id` is **the last batch that found the
> job**, not its batch history; "which jobs did batch X find" leaves out jobs a later batch found again. A
> membership table is the answer if a screen ever needs that history.

- **Columns (revised 2026-11-10, from Abdul's review):** `id`, `firm_id`, `candidate_id`, `batch_id`, `source`,
  `first_source` (0023: how the job was first saved, never changed), `job_id`, `content`, `discovered_at`,
  `last_seen_at`, `created_at`, `updated_at`.
  - **No `status` column.** Whether a job was saved or applied to lives in `applications` (its `saved` status, and
    an application row), so a copy here can't drift from it. Hiding a job (dismissed) isn't built.
  - **Tenancy:** `(firm_id, candidate_id)` references `candidates (firm_id, id)` (on `scrape_jobs` too), so a row
    can't carry a firm other than its candidate's; `candidates` gets `UNIQUE (firm_id, id)` for it.
  - **`(firm_id, candidate_id, batch_id)` references the same three on `scrape_jobs`** (unique together there), so
    a posting can only name a batch run for its own candidate in its own firm, never another candidate's or another
    firm's (Abdul's review, 2026-11-10). On a successful batch the ingestion code writes the `scrape_jobs` row and
    the postings in one transaction, the batch row first, so a crash leaves neither.
  - **`job_id` is checked:** `CHECK (job_id ~ '^[0-9a-f]{64}$')`, lower-case SHA256 hex, so a raw board id or a
    truncated or upper-case hash is refused instead of silently breaking dedup.
  - **Indexes:** the unique `(candidate_id, job_id)` (dedup, and lookups by candidate) and
    `(firm_id, candidate_id, batch_id)` (one candidate's list in a firm, a firm's list, and the batch key, by its
    leading columns). Nothing looks up by the hash alone. On `scrape_jobs`, the unique `(firm_id, candidate_id,
    batch_id)` serves a candidate's batches the same way.
- **Identity (revised 2026-11-09):** `job_id` (SHA256 of normalized company + title + full job description; a
  content hash, not an id from the job board, and not the row's primary key `id`)
  is the only identity key. A content change is treated as a new posting by design, so the board's own job id adds
  nothing to dedup and isn't stored (`source_id` was dropped before anything shipped). `source` records which
  provider the row came from.
- **Content (revised 2026-11-09): one `content` JSONB column, not separate typed columns.** Everything about the
  job — title, description, location, salary, seniority, skills, apply link, whatever a source sends — lives
  inside it. The original design (migration 0020, first cut) had a normalized core of typed columns plus a `raw`
  fallback, modeled on JSearch's `job-details` response; that's been replaced before anything shipped, because the
  set of sources isn't fixed to JSearch/freehire.me, and typed columns built around one source's fields would need
  a migration every time another aggregator is added or a source changes its response shape. `content`'s internal
  shape is the provider's, not this table's — so filtering/ranking on its fields (location, salary, seniority,
  skills) is a JSON-path query, not a plain `WHERE` on a column, and no CHECK constraint can cover anything inside it.
  **Revised 2026-11-10 (job search PR 1): `content` is the provider's own job object, as it arrived** (control
  characters stripped). Each provider's `read(content)` (`backend/job_search/providers/`) gives the common fields
  (title, company, plain-text description, http(s) apply link, location, countries, posted date, employment type,
  skills, closed), picked by `source`; nothing else looks inside `content`, and the API never returns it.
- **Repointed (migration 0023, job search PR 2, decided 2026-11-10):** `resumes (firm_id, candidate_id, job_id)` →
  `job_postings (firm_id, candidate_id, id)` ON DELETE CASCADE (a tailored résumé names its own candidate's job, and
  goes with it); `cover_letters.job_id`, `job_runs.target_job_id`, `llm_call_log.job_id` → `job_postings.id` ON
  DELETE SET NULL. `job_postings` has `UNIQUE (firm_id, candidate_id, id)` as the target. Nothing was copied (no real
  firm yet): the upgrade stops while a tailored résumé or a cover letter names an old job; the two logs are only
  unlinked. **The column names are kept, so `resumes.job_id` is a posting's `id`, while `job_postings.job_id` is
  the content hash.** `applications.job_id` moves in Arbaz's own PR (docs/team/arbaz.md, "Repoint `applications.job_id`"); until then an
  application's job and its tailored résumé's job are in different tables, so the prep page and the tracker can't
  pair them (nothing creates a tailored résumé today; those tests are strict xfails).
- **Not yet built:** repointing `applications.job_id` off the old `jobs` table onto this one (Arbaz's PR,
  docs/team/arbaz.md); `job_runs.target_job_id` already points here (0023). The old `jobs` table and what still points
  at it (`candidate_jobs`, `favorite_jobs`, `firm_jobs`, `applications`) stay until the clean-up PR retires it and
  reclaims the `jobs` name.
- **Frontend contract:** §6.z (job search PR 3): the job screens read `job_postings` through `src/lib/api/jobs.ts` and
  the mapper `src/lib/api/dto/jobs.ts`, which turns a posting into the existing `JobSchema`; there is no jobs mock.
- **Second source, freehire.me (decided 2026-11-09, still applies under the `content` design):** target markets
  are US, Canada and India, so a posting can legitimately list more than one country/city (e.g. a remote NA role
  open to `["us", "ca"]`). Rather than a multi-location child table (the old `job_locations` pattern, dropped),
  `content` keeps the provider's full array and the country the search targeted is the batch's
  (`scrape_jobs.metadata.request.country`; revised 2026-11-10, since `content` is now the provider's object as sent). Cross-market queries ("all jobs open to India OR Canada at once") are out of scope; a candidate's
  search is always scoped to one target market. freehire.me's own `source` response field names the underlying ATS
  (e.g. `"successfactors"`) and maps to a publisher field inside `content`, the same role JSearch's `job_publisher`
  plays — not to this table's own `source` column, which holds the literal provider name (`"freehire"`). A closed
  posting is filtered out before it reaches this table; a posting that closes *after* being stored has no
  automatic signal and stays visible until something else catches it — accepted for now, revisit with a staleness
  rule if it becomes a real problem.
- **`scrape_jobs` (migration 0020, with `job_postings`):** one row per batch — `firm_id`, `candidate_id`,
  `user_id` (migration 0022: who ran it, the candidate's BDE; FK `users.id`, NOT NULL), `kind` (migration 0023:
  `search` | `capture`), `batch_id` (unique),
  `state` (revised 2026-11-10: `success`, the source answered with at least one job | `empty`, it answered with
  none | `error`, it failed), `error` (text, the failure detail, set exactly when `state = 'error'`: a real failure
  and an empty result never look the same), `metadata` (JSONB, `{}` by
  default: everything in the source's response except the jobs themselves, such as request id, parameters and
  totals, stored once per batch rather than on every job row), `created_at` (when it started), `finished_at`
  (migration 0022). **Revised 2026-11-10 (Q18): the search runs in the background, so its row is written `running`
  when the BDE starts it** and finished in place (`success` / `empty` / `error`); `finished_at` is set exactly when
  it isn't running (`ck_scrape_jobs_finished_iff_done`). "Is a search running", the attempt count and the history
  read this table, not `job_runs`. A row still `running` after 15 minutes was lost (a restart): the BDE's next search
  marks it `error` (`internal`), and reads show it as that error without writing. The batch carries its `run_id`
  (written after the launch with the row locked, so a search saving at that moment keeps its cursor and counts);
  the search's `job_runs` row (the background launcher's own record) names nothing of the firm's, no `meta` and the
  opaque `batch_id` as its scope, because Super Admin's monitor lists runs across firms without a support view
  (Abdul's review, P1). `metadata` also carries
  `request` (`query`, `country`, `provider`, `limit`), `counts` (`found`, `saved`, `refreshed`, `skipped_closed`,
  `skipped_unreadable`, `skipped_duplicate`, `skipped_over_cap`) and, on an error, `error_code`; `error` is
  `"<code>: <safe message>"`, never the source's body or URL. One row per batch, not per source: freehire.me is the
  only live source, so there's nothing to break down yet; a per-source breakdown becomes a real question again
  once a second source goes live alongside it.

- **The search pipeline (job search PR 1, decided 2026-11-10):**
  - **Who:** only the candidate's assigned BDE (`job.search`, BDE role, plus `bde_id` = the user: `can_search_jobs`);
    nobody while the candidate has no BDE. Reads: anyone who can see the candidate.
  - **Input** (**superseded 2026-11-14 by §6.w**: the role and the place are the candidate's, the body only picks the
    place): `query` (1–100 characters, one role per search, no control characters: NUL, tab or a line break
    inside it is 422 with nothing written; Abdul's second review, P2). The country is the candidate's résumé country
    (`Candidate.country`: the active base, newest version) mapped to `us` / `ca` / `in`; empty or anything else is
    422, never a default.
  - **Provider:** a registry by name; the active one is the global setting `job_search_provider` (default
    `freehire`; **`indeed` since 2026-11-14, §6.w**), a PLATFORM setting (`settings_scope.py`) that `PATCH /api/settings` takes only as a registered
    provider. Every search asks for 100 jobs. One call: 20 s limit, one retry after 2 s on a timeout, a dropped
    connection, 5xx or 429; 5 MB cap; no redirects. Error codes: `timeout`, `provider_unavailable`,
    `provider_rejected`, `bad_response`, `too_large`, `internal`.
  - **Background:** `POST` commits the batch `running`, then launches the search through
    `job_monitor.launch_background` (four at once per worker) and returns 202 `{batch_id, run_id}`; a launch that
    fails deletes the batch (503, not an attempt). The task asks the source only while its batch exists and is
    `running` (Abdul's second review, P2), and finishes it. The admission (its locks and checks) runs in a worker thread,
    never on the event loop, so waiting for a lock can't stall other requests (Abdul's comment on PR 2). One search per candidate at a
    time (409), checked from the `running` row with the candidate row locked, so it holds across workers. The BDE
    is locked too (a Postgres advisory lock on their id, after the candidate), so two of their searches for
    different candidates count the 20 attempts in turn (Abdul's review, P2).
  - **Caps (per firm work day):** **50 new** jobs per candidate since 2026-11-21 (07 Q71; 100 when built; a job seen again only refreshes its row);
    20 attempts per BDE, any outcome. Over either is 429 up front, nothing written. A search that reaches the
    candidate's daily limit keeps the provider's order and drops the rest (`skipped_over_cap`).
  - **Saving:** closed and unreadable jobs (no title, company or description) and repeats within the reply are
    dropped. One transaction with the candidate row locked: the `scrape_jobs` row, then each job — one the candidate
    has gets `batch_id`, `last_seen_at`, `content` and `source` replaced (`discovered_at` kept); a new one is inserted
    while there is room — then one ledger entry (`CREATE`, entity `job_search`, every outcome: success, empty,
    error, and a lost search when it is written as `internal`, with its `error_code`, credited to the BDE who started
    it). The firm's ledger shows the role and country; a platform admin's (the audit, a support view) shows
    "Searched jobs (content restricted)." (`ledger_entry_json`, Abdul's second review, P2).
  - **Routes** (`backend/api/routes_job_search.py`, under `/api/firms/{firm_id}/candidates/{candidate_id}`):
    `POST /job-searches`, `GET /job-searches` (`running`, `searches` newest first, `usage`: `jobs_saved_today`,
    `jobs_cap`, `attempts_today`, `attempts_cap`, `resets_at`), `GET /job-postings?page=&size=` (newest first,
    common fields, no description), `GET /job-postings/{posting_id}` (with the description).
  - **Captures (job search PR 2):** `POST /job-postings` `{source: manual | extension, title, company,
    description, url, location?}` (title and company 1–300 characters, description 1–100,000, an http(s) link; no
    control characters, the description keeping its tabs and line breaks): the candidate's BDE only, 20 per BDE per
    day. A capture is its own batch (`scrape_jobs.kind = 'capture'`, finished at once) with one posting and a ledger
    entry (entity `job_posting`, restricted for a platform admin like a search's); the same job again (same hash) returns the posting the candidate has
    (200; the body's `created` is false, true on a 201, PR 3), even at the cap: only a capture that would create a posting counts against the 20 (Abdul's comment on PR
    2). An `extension` description is read as HTML. A job the extension adds may also carry what its page states, each
    only when stated and validated (decided 2026-11-12), flat in `content`: `work_mode` (`remote` | `hybrid` |
    `onsite`), `employment_type` ("Full-time", "Part-time", "Contract", "Contract-to-hire", "Temporary", "Internship",
    "Per diem", "Volunteer", "Seasonal"; several joined with ", "), `salary_min`, `salary_max` (numbers),
    `salary_currency` (ISO 4217, only when named), `salary_period` (`hour` | `day` | `week` | `month` | `year`, only
    when said), `posted_at` (YYYY-MM-DD) and `requisition_id`; and `logo_url`, the employer's logo its page shows (an
    http(s) link, 2026-11-28), which the application's JSON gives back with the posting's `salary_currency`, `salary_period`, `employment_type`, `work_mode`
    (`remote` | `hybrid` | `onsite`, as the source states it: a job search source's own word, else its remote mark) and
    `posted_at` (2026-11-29), each null when the source doesn't say. And `company_profile` (2026-12-10, the user's
    "store there"): what the employer's page states about it, `{website?, about?, industry?, size?, headquarters?}`,
    each only when the page's structured data says so (`website` an http(s) link; `about` up to 2,000 characters,
    `industry` 120, `size` 60 in the page's words, `headquarters` 200), stored cleaned and only when something is left.
    It is a copy per posting, not the shared `companies` row: one firm's page reading never changes what other firms
    see. The description's own "About us" is never copied into it; the screens split it out of the description to
    show it once. Older rows without them read as before. Captures aren't search attempts and don't use the 100-new cap.
    A search that finds a captured job merges into that row (`source` and `content` become the provider's), and it
    still stays out of the 100: the cap counts `first_source`, which never changes (Abdul's comment on PR 2).
  - **A repeated search continues (job search PR 2):** a provider returns `next_cursor`; the same role (case and
    spacing ignored), country and provider searched again since 6:30 PM IST asks from there (freehire.me: `offset`).
    A failed search doesn't move it. When the source has no more, the next search of that role ends `empty` without
    asking (`metadata.request.exhausted`). The next day starts from the top.
  - **The old pool (job search PR 2):** its scheduled scrape is no longer scheduled, and its write routes answer 410
    (`backend/job_search/retired.py`): manual / extension / LinkedIn job saves, PATCH a job, analyze, the scrape and
    backfill triggers, a search's run and test, a company's test scrape, cover letter create and generate. Its read
    routes still answer. The clean-up PR deletes it.
  - **Known limit:** the search runs in the API process. A restart loses a search in flight (its batch shows as an
    `internal` error after 15 minutes and the BDE searches again); a real job queue is the deployment work's.

### 6.z Job search on the screens (job search PR 3; approved by Zuhair as product 2026-11-11)

> The existing job screens read `job_postings` through `src/lib/api/jobs.ts` and a DTO mapper
> (`src/lib/api/dto/jobs.ts`); no screen is redesigned. Jobs come only from the backend: the jobs mock and its
> `jobs` switch are gone (decided 2026-11-11). A job's source shows as the backend says it (freehire.me, added by
> hand, from the extension), never a guessed job board.

**Reads (firm level, PR 3):** `GET /api/firms/{firm}/job-postings?candidate_id=&limit=` (limit 1–400, default 400;
**since 2026-11-14 default 100, sorted, filtered and paged by the backend: §6.w**)
and `GET /api/firms/{firm}/job-postings/{id}`. Both read only the candidates the signed-in person may see (the owner
and a viewer: the whole firm; a manager: their BDEs' candidates; a BDE: their own; a support view: read-only, like
the firm's owner). The list has **one item per job** (`job_postings.job_id`, the content hash), newest first, with
`candidate_ids`: the visible candidates it was found or captured for. Its fields are the newest of those rows. One
job's read is the same plus `description`; a posting outside the person's scope is 404.
A searched job's description is the start of the posting only (freehire.me's search cuts it at about 1,000
characters): its first open asks the provider's single-job read (`GET /api/v1/jobs/{public_slug}`, 5 s, one attempt)
for the whole posting and keeps it in `content` (`_full_posting: true`), so it is asked once; a failed call leaves the
search's text and is tried on the next open; a support view's read shows it but never writes it (decided 2026-11-11).
The list never carries descriptions: the preview reads the selected job. Both lay the text out from the structure it
has (`src/lib/format/job-description.ts`): facts, headings, bullets, paragraphs.

**`Job` from a posting (the mapper; nothing invented):**

| `Job` | From the posting |
|---|---|
| `id`, `title`, `description`, `applyUrl`, `postedAt` | as sent (`postedAt` only when it is a date-time) |
| `company` | built from the name alone: everything else unknown (`null`), `clientType: 'UNKNOWN'`; `h1b` is `{sponsorsH1b: true, dataSource: 'freehire.me'}` only when the posting's `h1b_sponsor` is true (freehire.me's `us-h1b-sponsor`), else `null` (not known, never "doesn't sponsor"); no `verification`, so no badge shows |
| `city` / `state` | the location text / `null` (the screens print the text alone) |
| `remoteMode` | `REMOTE` when the location says remote, `HYBRID` when it says hybrid, else `ONSITE` |
| `employmentType` | a known value, else `null` |
| `allowedWorkAuth` | `[]`: **unknown**, and the screens show a job with unknown work authorization |
| pay, `applicantCount`, `excludesC2C` | `null` / `null` / `false` |
| `requirements` | the skills, as `PREFERRED` `SKILL`s, none a blocker |
| `provenance.sourceType` | a provider: `AGGREGATOR`; `manual`: `MANUAL`; `extension`: `USER_SUBMITTED` |
| `isActive` | not `is_closed` |
| `candidateIds` | `candidate_ids` |

**"Find jobs" (a candidate's search, from `GET` / `POST …/candidates/{id}/job-searches`, §6.y):**

```ts
// src/lib/schemas/job-search.ts
export const JobSearchSchema = z.object({
  id: z.string(),                                   // the batch
  kind: z.enum(['SEARCH', 'CAPTURE']),
  state: z.enum(['RUNNING', 'SUCCESS', 'EMPTY', 'ERROR']),
  query: z.string().nullable(),                     // the role searched; null for a capture
  newCount: z.number().int(),                       // jobs saved
  seenAgainCount: z.number().int(),                 // jobs the candidate already had, refreshed
  overLimitCount: z.number().int(),                 // jobs left out by today's 100
  errorCode: z.enum(['timeout', 'provider_unavailable', 'provider_rejected', 'bad_response', 'too_large',
                     'internal']).nullable(),       // set when state is ERROR; the screen words it
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime().nullable(),
});

export const JobSearchUsageSchema = z.object({     // today, since 6:30 PM IST; every number counted by the backend
  jobsToday: z.number().int(), jobsCap: z.number().int(),                  // new jobs for this candidate / 100
  searchesToday: z.number().int().nullable(), searchesCap: z.number().int(), // the candidate's BDE's / 20 (null: no BDE)
  capturesToday: z.number().int().nullable(), capturesCap: z.number().int(), // the candidate's BDE's / 20
  resetsAt: z.string().datetime(),
});

export const JobSearchesSchema = z.object({
  running: JobSearchSchema.nullable(),
  searches: z.array(JobSearchSchema),               // newest first, searches and captures
  usage: JobSearchUsageSchema,
  role: z.string().nullable(),                      // the target role a search asks for (§6.w)
  places: z.array(JobSearchPlaceSchema),            // {value, label, kind}: where a search can look (§6.w)
  sources: z.array(JobSearchSourceSchema),          // {value, label}: Indeed, freehire.me; the first is the default (§6.w, 2026-11-16)
});
```

Only the candidate's BDE starts one (`canSearchJobs`), for the candidate's target role in one of their places (§6.w;
before 2026-11-14: the main role, else the first target role).
The screen polls the searches every 3 s while one runs. A capture names its candidate (`CaptureJob.candidateId`) and
sends only the link, title, company, location and description; the same job again is the job the candidate already
has.

### 6.w Job search on Indeed, the candidate's places, and the Match (decided 2026-11-14, Zuhair)

**The source.** Indeed, through a small subclass of python-jobspy's Indeed scraper
(`backend/job_search/providers/indeed.py`): at most 3 requests a search, Indeed's own next-page cursor, every failed
reply a failed search, TLS checked, 60 s for the whole search, no retry. `job_search_provider` defaults to `indeed`,
and a stored value that names a provider no longer registered is set to the default when settings are seeded.

**freehire.me, the second source (decided 2026-11-16, Q53–Q56).** The BDE picks Indeed or freehire.me for each search,
beside the place picker (Indeed first). `POST …/job-searches {place?, source?}`: `source` is `indeed` or `freehire`
(none: `job_search_provider`); `GET …/job-searches` adds `sources` (`{value, label}`, Indeed first). freehire.me's
agent search (`backend/job_search/providers/freehire.py`) gets the same inputs as Indeed: the role on job titles, the
city's metro area (freehire.me's own list; alone, since its geography widens) or the country when it has none or the
place is Remote (`work_mode=remote`), 14 days, 100 from the last offset, the whole posting as plain text (stored with
`_description_format: "text"`), and `source_exclude=adzuna` (Q64: freehire.me passes Adzuna's listings on as a
preview, often 500 characters; one that comes back anyway is dropped and counted, `skipped_adzuna`).

**LinkedIn, the third source (decided 2026-11-16, Q75–Q86).** `source: "linkedin"`: LinkedIn's public job search
through python-jobspy (`backend/job_search/providers/linkedin.py`), the same inputs as Indeed (the titles, the place
and 50 miles or remote anywhere in the country, 14 days, 100 jobs). LinkedIn answers 10 jobs a request and sends no
description. Every LinkedIn request, from every firm, takes one of 4 slots kept in Postgres (migration 0029,
`backend/job_search/linkedin_queue.py`): 4 at a time, a slot busy 5 s after it is given back, a refusal (429) sent
again after 7 s (3 tries), opens before searches, firms in turn. A search stops at 4 minutes and the next continues
from there. A LinkedIn job is identified by its own id (`JobFields.source_id`), saved without a Match and without the
work-authorization and level filters (Q80), and its posting is fetched once per firm on its first open (Q83, Q85),
put on every copy of the job in the firm, and then scored; "Open on LinkedIn" shows at once (Q86). Measured live: about
16 requests in 25 s before refusals, which clear within 7 s. LinkedIn's terms forbid scraping: settled before
production.

**The role's titles (Q69).** A search asks for every title of the target role, split the way Match reads a title
(`places.search_titles`: "A | B" is two, "GenAI / LLM Engineer" is "GenAI Engineer" and "LLM Engineer", at most 4).
Indeed and LinkedIn get them in quotes joined by OR (live: 15 of 20 jobs with a wanted title, against 7 unquoted);
freehire.me as title alternatives. The batch's `request` keeps `titles`.

**The candidate's level (Q70, Q74).** A search leaves out a job Match holds at 40 for the candidate's level (far more
years asked, or two rungs away), counted as `skipped_level`. freehire.me also asks only for jobs within the
candidate's years (`experience_years_max`, the most Match accepts: their years + max(2, 40%)) and those that state
none. Since 2026-11-17 (Q96–Q99) the search also gets the candidate's level (`score.level_of`: entry, mid or senior):
LinkedIn leaves the other levels out with NOT words (its own level filter is ignored by its public search),
Indeed takes nothing more (one filter type per search; excluded words apply to the whole posting); a job without its
text gets the level check from its title alone. LinkedIn's newest jobs' date (`listdate--new`) is read too.

**freehire.me's titles and level (decided by Zuhair 2026-11-21, `job_search/freehire_titles.py`).** freehire.me has no
synonyms, so "Sr" never found "Senior". Senior, Sr, Snr, Mid-Level, Middle, Intermediate, Junior, Jr, Intern and
Internship leave the title for its `seniority` filter. A title with Lead, Staff or Principal stays as typed. A
Developer title also searches Engineer, never the reverse. With no level word, the level is the first that says:
target role, "Marketed as", `years_experience`, latest résumé role, the résumé's years (`score.search_level_of`; under
2 entry, under 5 mid, under 10 senior, then lead). Match keeps its own order. Jobs tagged with the level come first;
jobs stating none are added only when those run out. freehire.me drops symbols, so for C#, C++, C, F#, R and Go a job
is kept only if its own title names the technology.

**LinkedIn postings (2026-11-17, Q106–Q115; replaces the first-open fetch of Q83–Q86).** BenchQ never fetches a
LinkedIn posting and never scores a LinkedIn job (`match.store.UNSCORED_SOURCES`). The job pane shows LinkedIn's own
page in a frame (`source-preview.tsx` `LinkedInFrame`); LinkedIn refuses framing, and the BenchQ Apply extension lifts
that for frames BenchQ opens, with JobNavigator's two session rules (`extension/src/frame-rules.ts`: sub_frame,
initiator BenchQ's host, BenchQ's own responses excluded, x-frame-options and CSP removed, sec-fetch-dest/site set; the
panel's "Posting preview" switch, on by default). "Open on LinkedIn" stays beside it. To tailor a LinkedIn job, the
tailor's 422 opens a paste pop-up: `PUT …/candidates/{id}/job-postings/{posting_id}/posting {text}` (the candidate's
BDE, `can_manage_resume`; 50–100,000 characters; 409 when the job already has its text; 422 when the text names
neither the job's title nor its company) puts the text on every copy of the job in the firm, with `_pasted`, and a
ledger entry.

The posting GET, list and successful PUT response expose `has_job_description`, true for saved non-blank text.
When the LinkedIn iframe in BenchQ's source preview loads, the extension reads the firm posting. Its detail response
includes `posting_candidate_id` for a missing LinkedIn description only when the signed-in BDE may save it.
The extension reads that verified preview frame only when `has_job_description` is explicitly false. The PUT rechecks
the description under the firm/job lock before saving, including when another client saved a different candidate's copy.

**One click, several sources (2026-11-17, Q90–Q93, Q109, Q113, Q121–Q124, Q145–Q146; replaces the source picker of
Q53).** `POST …/job-searches {place?}` asks every source the place's mode names (`job_search/fanout.py`); the batch's
`request.provider` is `"all"`. `GET …/job-searches` `places` lists places only (`kind` home, preferred or remote; the
label is the place, no mode). The stored place says the mode, the city's taken from the candidate's work settings
(`places.searched_place`), each source asked for some jobs and keeping some (**since 2026-11-18, 07 Q71**): "City, ST" =
on-site (LinkedIn asked 25, keeps 20; Indeed asked 13, keeps 10; all in the city), when they don't include hybrid;
"hybrid:City, ST" = the city (LinkedIn 25 → 20, Indeed 10 → 5) plus remote in the country (Indeed 10 → 5), when they
include hybrid or are empty; it reads "City, ST"; `remote` = Indeed 33 → 30, remote (LinkedIn's public search can't ask
for remote). LinkedIn and Indeed start together, Indeed's two searches one after the other; Indeed saves as it answers
within today's room less LinkedIn's 20, held for it; room left then goes to the jobs over a source's share, LinkedIn's
first, then Indeed's; only if the day still isn't full is **freehire.me** asked (20, the city on-site, remote
otherwise) to fill the rest. The daily limit is **50** new jobs per candidate since 2026-11-21 (30 from 2026-11-18, 200 from Q145 before that). The
same job (company and title) from another source isn't saved again (`skipped_duplicate_source`); a source whose jobs
didn't all fit is read again from the same place next click (`request.legs[provider|place]`: cursor, exhausted); one
failing source doesn't fail the click (`errors`), all failing does. `counts.by_source` holds each source's counts;
`GET …/job-searches` no longer lists sources. `JobFields.work_mode` is what the source says (Indeed's labels,
freehire.me's `work_mode`) and is the list's work mode. `GET /firms/{f}/job-postings` adds `batch` (one of the
candidate's searches: the jobs it first found, saved while it ran) and answers `source_counts` (the list by source
before `source` narrows it); LinkedIn's jobs come first in `match` and `newest`.

**A candidate's Days (2026-11-17, Q152–Q174; migration 0031).** The firm's work hours (§3.3) make a **work day**: from
one start to the next (`job_search/workday.py`). `candidates.bde_assigned_at` and `bde_day_one` (not in the frontend
`Candidate`) are written when the BDE changes (create with a BDE, `…/assign`): Day 1 is the assignment's work day when
it fell inside the hours, else the next one, and work between the assignment and that start is Day 1 too; a new BDE
starts again; no BDE clears both. `scrape_jobs.work_date` is stamped when a row is written (a model hook), so changing
the hours never moves past work. `GET …/job-searches` adds, per search, `work_date`, `day` and `batch` (the current
assignment's finished searches numbered on across Days; null before it, without a BDE, for a capture or one not
finished) and `workday` (`start`, `end`, `timezone`, `label`, `assigned_at`, `day_one`, `today`, `today_day`,
`days_worked`); the empty Days are worked out from these, never stored. `GET /firms/{f}/job-postings` adds `day` (with
`candidate_id`; every batch of that Day; 422 without a candidate). The daily limits' day and "resets …" text follow the
firm's start and time zone.

**The extra search titles (2026-11-17, Q131–Q144; migration 0030).** `Candidate.searchTitles: string[]` (backend
`search_titles`, on the active base's version 1, `resumes.search_titles`, read like the résumé's city): after a candidate
is added, one AI call (`job_search/search_titles.py`: the shared AI key and the `search_titles` preset's model,
`search_titles_prompt` with `{target_role}`, `search_titles_response_format`; thinking off) suggests 2 related titles
for the target role, guarded (no seniority words, never a generic title, none the candidate has). **Since 2026-11-18
(07 Q68) nobody edits them**, like the target role: the "Additional candidate details" tab shows them read-only to the
OWNER and a MANAGER (`candidate.viewSearchTitles`), and the API leaves `search_titles` out for anyone else (the BDE).
A new active base takes them over. A search asks for the target role's titles and these (5 at
most); the Match counts them as wanted titles. None: the target role alone. The same filters at save; the daily limits are shared by both sources. A key
(`FREEHIRE_API_KEY`) is sent when set: freehire.me's terms allow the API without one for non-commercial use only, so
the licence is settled before production.

**What a search asks.** The candidate's **target role** (one: onboarding takes one; a candidate from before keeps
several and the first is searched) in **one of their places** (`backend/job_search/places.py`): the résumé's city and
state together, then each preferred location, then "Remote" when their work settings include it. `POST
…/job-searches {place?}` names one of them by its value (none: the first); anything else is 422, and a candidate with
no role or no place is 422 with what to add. `GET …/job-searches` adds `role` and `places` (`{value, label, kind}`).
50 miles around the place; jobs listed in the last 14 days. A search is continued per role + place + country.

**What a search leaves out**, each counted in the batch's `counts` and said on the panel: a job posted over 14 days
ago by its own date (`skipped_too_old`: Indeed's date filter means "listed on Indeed"), a job that isn't remote on a
Remote search (`skipped_not_remote`), and a job whose text rules out the candidate's work authorization
(`skipped_work_auth`: the Match calculator's rules, `backend/match/score.py` `ruled_out`). A freehire.me search also
counts the Adzuna jobs it left out (`skipped_adzuna`, 2026-11-16, Q64), and every search the jobs at the wrong
level (`skipped_level`, Q70).

**Onboarding and the details.** The create takes exactly one target role and needs a place (§4); the candidate's
details (every onboarding answer that isn't on the résumé) are edited on their "Additional candidate details" tab
(§9.z, 07 Q66).

**The Match** ([docs/team/ats-score.md](./team/ats-score.md)): a candidate's fit for a job, 0–100, worked out in
plain code (`backend/match/`) against the active résumé's v1, and a tailored version's against its job. Stored on
`job_postings` and `resumes` (migration 0028: `match_score`, `match_note`, `match_basis`), worked out when a job is
saved, again when what it read changes, and for whatever has none when the backend starts.

```ts
// src/lib/schemas/job.ts
export const JobMatchSchema = z.object({
  score: z.number().int().min(0).max(100).nullable(),   // null: not worked out yet
  note: z.string().nullable(),                           // the first reason it is held at 40
});
// Job gains:
//   matches: Record<candidateId, JobMatch>              // each visible candidate's; read it with matchFor(job, id)
//   remoteMode                                          // the backend's (Indeed's labels, else the location's words)
// ResumeVersion.atsScore is a tailored version's Match against its job (the "Resume sent" tag says "Match").
```

**The list, 50 first and then 10 at a time** (decided 2026-11-22; replaces Q29's 100; Q28, Q36, Q47): `GET /api/firms/{firm}/job-postings` sorts and filters the whole
list on the backend and answers `{items, total, next_offset}`:

| Parameter | |
|---|---|
| `candidate_id` | one candidate's jobs (one the person sees; another is 404); none: every visible candidate's |
| `limit`, `offset` | 1–400 (default 100) from `offset`; `next_offset` is null at the end. The Jobs list asks for 50, then 10 with each Load more |
| `sort` | `match` (one candidate's best first, unscored last), `newest` (default; by the job's posted date, else the day it was saved: 2026-11-16, Q87), `company` |
| `min_score` | one candidate's; above 0 leaves out unscored jobs |
| `source` | `indeed`, `freehire`, `linkedin`, `manual`, `extension`, `other` |
| `remote` | `REMOTE`, `HYBRID`, `ONSITE` (the job's work mode) |
| `q` | text in the title, company or location (case ignored) |
| `exclude_applied` | one candidate's jobs with an application past Saved, left out |

A closed job is never listed, nor one posted more than 14 days ago (by its own date; one without a date counts from
the day it was first saved; decided 2026-11-16, Q56, any source): it stays saved, and its job page, application and
tailored résumés still open. The Jobs list opens on All days (2026-11-22) and on freehire.me, else Indeed, else LinkedIn, else the first other source with jobs (2026-11-21). Each item adds `matches` (`{candidate_id: {score, note}}` for its visible candidates) and
`remote_mode`; a candidate's own posting (`…/candidates/{id}/job-postings/{id}`, a capture's answer) adds `match`.
One the BDE added (`manual`, `extension`) also gives what its page stated (`work_mode`, `salary_min`, `salary_max`,
`salary_currency`, `salary_period`, `requisition_id`), its `logo_url`, its `company_profile` (2026-12-10; the
frontend maps it to `Company.websiteUrl`, `about`, `industry`, `size`, `headquarters`, each null when not stated), and
an `extension` description as its page gave it (`description_html`, the employer's HTML, read as text by the
extension; 2026-11-28).
The job list reads it a page at a time with "Load more"; a candidate's list opens at "Any score", best Match first.
⌘K asks it for the jobs matching what is typed (`q`, 20).

## 7. Matching & scoring

> **2026-11-14:** the job screens' score is the Match (§6.w); the scoring records below are not built.

```ts
// src/lib/schemas/match.ts

export const MatchComponentsSchema = z.object({
  skillOverlap: z.number().min(0).max(1),
  titleSimilarity: z.number().min(0).max(1),
  seniorityFit: z.number().min(0).max(1),
  locationFit: z.number().min(0).max(1),
  recency: z.number().min(0).max(1),
});

/**
 * JobNavigator-aligned scoring record.
 * LIGHT runs on every match for ranking. FULL runs only when the BDE opens a job.
 */
export const ScoringRecordSchema = z.object({
  id: z.string(),
  matchId: z.string(),
  depth: ScoringDepth,
  provider: z.string().nullable(),         // null for deterministic LIGHT
  modelId: z.string().nullable(),
  promptVersion: z.string().nullable(),

  score: z.number().int().min(0).max(100),

  // FULL only — null on LIGHT
  keywordAnalysis: z.object({
    matched: z.array(z.string()),
    missing: z.array(z.string()),
    adjacent: z.array(z.string()),
    densityPct: z.number(),
  }).nullable(),

  requirementMapping: z.array(z.object({
    requirementId: z.string(),
    requirement: z.string(),
    kind: RequirementKind,
    match: RequirementMatch,
    evidenceId: z.string().nullable(),
    note: z.string().nullable(),
  })).nullable(),

  atsTips: z.array(z.object({
    severity: z.enum(['BLOCKER', 'IMPORTANT', 'MINOR']),
    message: z.string(),
    fix: z.string(),
  })).nullable(),

  computedAt: z.string().datetime(),
  latencyMs: z.number().int().nullable(),
});

export const MatchSchema = z.object({
  id: z.string(),
  candidateId: z.string(),
  jobId: z.string(),
  job: JobSchema,                          // denormalised for the feed

  score: z.number().int().min(0).max(100),
  components: MatchComponentsSchema,
  matchedSkills: z.array(z.string()),
  missingSkills: z.array(z.string()),
  adjacentSkills: z.array(z.string()),

  scoring: ScoringRecordSchema.nullable(),

  isShortlisted: z.boolean(),
  isDismissed: z.boolean(),
  dismissReason: z.string().nullable(),
  hardFilterFailed: z.enum([
    'WORK_AUTH', 'COMPANY_REJECTED', 'ALREADY_APPLIED', 'DISMISSED',
  ]).nullable(),

  computedAt: z.string().datetime(),
});
```

---

## 8. Resume

```ts
// src/lib/schemas/resume.ts

/** JobNavigator-aligned: tracer link per resume/letter, with open + click tracking. */
export const TracerSchema = z.object({
  token: z.string(),
  url: z.string().url(),
  openCount: z.number().int(),
  clickCount: z.number().int(),
  firstOpenedAt: z.string().datetime().nullable(),
  lastOpenedAt: z.string().datetime().nullable(),
});

/** JobNavigator-aligned: tailoring history per job. */
export const TailoringSchema = z.object({
  targetJobId: z.string(),
  targetJobTitle: z.string(),
  targetCompanyName: z.string(),
  keywordsTargeted: z.array(z.string()),
  bulletsRewritten: z.number().int(),
  generatedBy: z.enum(['HUMAN', 'AGENT']),
  modelId: z.string().nullable(),
  promptVersion: z.string().nullable(),
  generatedAt: z.string().datetime().nullable(),
});

/** One line of a version's text: the summary, or one bullet of a job or project. */
export const ResumeLineSchema = z.object({
  id: z.string(),
  resumeVersionId: z.string(),
  section: z.enum(['summary', 'experience', 'project']),
  entityId: z.string().nullable(),
  bulletIndex: z.number().int().nullable(),
  text: z.string(),
});

export const AtsIssueSchema = z.object({
  check: z.string(),                       // 'SEMANTIC_HTML'
  label: z.string(),                       // 'Uses semantic headings'
  passed: z.boolean(),
  severity: z.enum(['BLOCKER', 'IMPORTANT', 'MINOR']),
  message: z.string(),
  fix: z.string().nullable(),
});

export const ResumeVersionSchema = z.object({
  id: z.string(),
  resumeId: z.string(),
  versionNumber: z.number().int(),
  parentVersionId: z.string().nullable(),

  templateId: z.string(),
  includedSectionIds: z.array(z.string()),
  includedBulletIds: z.array(z.string()),
  bulletOverrides: z.record(z.string(), z.string()),

  atsScore: z.number().int().min(0).max(100).nullable(),
  atsGrade: z.enum(['A','B','C','D','F']).nullable(),
  atsIssues: z.array(AtsIssueSchema),

  keywordScore: z.number().int().min(0).max(100).nullable(),
  keywordsMatched: z.array(z.string()),
  keywordsMissing: z.array(z.string()),

  lines: z.array(ResumeLineSchema),
  tailoring: TailoringSchema.nullable(),
  tracer: TracerSchema.nullable(),

  pdfUrl: z.string().nullable(),
  docxUrl: z.string().nullable(),
  renderedAt: z.string().datetime().nullable(),

  changeSummary: z.string().nullable(),
  createdByUserId: z.string(),
  createdAt: z.string().datetime(),
});

export const ResumeSchema = z.object({
  id: z.string(),
  candidateId: z.string(),
  name: z.string(),
  isMaster: z.boolean(),
  targetJobId: z.string().nullable(),
  targetJob: z.object({ title: z.string(), company: z.string() }).nullable(), // §8.1, 2026-11-12
  templateId: z.string(),
  versions: z.array(ResumeVersionSchema),
  latestVersionId: z.string(),
});
```

### 8.1 Résumé versioning — APPROVED 2026-10-31 (Abdul; `promotedFromResumeId`, `archivedAt` and `summaryId` 2026-11-02, versioning PR 5); `ResumeDraftSchema.country` BUILT (versioning PR 2); `BaseResume`, `baseResumeId`, `ResumeShelf`, `OpenedResume` BUILT (versioning PR 7); the studio's document in the parser's shape and `ResumeRemoval` BUILT (PR 7, for Abdul's sign-off); the version's `autofill` (`?autofill=true`) APPROVED 2026-11-08 (Abdul, issue 119), BUILT (PR 118)

**Profile links (BUG-014, link policy approved 2026-11-11).** Candidate creation and résumé version saves accept
optional HTTP and HTTPS links. A bare LinkedIn or GitHub URL with a path gains `https://`. Blank links are stored as
null. An invalid link entered by the user returns 422 naming the field. An invalid link from the parser is dropped,
and a malformed stored LinkedIn link is treated as absent by the candidate list and detail mapper.

Bases and versions (`docs/team/resume-versioning.md`). The backend keeps many bases per candidate, one active, and
every edit as a new row; the frontend keeps its `Resume.versions[]` model, filled by the DTO mapper.

**How a `Resume` maps to the backend:** one `Resume` is one `(base_resume_id, category, job_id)` group of `resumes`
rows. `isMaster` ← `category = 'BASE'`, `targetJobId` ← `job_id`, `templateId` ← `template`, `name` ← `name`,
`versions[]` / `versionNumber` ← the group's rows / `version`, `latestVersionId` ← the highest `version`, and
`ResumeVersion.parentVersionId` ← the previous version in the group (derived; there is no column).
`targetJob` ← the listing's `job` on a tailored group: `{title, company}` of its own job posting, read by the backend
(null on a base, or from a backend that doesn't send it). Added 2026-11-12 (tailoring part 3, Zuhair): a list names a
tailored copy without the screen loading any jobs (only a candidate's own jobs are read, docs/04 §5.3).

**`autofill` (backend only, migration 0019; decided by Zuhair 2026-11-07, Abdul and Samad OK; this contract signed off
by Abdul 2026-11-08 in issue 119, the `key` added with his OK):** `GET …/resumes/{id}?autofill=true`, on the
candidate's route and on
`GET /firms/{firm}/resumes/{id}`, adds `autofill`: every question an application form can ask, each once. Two parts:

- **Fixed answers**, built from the version and the profile for that read (`backend/candidates/autofill.py` `build()`)
  and never stored as answers (an edit keeps a copy of the one it replaced, below): this version's header, summary,
  skills, every job with its dates and bullets, its education (the highest degree by the rules written in
  `autofill._level`, with that degree's school and year; a certificate listed under education isn't a degree),
  projects, awards, certifications and languages; and the profile's facts:
  work authorization (the profile's status, which every candidate has), its expiry, sponsorship, transfer,
  target rate, availability, notice, relocation, engagement types, work settings, preferred locations and industries,
  primary and target roles. Years of experience come from the version's own jobs, counted to today (the New candidate
  form's rule), else `years_experience`. A profile edit shows in every version at once; nothing is rewritten.
- **The user's entries**, stored in `resumes.autofill` (`{}` by default) as
  `{"edited": {key: {"answer": …, "over": …}}, "custom": [{"question": …, "also": [wording…], "answer": …}]}`
  (`custom` is a list since 07 Q40, so the questions keep the order they were added in; `also` holds other wordings of
  the same question, Q41; nothing wrote the earlier `{question: answer}` map, which now reads as no entries). An edit to
  a fixed answer is kept by
  its question's key, so rewording a question never loses it, with `over`: a copy of the built answer it replaced (for
  a list such as the work history, the whole list). An edit applies while `over` is still the built answer, compared
  as JSON (85.0 is 85, but `true` isn't 1): once the version's own text or the profile changes that answer, the new
  built answer shows (so a yearly step in the years worked out ends an edit of the years too). So does a change to how
  the backend writes an answer (a label, a field of the jobs, the date format), unless that change also rewrites the
  stored `over` values. A question they added can't take a fixed question's wording; one whose words a fixed question
  takes later (a new question, or a reworded one) is kept and copied, and shows only while that fixed question has no
  answer. A save, a promote and tailoring (a tailored v1, 07 Q55) copy the entries, and on the new version an edit
  applies only where its built answer is still `over`; a new upload starts with none. Anything else stored (a value
  that isn't an object, or the first 0019's `{question: answer}` of built answers) reads as no entries.

Each entry is `{question, answer, kind, key?, built?, replaced?, also?, type?}`:

| Field | What |
|---|---|
| `question` | As written once in `autofill.py`, or as the user typed it |
| `answer` | Its JSON type kept: text, a number, `true`/`false`, a list, a list of objects (jobs, education, projects, awards), a date as `"YYYY-MM-DD"` |
| `kind` | `FIXED` (built), `EDITED` (the user's entry for a fixed question), `CUSTOM` (a question the user added) |
| `key` | On `FIXED` and `EDITED`: what the question asks, a fixed name that doesn't change with the wording, so a reader (the extension) matches by it. A new question gets a new key |
| `built` | On `EDITED`: the built answer a reset gives back; `null` when the version and the profile don't answer it |
| `replaced` | On `FIXED`: the answer of the user's edit that stopped applying when the built answer changed (07 Q15). The extension ignores it |
| `also` | On `CUSTOM`, when there are any: the other wordings the answer is for (07 Q41), so a reader matches any of them. On `FIXED` and `EDITED` in the extension's read (not with `editor`): the other wordings forms use for a question with no field type of its own (`ALSO` in `backend/candidates/autofill.py`: visa transfer, work settings, employment types, industries, locations, field of study, GPA, languages, travel, and the six profile questions of 2026-12-07) |
| `type` | With `&editor=true` only (§8.4), on `FIXED` and `EDITED`: `text`, `texts`, `number`, `boolean`, `date` or `entries` |

The keys, in order: `full-name`, `email`, `phone`, `linkedin-url`, `github-url`, `address-city`, `address-region`,
`address-country`, `professional-title`, `summary`, `work-auth-status`, `skills`, `current-company`, `current-title`,
`work-history`, `education-degree`, `education-field`, `education-school`, `graduation-year`, `education-grade`,
`education-history`, `projects`, `awards`, `certifications`, `languages`, `work-auth-expiry`, `visa-sponsorship`, `visa-transfer`, `years-experience`,
`primary-role`, `target-roles`, `pay-rate`, `start-date`, `notice-period-days`, `relocation-willing`,
`employment-types`, `work-settings`, `preferred-locations`, `preferred-industries`, `preferred-name`, `middle-name`,
`address-line1`, `address-line2`, `address-postal`, `portfolio-url`, `citizenship`, `nationality`, `current-pay`,
`salary-expectation`, `floor-rate`, `onsite-work`, `willing-to-travel`, `commute`, `over-18`, `criminal-history`, `background-check`,
`drug-test`, `security-clearance`, `non-compete`, `government-work`, `relative-at-company`, `former-employee`,
`accommodations`, `essential-functions`, `government-official`, `us-eastern-hours`, `clearance-eligible`, `open-source`, `consent-sms`, `consent-whatsapp`, `consent-marketing`, `consent-future-roles`, `consent-share-partners`, `consent-ai-notetaker`, `address-county`, `phone-type`, `salary-currency`, `salary-range-min`,
`salary-range-max`, `countries-to-work`, `gender`, `pronouns`, `race`, `hispanic-latino`, `veteran-status`,
`military-service`, `disability-status`, `sexual-orientation`, `transgender`, `lgbtq`. The fixed questions come first in that order, then the
user's. `government-official` to `consent-ai-notetaker` (2026-12-13, Abdul to sign off) are Yes/No questions real forms ask; the six
`consent-` ones are the candidate's own choice for those consents, which Autofill uses before its defaults. From `preferred-name` on (decided 2026-11-11) are the personal and screening questions forms ask: nothing holds
them, so they're never built, except `citizenship` (true exactly when the profile's status is USC); `floor-rate` (a
number, decided 2026-11-12) is the BDE's own answer, never the profile's `rate_min`, which stays the firm's own; the Autofill screen
lists them to answer and the BDE adds the candidate's answer to that version, as an edit over no built answer. The six from
`address-county` to `countries-to-work` (added 2026-12-07, after Jobright's profile) are the BDE's answers too: the
phone's type (Mobile, Home or Work), the expected salary's currency and its range (numbers, per year), and the countries
to work in (a list); the extension matches them by their wordings (`ALSO`). The last ten are voluntary
self-identification (`lgbtq`, a Yes or No of its own, apart from `sexual-orientation`): never logged, and the extension leaves them out of `form_data`.
`veteran-status` is protected-veteran status and `military-service` the candidate's military service (two questions
since 2026-12-10, as forms ask them); a military status saved as the veteran answer before then, or a "What is your
military service status?" question the user added, is read as the `military-service` answer, and the next save stores it
there. Never a date
of birth, an ID number or a password: the extension never fills those. `education-field` is the subject the highest degree's line names after the degree, as
printed ("B.Tech in Computer Science" → "Computer Science", "MS Data Science" → "Data Science"; "MBA" names none), and
`education-grade` its grade as printed; each `education-history` record carries its own `field` the same way. A missing
fact leaves its question out. Never in it: ids, `rate_min`, `contact_notes`,
`deal_breakers`, `status`, `bench_start_date`. Not in the list, a save, or a read without `?autofill=true`. The user's
entries are written by the Autofill screen's route (§8.4), which takes `over` from its own build, never from the
request; the request carries the built answer the user was shown, so the route answers 409 when its own build differs
(an edit is never saved over an answer the user didn't see). The extension reads `autofill` (Arbaz); the Autofill
screen maps it (§8.4).

```ts
// src/lib/schemas/resume.ts — new: the bases, for the base dropdown and the active-base marker
export const BaseResumeSchema = z.object({
  id: z.string(),
  firmId: z.string(),
  candidateId: z.string(),
  source: z.enum(['UPLOAD', 'PROMOTED']),   // an upload or a version a person chose (no MANUAL since 07 Q58, 0018)
  isActive: z.boolean(),                    // exactly one per candidate
  createdByUserId: z.string(),
  createdAt: z.string().datetime(),
  promotedFromResumeId: z.string().nullable(), // PROMOTED: the version it was copied from (left out of the dropdown)
  archivedAt: z.string().datetime().nullable(), // set while hidden (a used base the BDE deleted); null otherwise
});

// src/lib/schemas/resume.ts — what a résumé list reads (PR 7): the bases and their résumés
export const ResumeShelfSchema = z.object({ bases: z.array(BaseResumeSchema), resumes: z.array(ResumeSchema) });

// src/lib/schemas/resume-document.ts — one version opened in the studio (PR 7); the studio's URL names the version
export const OpenedResumeSchema = z.object({ resume: ResumeSchema, versionId: z.string(), document: ResumeDocumentSchema });

// ResumeSchema gains:
  baseResumeId: z.string().nullable(),      // the base a version belongs to (a tailored résumé's base); null only for old ones

// src/lib/schemas/resume-draft.ts — ResumeDraftSchema gains:
  country: z.string().nullable(),           // header.country as printed; null when not printed (never guessed)

// src/lib/schemas/resume-document.ts — the studio's document, field for field the parser's strict format (PR 7,
// Zuhair 2026-11-05: "every field of the strict response format except languages is shown"; needs Abdul's sign-off).
// Languages are never shown: a save carries them over from the version as the backend has it.
export const ResumeHeaderSchema = z.object({
  city: z.string(), state: z.string(), country: z.string(), email: z.string(), phone: z.string(),
  linkedin: z.string(), github: z.string(),
  workAuthorization: z.string(),           // shown read-only (the profile's fact); not printed; a save keeps the backend's
});
export const ExperienceEntrySchema = z.object({
  id: z.string(), company: z.string(), title: z.string(), location: z.string(),
  dates: z.string(),                       // as printed
  start: z.string(), end: z.string(), current: z.boolean(),   // for sorting and matching; not printed
  bullets: z.array(RichTextSchema),
});
export const EducationEntrySchema = z.object({ id: z.string(), school: z.string(), degree: z.string(), graduationDate: z.string(), grade: z.string() });
export const CredentialEntrySchema = z.object({ id: z.string(), name: z.string(), issuer: z.string(), date: z.string(), detail: z.string() });  // certifications and awards
export const ProjectEntrySchema = z.object({ id: z.string(), name: z.string(), link: z.string(), dates: z.string(), technologies: z.string(), bullets: z.array(RichTextSchema) });
// ResumeDocumentSchema: fullName, title, header, summary (RichText; its id is summary_id), experience, skills
// ({id, category, items}: one row per category, skills comma-separated), education, certifications, awards, projects.
// Removed (no backend column, so a save would lose them): contacts (now header), experience.description,
// education.location, education.years (now graduationDate), certification.year (now date), project.description (now bullets).
// ResumeSectionKey: + 'awards'.

// src/lib/schemas/resume.ts — what deleting a base or a version would do, or did (§4.7)
export const ResumeRemovalSchema = z.object({
  outcome: z.enum(['DELETE', 'HIDE', 'REFUSED']), message: z.string(),
  uses: z.record(z.string(), z.number().int()),
  rest: z.object({ versions: z.number().int().optional(), tailored: z.number().int().optional() }),
});
// src/lib/schemas/resume-document.ts — a save's answer: the new version opened, and the notice (§4.3)
export const ResumeSaveResultSchema = z.object({ opened: OpenedResumeSchema, notice: z.string().nullable() });

// No claim or evidence types (dropped 2026-11-05).
```

- `ResumeDraftSchema.city` and `.state` are read straight from the parser's `header.city` / `header.state`
  (the parser splits the location; `splitLocation` is no longer used for the draft).
- Change `src/lib/schemas/` to match this only in the PR that builds it (versioning PR 2 for `country`, PR 7 for
  the rest).

### 8.2 A résumé version's file — PROPOSED 2026-11-09 (07 Q49), BUILT (PR 121); a file for every version BUILT 2026-11-18 (`feat/resume-files-coverage-ux`)

`GET /api/firms/{firm}/candidates/{cid}/resumes/{rid}/file[?format=pdf|docx[&template=template_…]]` answers a version as a file, for the
extension to attach to a form's résumé upload (07 Q50–Q52):

- An uploaded base's version 1 is the file it was read from, as uploaded (`resume_parses.content`, its `mime_type`,
  `Content-Disposition: attachment` with the uploaded file's name), unless `format` asks for the other kind.
- Any other version (a later one, a tailored one, a promoted base's), or the other kind, is made from the version's own
  text when asked (`backend/candidates/resume_file.py`): one plain, single-column page as a PDF (the backend's headless
  Chromium, as cover letters), named `Name - Title.pdf`, in `resume_text`'s order (§4.8 of resume-versioning.md); or,
  with `?format=docx`, an editable Word file in the version's template's look (`backend/candidates/resume_docx.py`,
  2026-12-10: the studio's fonts, sizes, colours, rules, spacing, margins and section order; Two Column as a two-column
  table), named `Name - Title.docx`; `template` asks for another design than the version's (the editor's, which no
  save keeps, 2026-12-11). The website offers it as Download Word on a candidate's résumés and as Export Word in the
  editor's Export menu, for the saved version only (unsaved edits ask for a save first). No AI: only the version's
  words; work authorization and languages stay out, as on the studio's paper. Links stay as the version writes them:
  the read writes nothing (no tracer rows from a GET).
- Every file it answers with carries `Cache-Control: no-store` and `X-Resume-File`, which says where it came from:
  `uploaded` or `generated`. Its other answers are the usual errors: 503 ("This résumé's file couldn't be made. Try
  again.") when it can't be made, 422 for another `format`, 404 for a version out of the principal's scope.
- The read follows the version's own access (§8.1), with one exception: a support view is refused, uploaded or generated
  alike (403, "A support view is read-only."; `SUPPORT_VIEW_REFUSED` in `backend/auth/access.py`), since a view never
  exports a résumé (07 §4). That 403 is a refusal of the view, unlike the 404 for a version it can't see.

### 8.3 Tailoring a résumé — APPROVED 2026-11-12 (Zuhair, tailoring part 3 Q7), BUILT (tailoring part 3)

A tailoring is a background run (`docs/team/tailoring.md`): the BDE starts it for one of the candidate's own jobs, from
a version of one of the candidate's visible bases (default: the active base's v1). It writes a TAILORED version; a
source that isn't a v1 gets a base of its own when it succeeds, not made active. The run's `job_runs` row is the record.

```ts
export const TAILORING_STEPS = ["analyse", "draft", "review", "revise", "verify", "save"] as const;

export const StartTailoringSchema = z.object({
  candidateId: z.string(),
  jobId: z.string(),                       // the candidate's own posting (docs/04 §5.3)
  resumeId: z.string().optional(),         // a base's version; absent: the active base's v1
});

export const TailoringRunSchema = z.object({
  runId: z.string(),
  status: z.enum(["running", "completed", "failed"]),
  step: z.enum(TAILORING_STEPS).nullable(),           // while running only
  resumeId: z.string().nullable(),                    // the TAILORED version, once completed
  errorCode: z.string().nullable(),                   // provider_failed, unreadable_reply, gone, lost, hidden, setup, internal
  candidateId: z.string(),
  sourceResumeId: z.string().nullable(),
  baseResumeId: z.string().nullable(),                // known at the start for a v1, else once completed
  jobId: z.string().nullable(),
  jobTitle: z.string(),
  startedAt: z.string().datetime().nullable(),
  finishedAt: z.string().datetime().nullable(),
});
```

`POST …/candidates/{cid}/resumes/tailor` `{job_posting_id, resume_id?}` → 202 `{run_id}`; 404 a job or version that
isn't the candidate's; 409 a tailored version, a hidden base (or a hidden base made from the version), no active base,
or the same version and job already running; 422 a job without a description; 429 five running for the BDE; 500 the
tailor not set up. `GET …/resumes/tailorings[/{run_id}]` reads the candidate's; `GET /firms/{firm}/tailorings` the
signed-in user's own, running or finished in the last 30 minutes (their panel). Snake case is mapped in
`src/lib/api/dto/tailoring.ts`.

### 8.4 The Autofill screen — PROPOSED 2026-11-09 (07 Q6–Q8, Q13–Q15, Q30, Q34, Q40–Q45; for Abdul's sign-off), BUILT (phase 3)

**The read.** `GET …/resumes/{id}?autofill=true&editor=true` (both routes of §8.1) is the §8.1 list for the screen: it
also lists the fixed questions with no answer (`answer: null`, 07 Q34), and every `FIXED` and `EDITED` entry carries its
`type` (`text`; `texts`, a list of short texts; `number`; `boolean`; `date`, `"YYYY-MM-DD"`; `entries`, a list of
records such as the work history, shown but never edited here, 07 Q42).
Full name and email use the candidate record and are read-only. Target roles are omitted from Autofill reads.
The save API rejects overrides for these keys, and previously stored overrides do not appear in Autofill responses.
Education answers come from the version's Education records alone (2026-12-10): `education-degree`, `education-field`,
`education-school`, `graduation-year` and `education-grade` are left out of the screen's read, the extension's read
carries their built answers only, the save refuses an edit of one and an added question in their words or asking
whether the candidate holds a degree ("Education answers come from the résumé's Education section. Change them
there."), and earlier edits and added questions of that kind are kept in storage but neither shown nor used.

**The save.** `PATCH /api/firms/{firm}/candidates/{cid}/resumes/{rid}/autofill`, the same access as saving a version
(`resume.edit` and `can_change_resume`), the candidate locked as a save locks it:

```json
{ "edit": {"pay-rate": 90}, "built": {"pay-rate": 85}, "answered": {"pay-rate": 85, "github-url": "github.com/ravi"},
  "reset": ["github-url"], "add": {"Why do you want to work here?": "Payments."}, "remove": ["Shift?"], "only_this": false }
```

- `edit` by key: each answer as its `type` takes it (text up to 4000 characters, a list of up to 100 texts of up to
  300, a number from 0, `true`/`false`, a real date). An edit equal to the built answer is no edit. `built` carries, for
  each edited key, the built answer the user was shown; a missing one is 400 and a different one 409. `answered`
  carries each edited or reset key's answer as the user was shown it (their edit, else the built one, null for none): a
  missing one is 400 and a different one 409, so a save never replaces an answer saved after the page opened (another
  tab, the extension). An added or removed question's answer the user was shown may go there too, by its words (null
  for a new question), with the same 409.
- For grouped location saves, the website sends `location_guard: true` and includes the shown `built` and `answered`
  values for `address-country`, `address-region`, and `address-city`, including nulls. The writer checks all three under
  the candidate lock before applying the requested edits or resets in one transaction. Comparison-only keys keep
  their existing provenance. Requests that omit the flag use the existing single-answer contract.
- `reset` keys drop their edits (the built answer shows again). `add` sets the user's questions: one that is already
  there (compared without capitals, spacing or punctuation, its `also` too, 07 Q43) gets the new answer; a new one goes
  last. A question in a fixed question's words is refused: its answer is edited instead. `remove` drops questions.
- Refused (400): an unknown key, an `entries` question, an answer of the wrong type, a key both edited and reset,
  nothing to save, over 200 questions of the user's own. Unknown fields: 422.
- In place: no new version (07 Q7). Unless `only_this`, the change also goes to the newest version of the base and of
  each tailored résumé made from it (07 Q30, Q44): a new answer where that version has no answer to the question yet or
  still answers what the opened one did before the save; a reset or a removal only where it still answers the same. A
  version that answers differently keeps its own. An edit's `over` there is that version's own built answer.
- One activity entry per save on the opened version, naming the questions and how many other versions changed, never
  the answers.
- Answers `{"autofill": [...], "changed": n}`: the opened version's list as the screen reads it, and how many versions
  changed (0 when nothing did).

```ts
// src/lib/schemas/resume-autofill.ts
export const AutofillAnswerSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string()),
  z.array(z.record(z.string(), z.unknown())), z.null()]);
export const AutofillEntrySchema = z.object({
  question: z.string(), answer: AutofillAnswerSchema, kind: z.enum(['FIXED', 'EDITED', 'CUSTOM']),
  key: z.string().nullable(), type: z.enum(['text', 'texts', 'number', 'boolean', 'date', 'entries']).nullable(),
  built: AutofillAnswerSchema.optional(),   // EDITED only
  replaced: AutofillAnswerSchema.optional(), // FIXED: the edit that stopped applying (Q15)
  also: z.array(z.string()),                // CUSTOM: its other wordings; [] otherwise
});
export const ResumeAutofillSchema = z.object({ versionId: z.string(), candidateId: z.string(), entries: z.array(AutofillEntrySchema) });
export const AutofillChangeSchema = z.object({
  edit: z.record(z.string(), AutofillAnswerSchema), built: z.record(z.string(), AutofillAnswerSchema),
  answered: z.record(z.string(), AutofillAnswerSchema).optional(),
  reset: z.array(z.string()), add: z.record(z.string(), z.string()), remove: z.array(z.string()), onlyThis: z.boolean(),
});
// The save's result as the app reads it: the route answers `autofill` as the version's entries (a list), which the DTO
// gives the version's and the candidate's ids.
export const AutofillSaveResultSchema = z.object({ autofill: ResumeAutofillSchema, changed: z.number().int() });
```

---

## 9. Application, outreach

### Applications backend foundation — PR 1 (2026-11-01)

This backend-only slice implements the user's agreed candidate status/history and BDE-review foundation.
Code-owner contract/schema approval is required before merge. The existing frontend schemas below remain
unchanged in this PR; their live DTO integration and display changes belong to later PRs.

- Historical PR 1 vocabulary included `saved`, `applied`, `screening_call`, `shortlisted`, `interview_schedule_request`,
  `interview_scheduled`, `assessment`, `offer`, `move_on`, `incomplete_application`, and `other`. The current
  target selectable vocabulary is the ten-status list in §2.1; Other is excluded from new writes.
  PR 3 correction approved in Abdul’s reply supplied by Samad: `other` remains an email category and legacy
  stored value, but new candidate status/review commands selecting it return 400. Identical historical command
  replays remain idempotent; reads and existing evidence are preserved. The rule also applies through the
  candidate legacy PATCH and bulk routes. Frontend selection removal is PR 4.
  Legacy applications retain their existing four-status API. Statuses remain text; migration 0009 does not
  rewrite existing status values or invent a status enum.
- Application responses add nullable `candidate_id` / `submitted_by_user_id`, integer `status_revision`, nullable
  `status_effective_at` / `last_manual_change_at`, and `pending_reviews` containing
  `{id, message_id, revision, reason}` for each pending persisted review.
- `GET /api/applications` accepts `candidate_id` and `tracked_only`. Candidate visibility applies to list, detail,
  edits, interviews and preparation; legacy rows are visible to firm-wide readers only.
- It also accepts `stuck_days` (1 to 3650; Activity log PR 9, 2026-12-01): only the applications in one status for that
  many full days or more, counted from the last status change when it led to the status they have now, else from
  `applied_at`. Saved, Offer and Move on never count (`backend/applications/stuck.py`). The website counts the same way
  from the same history (`src/lib/derive/stuck.ts`), for the dashboards' "Needs attention" and the list's `?stuck=`.
- `PATCH /api/applications/{id}/candidate-status` accepts
  `{status, expected_revision, command_id?, note?, form_data?, resume_id?}`. A changed revision returns 409. A matching
  command replay creates no duplicate event. Reusing a command ID with different content or actor returns 409.
- `resume_id` on that move is the résumé version the form was sent with: the one the extension's answers came from.
  Only a move to `applied` may send it, and it must be one of the application's candidate's versions, not deleted;
  anything else returns 400 and changes nothing. It becomes the application's `resume_id`, the résumé the application
  shows as sent. A move back to Saved leaves it. Every application response carries it as `resume_id` (the version's
  id, or `null` when none was recorded, e.g. a move to Applied by hand); the frontend maps it to
  `Application.resumeVersionId` for the "Résumé sent" panel (added 2026-11-12, #127, Abdul's review).
- `applications.form_data` (migration 0021, nullable JSONB) is what the employer's form held when the BDE marked the
  job applied from the extension: `{fields: [{label, value, required, source}]}`, `source` being `autofill` or `bde`. Optional
  flags (2026-12-13, Abdul to sign off): `prefilled` (the site had a value before Autofill), `human_only` (a puzzle or a
  write-it-yourself question) and `self_id` (a self-identification field, kept as "Self-identification" with an empty value).
  Only a move to `applied` may send it; at most 200 fields, labels up to 500 characters, values up to 4000; anything
  else returns 400. It stays null on a Saved job and on an applied job with no form to send, and a move back to Saved
  clears it. An empty form (`{fields: []}`) is valid: the page couldn't be read. It holds the candidate's answers, so
  no response returns it, the ledger and status events don't copy it, and logs never carry it. The extension leaves
  out passwords, government IDs, payment details, dates of birth, signatures and EEO answers, and an upload is its
  file name only.
  The autofill branch also accepts optional field metadata. `origin` records the proposal source
  (`saved`, `resume`, `ai`, or `draft`), `changed` records a subsequent edit, and `key` identifies the question.
  Optional `reason` values are `no-answer`, `no-option`, `dropdown`, `page-reset`, and `never-fill`.
  Older servers can reject these fields. The extension retries that validation error once with the original
  four fields and the same application command ID, expected revision and résumé.
- `PATCH /api/applications/{id}/review` also requires `review_id` and `expected_review_revision`. Only a pending
  persisted review for this application can be confirmed; another route cannot bypass it with a normal status move.
  Review resolution and status/event/ledger writes commit together. Model classification and review queue creation
  from imported mail are deferred; tests seed messages using the existing 0007 tables.
- `application_status_events` stores firm/candidate/application, from/to status, actor, source, timestamp, revision,
  optional command/review/note and original payload. SQL update/delete is blocked by an append-only trigger.
  `application_reviews` stores the source email, reason, application/review revision and resolution metadata.
- Never-submitted Saved drafts have no submission timestamp or submitter. Returning a submitted application to
  Saved preserves its original submission date and submitter; returning to Applied does not assign a new one.
  Status changes maintain candidate favorites. Removing an untouched draft can remove its application; retained history, notes or reviews preserve it. Protected legacy
  application deletion returns 409, including atomic validation of bulk deletion.
- Human changes use the existing permission policy and candidate ledger. Transition notes never replace the
  application's notes. Candidate application notes are edited with a standalone `{notes}` PATCH; combining
  `notes` with status/command/revision/transition-note fields returns 400 before any mutation. This keeps command
  replays from overwriting subsequent notes edits. List, detail, status, review and notes responses use the same
  candidate/job-scoped document lookup. A cover letter is attributed through its source résumé; letters without
  an attributable résumé are shown only for legacy applications. The legacy email monitor and auto-reject
  scheduler leave candidate applications untouched.

  `GET /api/cover-letters?application_id=…` (`{letters: [...]}`) and `GET /api/cover-letters/{id}/pdf` with that same
  query parameter require visibility of the application and match its posting and the candidate on the letter's source
  résumé; the PDF returns 404 for a letter outside that scope. The extension no longer calls them (2026-11-29): cover
  letters are being removed from BenchQ (decided 2026-11-12), so the BDE picks the job's letter from their computer in
  the panel, which keeps it in memory only and never sends it to BenchQ.


```ts
// src/lib/schemas/application.ts

export const ApplicationEventSchema = z.object({
  id: z.string(),
  applicationId: z.string(),
  fromStatus: ApplicationStatus.nullable(),
  toStatus: ApplicationStatus,
  note: z.string().nullable(),
  actorUserId: z.string().nullable(),
  isAutomated: z.boolean(),
  createdAt: z.string().datetime(),
});

export const ApplicationSchema = z.object({
  id: z.string(),
  candidateId: z.string(),
  jobId: z.string(),
  resumeVersionId: z.string().nullable(),
  submittedByUserId: z.string(),

  status: ApplicationStatus,

  // denormalised at submit so history survives edits upstream
  companyNameAtApply: z.string(),
  jobTitleAtApply: z.string(),

  appliedAt: z.string().datetime().nullable(),
  firstResponseAt: z.string().datetime().nullable(),
  interviewAt: z.string().datetime().nullable(),
  offerAt: z.string().datetime().nullable(),
  closedAt: z.string().datetime().nullable(),
  expiresAt: z.string().datetime().nullable(),

  coverLetterText: z.string().nullable(),
  notes: z.string().nullable(),

  events: z.array(ApplicationEventSchema),
  createdAt: z.string().datetime(),
});

export const RecruiterContactSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  name: z.string(),
  title: z.string().nullable(),
  email: z.string().email().nullable(),
  phone: z.string().nullable(),
  linkedinUrl: z.string().url().nullable(),
  enrichedFrom: z.enum(['MANUAL', 'APOLLO', 'SNOV']).nullable(),
});

export const OutreachTouchSchema = z.object({
  id: z.string(),
  applicationId: z.string().nullable(),
  contactId: z.string(),
  sentByUserId: z.string(),
  channel: OutreachChannel,
  templateId: z.string().nullable(),
  subject: z.string().nullable(),
  body: z.string().nullable(),
  result: OutreachResult,
  generatedBy: z.enum(['HUMAN', 'AGENT']),
  sentAt: z.string().datetime(),
  repliedAt: z.string().datetime().nullable(),
});

// FollowUpTaskSchema: removed, 07 Q61 (2026-11-10). Follow-ups are gone.
```

---

### 9.x Candidate inbox (`src/lib/schemas/inbox.ts`)

The candidate's Google mailbox, connected by the BDE. Frontend-only today — the mock adapter
simulates the consent hand-off and sync (`POST /api/candidates/:id/inbox/connect`).

- `MailboxConnection` — `provider: "GOOGLE"`, `address`, `connectedAt`, `lastSyncedAt`.
- `InboxMessage` — sender, subject, body, `receivedAt`, the `applicationId` it matched (nullable),
  a `signal` (`SHORTLISTED | CALL_REQUEST | INTERVIEW_SCHEDULED | ASSESSMENT | OFFER | REJECTED |
  CONFIRMATION`), the `impliedStatus` that signal means for the pipeline, and `scheduledFor` for a
  proposed call or interview.
- `CandidateInbox` — `{ connection | null, messages[] }`.
- A **suggested status update is derived, never stored**: it exists while the application's stage
  is behind the email's `impliedStatus`.

Status changes go through `PATCH /api/applications/:id/status` (`{ status, note }`), which appends
an `ApplicationEvent` — the same write the kanban makes.

### 9.y Candidate documents (`src/lib/schemas/document.ts`)

> **Planned to be dropped (Abdul, relayed by Zuhair 2026-11-07):** the candidate's Documents section — uploading visa copies, ID, certificates and other files, and the Screening answers panel. It may come back in a later version, not now. Nothing is removed yet: its owners remove it, with this contract (`docs/team/abdul.md` §3). Don't build on it.

- `CandidateDocument` — `kind` (`WORK_AUTH | IDENTITY | RESUME | CERTIFICATION | EDUCATION |
  EMPLOYMENT | OTHER`), `title`, `fileName`, `mimeType`, `sizeKb`, `uploadedAt`, `uploadedByUserId`,
  `expiresAt` (nullable), `shareUrl`.
- Endpoints: `GET/POST /api/candidates/:id/documents` (POST takes metadata only in the mock),
  `DELETE /api/documents/:id`.

### 9.z Candidate submission facts and details

`UpdateCandidate` (`src/lib/schemas/candidate.ts`) — **since 2026-11-14 (07 Q66)** a partial of every onboarding answer
that isn't on the résumé: `primaryRole`, `yearsExperience`, `workAuth`,
`needsSponsorship`, `needsTransfer`, `workAuthExpiry`, `employmentTypes` (at least one), `rateTarget`, `rateMin`,
`availableFrom`, `noticePeriodDays`, `workSettings`, `preferredLocations`, `willingToRelocate`, `preferredIndustries`,
`dealBreakers`, `contactNotes`, sent to `PATCH /api/firms/{firm}/candidates/{id}` by the "Additional candidate
details" tab. **Not** the name, email, target role or extra search titles: fixed once the candidate is added (07 Q68,
2026-11-18); the backend refuses a request that sends one (422, extra fields), and a résumé save that sends another
name or email (400). Only the fields sent change; a required one sent as null is a 400, and list items are trimmed, blanks
dropped, repeats removed. After the edit the candidate must still have a place for the job search (the résumé's city
and state, or a preferred location; else 400). Who: `canEditProfile` (the résumé rule). A changed `workAuth` is sent
with `needsSponsorship` and `needsTransfer` worked out by the same rule as the new-candidate flow (`workAuthChange` in
`src/lib/constants/work-auth.ts`); the backend refuses a new `work_auth` without both. The `UPDATE` ledger entry
names only the fields whose value changed (none: no entry); a changed target role keeps the old list in its note.

`CreateCandidate` (`src/lib/schemas/candidate.ts`, Phase B fix PR 1) — the New candidate form (docs/04 §4.2),
sent to `POST /api/candidates`: `fullName`, `primaryRole`, `email`, `phone`, `workAuth`, `needsSponsorship`,
`needsTransfer`, and `assignedUserId` (an active BDE of the firm, or null). Only `candidate.assign` (OWNER,
MANAGER) may name one; a BDE's new candidate is assigned to themself. The candidate starts `ON_BENCH`, so at
the firm's candidate limit the call is refused (A4). An input shape over existing `Candidate` fields: no new
field. Logged as `CREATE` on `candidate`.

`CaptureJob` (`src/lib/schemas/job.ts`): **since job search PR 3 (§6.z)** `{candidateId, sourceUrl, title,
companyName, location, description}`, sent to `POST /api/firms/{firm}/candidates/{candidateId}/job-postings`
(`source: manual`): a captured job is the candidate's, and the backend keeps only these. The same job again for the
candidate is the one they have (`DUPLICATE_JOB` with its id). The rest of this paragraph is the Phase B fix PR 1
shape it replaces: sent to `POST /api/jobs`. The server builds the `Job`: provenance `USER_SUBMITTED` / `USER_SESSION` with the user as
`capturedByUserId`; the company reused by normalised name, else added with nothing known (`clientType`
`UNKNOWN`, no H-1B data, no verification); an hourly range fills `rateMin/Max`, a yearly one
`salaryMin/Max`; "visa sponsorship available" allows every work authorization, otherwise
`USC` and `GC`; skills and required experience become `MANDATORY` requirements (not blockers). The same
canonical URL (no query or fragment, lowercase host, no trailing slash) twice in a firm is refused with
409 `DUPLICATE_JOB` naming the existing job. Logged as `CREATE` on `job`.

## 10. Analytics & ledger

```ts
// src/lib/schemas/analytics.ts

export const FunnelStageSchema = z.object({
  status: ApplicationStatus,
  label: z.string(),
  count: z.number().int(),
  conversionFromPreviousPct: z.number().nullable(),
});

export const BdePerformanceSchema = z.object({
  userId: z.string(),
  userName: z.string(),
  candidatesAssigned: z.number().int(),
  applicationsSubmitted: z.number().int(),
  responses: z.number().int(),
  responseRatePct: z.number(),
  interviews: z.number().int(),
  placements: z.number().int(),
});

export const SourceRoiSchema = z.object({
  sourceId: z.string(),
  sourceLabel: z.string(),
  jobsIngested: z.number().int(),
  applications: z.number().int(),
  responses: z.number().int(),
  responseRatePct: z.number(),
});

export const FirmDashboardSchema = z.object({
  period: z.enum(['7d', '30d', '90d']),
  funnel: z.array(FunnelStageSchema),
  byBde: z.array(BdePerformanceSchema),
  pipelineByStatus: z.array(z.object({
    status: CandidateStatus,
    count: z.number().int(),
  })),
  medianTimeToFirstResponseDays: z.number().nullable(),
  sourceRoi: z.array(SourceRoiSchema),
  activeBdeCount: z.number().int(),
  totalApplicationsInPeriod: z.number().int(),
});

export const BdeDashboardSchema = z.object({
  queueCount: z.number().int(),
  applicationsThisWeek: z.number().int(),
  responsesThisWeek: z.number().int(),
  interviewsScheduled: z.number().int(),
  candidatesAssigned: z.number().int(),
  atRiskCandidateIds: z.array(z.string()),
});

export const LedgerEntrySchema = z.object({
  id: z.string(),
  actorUserId: z.string().nullable(),
  actorType: z.enum(['USER', 'SYSTEM', 'AGENT', 'PLATFORM_ADMIN']),
  actorName: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  entityLabel: z.string(),
  action: z.enum([
    'CREATE','UPDATE','DELETE','STATE_CHANGE',
    'AI_GENERATE','AI_BLOCK','AI_OVERRIDE','EXPORT','LOGIN','ADMIN_ACCESS',
    // + the tenancy actions of §3.1 and 'ASSIGN' (§3.4)
  ]),
  summary: z.string(),
  note: z.string().nullable(),            // the handoff note on an ASSIGN entry; null on every other entry (§3.4)
  modelId: z.string().nullable(),
  promptVersion: z.string().nullable(),
  // No evidenceIds or claimState: the ledger's columns are dropped in migration 0015 (Abdul, 2026-11-06).
  createdAt: z.string().datetime(),
  // Activity logs PRs 3–4 (2026-11-24, issue #154; for Abdul's sign-off). Optional: the Super Admin's audit leaves some out.
  firmId: z.string().nullable(),                         // null only for platform-only events (A13)
  candidateId: z.string().nullable().optional(),        // the candidate the entry is about
  candidateName: z.string().nullable().optional(),      // their name now (07 Q57)
  actorRole: z.enum([...FirmRole.options, 'PLATFORM_ADMIN']).nullable().optional(),  // the role when written
  onBehalfOfUserId: z.string().nullable().optional(),   // the person an AI agent worked for
  onBehalfOfName: z.string().nullable().optional(),
  // Activity logs PR 6 (2026-11-24, issue #154; for Abdul's sign-off): sign-out, failed sign-ins and lockouts.
  // actorType also takes 'UNKNOWN' (a failed sign-in for an email with no account: "Email not shown", nothing typed
  // kept), and action also takes 'LOGOUT', 'SIGN_IN_FAILED' and 'LOCKED_OUT'; the last two are the Super Admin's
  // alone, served to no firm reader.
  attemptCount: z.number().int().optional(),            // tries one failed sign-in row stands for (same IP, 10 s)
  firmName: z.string().nullable().optional(),           // on the Super Admin's log
});
// Activity log PR 9 (2026-12-01; for Abdul's sign-off). No new field: an entry sent from the Chrome extension (it says
// so in the `X-BenchQ-Client: extension` request header) keeps its actor and type, and its actorName carries it:
// "Adnan Shaikh (Extension)" (USER), "AI agent (Adnan Shaikh, Extension)" (AGENT). A tailored résumé's entry is the
// AI agent's for the person who asked: "AI agent (Name)", or "AI agent (Name, Extension)" when started there.

// The Activity screen's side lists (GET /api/firms/{id}/ledger/people, /ledger/candidates, /ledger/days). Counts are
// derived on the server from the rows the reader may see (07 Q52, Q65), never stored.
export const LedgerPersonSchema = z.object({
  userId: z.string(),
  name: z.string(),
  role: FirmRole,
  managerId: z.string().nullable(),
  isFormer: z.boolean(),          // left the firm or the reader's team, and still has rows to show
  actions: z.number().int(),      // their rows in the view, an AI's counted towards the person it worked for
});

export const LedgerPeopleSchema = z.object({
  // What this reader may filter by. 'EXTENSION' (PR 9) is a filter only: `actor_type=EXTENSION` lists the entries whose
  // actorName ends "(Extension)" or ", Extension)", whoever sent them.
  actorTypes: z.array(z.enum(['USER', 'SYSTEM', 'AGENT', 'PLATFORM_ADMIN', 'EXTENSION'])),
  total: z.number().int(),        // rows in the view, whoever is picked
  matching: z.number().int(),     // rows on show, with the person or team picked
  people: z.array(LedgerPersonSchema),
  teamActions: z.record(z.string(), z.number().int()),  // by manager id, counted by the team stamped on each row
});

export const LedgerCandidateSchema = z.object({ id: z.string(), name: z.string() });
// GET …/ledger/candidates: the candidates with a row the reader could read by picking them (07 Q52, Q65).
// GET …/ledger/days: the days ('YYYY-MM-DD') with rows in the view, for the calendar.
// Every read takes `tz` (PR 9): 'ist', the default, or 'firm' (the firm's primary_timezone). It sets where each day
// starts and ends for from_date, to_date, /days and "Today"; the people response's `timezone` names the zone used. The
// Super Admin's reads take it too, and use IST whatever it says unless one firm is on show.

/** Merged activity stream for a candidate. */
export const TimelineEventSchema = z.object({
  id: z.string(),
  kind: z.enum(['STATUS', 'APPLICATION', 'RESUME', 'OUTREACH', 'NOTE', 'RECORD']),
  occurredAt: z.string().datetime(),
  actorName: z.string().nullable(),
  title: z.string(),
  detail: z.string().nullable(),
  linkTo: z.string().nullable(),
});
```

---

## 11. Rules for using these contracts

1. **Infer, never redeclare.** `export type Candidate = z.infer<typeof CandidateSchema>` — never a
   hand-written parallel interface.
2. **Validate at the boundary.** Every adapter response is parsed through its schema. A shape
   mismatch fails loudly in development rather than rendering `undefined` in production.
3. **Derived types are computed, not fetched.** `CandidateStats` and `RecordCompleteness`
   have schemas so they can be typed — but they're produced by pure functions in
   `src/lib/derive/`, which are unit-tested against fixtures.
4. **Denormalised fields are deliberate.** `Match.job`, `Application.companyNameAtApply`,
   (`FollowUpTask.candidateName` was one, until follow-ups were removed) — these exist so list views render without N+1 lookups, and so
   history survives upstream edits.
5. **No claim states (2026-11-05).** Nothing on a candidate, a résumé or an answer is Verified, Unverified or Contradicted.


### Candidate Gmail connection — PR 2 (Samad requested 2026-11-02; Abdul sign-off pending)

Candidate Inbox imports and displays read-only Google mail. Matching and classification belong to PR 3;
automatic application-status changes and Undo belong to PR 4 under the later approved split. A new import has `signal: null`, `impliedStatus: null` and `scheduledFor: null`;
render it as Unclassified, never guess a category. Existing mock signals keep their behavior.
`InboxMessage.sourceAddress?: string` identifies the verified source Google account for retained mail.
`MailboxConnection` adds `status` (CONNECTED / DISCONNECTED / ERROR; default CONNECTED for old fixtures),
`lastSyncError` (nullable, default null), and nullable `lastSyncedAt` (null before the first successful sync).
Disconnect retains messages and their source identity while deleting credentials; read marks are local to BenchQ.
Tokens and OAuth verifiers are encrypted at rest with an environment-owned Fernet key. OAuth state is hashed,
one-use and bound to the initiating user/firm/candidate. Callback checks current authorization before and after
Google exchange. The verified Google address is shown in the Inbox; an active account cannot be replaced without
an explicit disconnect. Account provenance and deduplication are part of PR 2, not deferred until PR 4.
Initial import uses the most recent 3 days; incremental Gmail history polling defaults to 5 minutes and can be
disabled with interval 0. Imported mail is deduplicated by mailbox, source address and provider message ID.
Every human action uses existing candidate.edit and candidate scope; viewers/support cannot write. Scheduled
imports use SYSTEM ledger attribution with candidate_id. Required code-owner contract/auth/schema review remains
pending before merge. No new role rules or live Google secrets are embedded in the UI.


### PR 104 review corrections — revised 2026-11-03

Samad confirmed the implementation decisions during the planning interview. Abdul's newer product replies,
supplied in the chat, approve the classification/UI sequence and gates below. Abdul’s written decision dated 2026-11-03, now accepted by Samad, makes Gmail uniqueness firm-local; the same address may connect across firms. This supersedes earlier global-uniqueness notes.
Abdul’s written 2026-11-03 decision removes read/manual-sync request business-ledger events; is_read remains message state. A separate access-log proposal is deferred. Exact remaining contracts still require code-owner approval. Support
health/counts-only visibility was explicitly approved in Abdul's 2026-11-03 GitHub review.
Nothing here records a GitHub approval. Candidate Gmail defaults off until matching/BDE review, privacy
acceptance and Google verification are ready. Classification disabled means imported mail stays readable,
Unclassified, in the Inbox. PR 104 makes no model requests and changes no application statuses.

OAuth stores a pending encrypted grant, requires the initiating user's current candidate.edit permission
and current candidate scope to confirm, and supports DELETE on the same confirmation URL to cancel.
Expired attempts offer Return to Inbox, which cancels/cleans the attempt; Connect starts a fresh OAuth flow. Cancel/conflict/expired cleanup revokes only if no active grant is
at risk; failures retain the encrypted pending token for scheduled retry. A separate five-minute cleanup job continues even when Inbox polling is disabled; expired unused PKCE verifiers are cleared. Provider identity failures also
retain issued grants for safe cleanup. Google revocation affects an account's whole project grant, so
known-account activation/cleanup uses normalized-account advisory locks across firms. Unknown-identity code
exchanges run concurrently, as do revocations for different known accounts. A two-group advisory barrier
prevents exchange and revocation groups overlapping, so revocation cannot invalidate an unidentified new grant.
Its global entry lock is held only for group admission, never during provider I/O. Account locks precede group
admission, and exchanges leave their group before account cleanup. Group admission has a five-second total
lock-wait budget, then returns a retryable error;
provider calls hold no mailbox row locks. Disconnect invalidates pending confirmations for the revoked grant.

The approved rule is one active candidate per Gmail within a firm. CONNECTED and ERROR reserve that address
only in that firm until disconnect; other firms may connect the same Gmail simultaneously. In-firm conflicts say
“This email is already connected to another candidate.” No cross-firm conflict or existence notice is returned.
Provider grant safety probes/locks remain global internally, without changing tenant read permissions.
Profile/Google addresses may differ. Reassignment preserves the mailbox, jobs, application
statuses and mapped email history, transfers current-candidate access to the new BDE, and blocks subsequent
requests and pending confirmation by the former BDE. Ledger visibility retains Q52: BDEs see entries they
authored and ASSIGN entries for currently handled candidates, not all other actors’ candidate activity. No broad
candidate-ledger permission amendment ships here. Existing backend candidate_id supports scoped filtering; this PR adds no frontend ledger field or access rights.

Durable confirmation evidence is the existing ledger entry: actor_user_id, candidate_id, created_at,
verified Google address and consent notice v1 in its summary. It survives attempt cleanup/reconnection and
email erasure. It is not the temporary OAuth attempt. This retention exception is disclosed in deletion UI.
Platform audit/support responses redact email audit summary/note; Inbox support reads return health/counts
without message rows or mailbox address. Safe diagnostics must not disclose email content.

GET Inbox uses limit (default 200, max 500), optional opaque cursor, next_cursor (nullable) and optional total_count on first-page list reads.
Older-page and selected-body reads skip the count query.
The cursor encodes a timezone-aware received_at and UUID with matching descending-time/ascending-ID ordering.
Malformed cursors fail 400. message_id independently selects exactly one scoped undeleted message with body.
Frontend CandidateInbox adds nextCursor (default null for older fixtures) and optional totalCount.
Infinite-query pages survive ordinary refresh without HTTP requests for previously cached history. When first-page
counts indicate historical backfill or erasure rather than just new head mail, loaded history is refreshed once
and subsequent ordinary polls reuse it. Refresh fetches the
newest page and bridges newly arrived pages to the previous head if necessary, preserving the historical cursor
without skipping a burst of new mail. URL/Zod inbox_pages automatically restores at most three loaded pages;
further history loads explicitly. Selected older bodies remain independently addressable. Lists omit bodies.

DELETE inbox-content accepts optional message_id and disconnect (default false). The app's bulk dialog defaults
Disconnect and delete to true. Owner/Manager deletion erases message content on all served surfaces and fences
in-flight jobs. Stored-only deletion targets content present at server confirmation, permits genuinely new
arrivals afterward, and preserves tombstones/dedup IDs. Disconnect-and-delete stops import first, completes
local erasure even if Google revoke fails, retains encrypted cleanup for scheduled retry, and shows truthful pending/manual fallback instructions. Gmail originals and
application statuses stay unchanged. Minimal source/history IDs and restricted connection attestations remain.
BDEs, Viewers and platform staff cannot erase email. Quarantine and recoverable auto-purge are later PR scope.

Audit policy (Abdul’s written decision, 2026-11-03, accepted by Samad): no read or manual Sync request ledger
entries, including empty requests. is_read remains local message state. Import results, connections,
confirmations and deletion remain business-ledger events. Propose a separate privacy access log in a follow-up;
no access-log table is added here. Existing JobRun metadata stores committed batch counts and appends one
immutable SYSTEM terminal/recovery result per nonempty run; no-change polls produce no result.

Disconnect atomically removes usable mailbox credentials and stores any token in an expired, consumed OAuth
cleanup attempt in the existing encrypted table. Failed/busy revocations remain encrypted for scheduled retry;
they cannot be used to activate a connection or sync mail. Cleanup skips revocation for another CONNECTED/ERROR
mailbox or a newer pending grant, and clears the pending warning after successful cleanup. No new table/column.

Later product direction: PR 3 classification first, PR 4 UI second. External processing stays off for real mail
until retention/logging are verified in writing and consent updated. Automatic updates stay off until PR 4 merges
and Undo works. Other never changes an application; matched Other remains readable, only unmatched Other may
qualify for approved recoverable purging. Failed processing alone never erases mail. The detailed next plan must
include lawful test-data provenance, approved recovery duration, sender authentication/approval contract,
quarantine release and legacy-status mappings. No such table/status migration is introduced by PR 104.
A named Google verification/security-assessment owner and delegated-access policy confirmation remain launch gates.


### PR 3 classification evidence — implementation of issue #110 direction (2026-11-04)

Source: [Abdul’s written approval](https://github.com/AbdulMuqtadir916/BenchQ/issues/110#issuecomment-6624344616).
This records the lean schema/API implementation submitted for code-owner review, not approval of every field name
or activation of external processing/purge/automation. Exact legacy/UI status mapping sign-off remains separate.

- One additive revision 0014 after main revision 0013 (résumé versioning), to be rechecked before publication. No application
  status/history backfill. Reuse existing inbox_messages, application_reviews and job_runs; adapt the local
  email_classifications table to versioned evidence rather than introduce a parallel result table.
- email_classifications: scoped UUID email/application references, nullable application_revision, result_version,
  content_revision, category, finite confidence/probabilities, model/provider/prompt/category identity,
  normalized sender_auth_result, receive_time_verified, reason/outcome and created_at. Unique email/result version;
  database trigger rejects updates and permits deletion only after explicit content tombstoning. No raw prompts,
  bodies or authentication headers. Other is retained hidden/encrypted, not a new application status. **Changed by #127
  (2026-11-07): Other is shown as Irrelevant, not hidden or encrypted; see "PR 4 as built" in §2.1.**
- inbox_messages: classification_state PENDING/PROCESSING/DONE/ERROR/EXCLUDED, attempts/result version,
  content_revision, lease owner/expiry, next retry and safe error; normalized sender verdict UNKNOWN/PASS/FAIL,
  receive-time provenance, hidden_at and other_purge_after. Hidden subject/sender values are encrypted too.
  Explicit deletion/purge clears content and derived results, fences workers and preserves minimal source/provider
  dedup references. Purge is independently gated and requires 30-day retention and evaluated selection.
- application_reviews: nullable application_id/application_revision together for unmatched work, classification_id
  with SET NULL on privacy erasure and a separate classification_version so historical uniqueness survives erasure; preserve legacy linked-review uniqueness/history and unique unmatched-email
  review. Reruns cannot silently overwrite pending/resolved human work. No placeholder applications.
- Reuse JobRun for durable minimal attempt usage and idempotent human command journal; no separate attempt table.
  Unknown provider usage/cost remains UNKNOWN, never zero. Background notifier is bounded, leases fence stale work;
  there are no automatic application-status writes in PR 3.
- ai_config("email_classification") uses candidate_email_llm_* and candidate_email_instructions platform AI settings,
  separate from the legacy global email monitor. No new firm-owned model/prompt controls or preset-admin UI.
- Existing Inbox/read APIs centrally exclude hidden/deleted rows, including selected IDs and read-mark responses.
  Pending/failed rows remain readable, label Not classified, safe error/retry-exhausted metadata. No raw model output
  is returned. Support sees counts/health, never private message content or classifications.
- GET /api/firms/{firm_id}/candidates/{candidate_id}/email-reviews returns scoped pending linked/unmatched review
  IDs, revisions and reasons, UUID after-cursor and bounded limit. Current candidate read access applies.
- PATCH /api/firms/{firm_id}/candidates/{candidate_id}/inbox-messages/{message_id}/review requires application.move
  and current candidate access. Body: review_id, command_id, expected_review_revision, expected_content_revision,
  optional application_id/expected_application_revision, action LINK_ONLY/KEEP_CURRENT/SET_STATUS/DISMISS_NON_APPLICATION,
  optional status/note. Only existing submitted same-candidate apps can be linked. Status writes are explicit human
  commands through the established command service. No AI result can directly execute them.
- POST at the same message prefix /classification/retry (candidate.edit) or /classification/reclassify
  (candidate.assign, scoped Owner/Manager): command_id, expected_content_revision and expected_result_version.
  Retry requires ERROR; reclassification requires visible DONE and an authorized current connected source. Hidden
  Other has no V1 inspection/release endpoint; switching flags OFF never releases hidden mail. Mutations reject
  unknown fields and stale revisions; replay returns without duplicate decisions/audit writes.
- Candidate scope is checked with the central helper; no inline role checks. Missing/out-of-scope records are 404,
  denied actions 403, stale/reused commands 409. Both scopes and synthetic failure/visibility paths are covered by
  the access/F7 inventory. Existing mailbox/deletion/status endpoints and submitted résumé links remain intact.
- All sensitive env switches default false: CANDIDATE_EMAIL_CLASSIFICATION_ENABLED,
  CANDIDATE_EMAIL_REAL_MAIL_APPROVED, CANDIDATE_EMAIL_PURGE_ENABLED, CANDIDATE_EMAIL_PURGE_EVALUATED.
  Purge additionally requires CANDIDATE_EMAIL_PURGE_EVALUATION_CONFIG_ID to match the classified configuration fingerprint.
  Real-mail provider/consent verification, zero-job-related shadow removal and PR 4/Undo activation are independent
  gates. A passing synthetic integration test is not model accuracy or launch approval.

PR 3 routing clarification: below-0.8 Other remains readable in review, consistent with the below-threshold review rule. Confident Other is hidden/encrypted; no classification confidence alone enables purge.


## 12. Error body — PROPOSED 2026-11-20, for Abdul's sign-off

> **Status: proposed; being built.** Uzair's plan in `docs/team/uzair.md`, step 4b: one PR (the backend's shape and
> the frontend's text), which merges only after Abdul signs off this contract and the wording. Until it merges,
> `main` sends `{"detail": …}` and `src/lib/api/http.ts` derives the code from the status.

Every error the backend makes is one RFC 9457 "Problem Details" body, `Content-Type: application/problem+json`:

```json
{ "type": "about:blank", "title": "Conflict", "status": 409,
  "detail": "This résumé is already Base 2.",
  "code": "DUPLICATE_RESUME", "request_id": "…",
  "base_resume_id": "…", "hidden": false }
```

| Member | Type | Rule |
|---|---|---|
| `type` | string | `"about:blank"`. |
| `title` | string | The status's reason phrase (`"Conflict"`). |
| `status` | int | Same as the HTTP status. |
| `detail` | string | Always a string, written for the user. Never library exception text or a stack trace (rule 2). |
| `code` | string | From the registry below. |
| `request_id` | string | Always present; same as the `X-Request-ID` header. |
| `errors` | `{loc, msg, type}[]` | 422 validation only. Never the submitted input (Pydantic's `input`, `ctx`). |
| extensions | any | At the top level, never nested in `detail`: the duplicate résumé's `base_resume_id`, `hidden`. |

`Retry-After` stays a header. Mapped to `ApiError` in `src/lib/api/http.ts`; no snake_case member leaves
`src/lib/api/dto/`.

### 12.1 Codes

**Default, from the status** — every error without a specific code. Existing names kept from `http.ts`
`STATUS_CODES`; new ones marked *new* (today the frontend makes `HTTP_<status>` for them).

| Status | Code | Status | Code |
|---|---|---|---|
| 400 | `BAD_REQUEST` | 415 | `UNSUPPORTED_TYPE` *new* |
| 401 | `UNAUTHENTICATED` | 422 | `VALIDATION_FAILED` |
| 403 | `FORBIDDEN` | 429 | `RATE_LIMITED` |
| 404 | `NOT_FOUND` | 500 | `INTERNAL` *new* |
| 405 | `METHOD_NOT_ALLOWED` *new* | 502 | `UPSTREAM_FAILED` |
| 409 | `CONFLICT` | 503 | `UNAVAILABLE` |
| 410 | `GONE` *new* | 504 | `TIMEOUT` *new* |
| 413 | `TOO_LARGE` *new* | | |

**The registry.** "Text" says whose words the user sees: *frontend* = the frontend's own message, chosen by code
(one map beside `ApiError`); *backend* = the body's `detail`.

| Code | Status | Sent by | Text |
|---|---|---|---|
| `RATE_LIMITED` | 429 | `backend/auth/throttle.py:61` only (sign-in, and the per-user limit via `main.py` `limit_per_user`) | frontend |
| `UNAVAILABLE` | 503 | `backend/statement_timeout.py:67` `busy_response()` only (pool drained, query timed out) | frontend |
| `INTERNAL` | 500 | `main.py` unexpected-error handler and the DataError handler only | frontend + "Reference: …" |
| `VALIDATION_FAILED` | 422 | FastAPI request validation (the `main.py` handler) | backend (§12.2, rule 4) |
| `DAILY_LIMIT` | 429 | `api/routes_applications.py:411` (jobs added today); `api/routes_job_search.py:85` `_too_many`, raised at :113 (jobs saved for a candidate), :116 (searches), :208 (captures) | backend |
| `TAILORINGS_RUNNING` | 429 | `resume_tailor/runs.py:281` (5 running for one BDE) | backend |
| `NOT_CONFIGURED` | 500 / 503 | `api/routes_resume_tailoring.py:55` `_admit` (tailor not set up); `candidates/parse.py:158` `_setup_error` (résumé reader not set up); `auth/password_reset.py:109` (reset links); `api/routes_inbox.py:307` (Gmail connect) and :485 (Gmail confirm, switched off); `api/routes_assistant.py` (the admin assistant not set up) | backend |
| `RESUME_READER_FAILED` | 500 | `candidates/parse.py:217` (the reader didn't answer) | backend |
| `RESUME_READER_TIMEOUT` | 504 | `candidates/parse.py:213` | backend |
| `RESUME_FILE_FAILED` | 503 | `api/routes_candidate_resumes.py` `_not_made` (`GET …/resumes/{resume_id}/file`: a version's PDF or Word file couldn't be made; the extension can try again) | backend |
| `SEARCH_NOT_STARTED` | 503 | `api/routes_job_search.py:160` | backend |
| `MAILBOX_BUSY` | 503 | `inbox/grant_locks.py:39,50` (a Google account's connect or clean-up holds its lock); `Retry-After: 5` | backend |
| `DUPLICATE_RESUME` | 409 | `candidates/versions.py:467`; extensions `base_resume_id`, `hidden` | backend |
| `NOT_READY` | 503 | `backend/health.py` `ready()` only (`GET /ready`: the database doesn't answer, or its schema isn't this code's); `Retry-After: 5`; the body never says why. A deployment's probe reads it, never the website | backend |
| any default code | any | every other `HTTPException` | backend |
| `NETWORK` | 0 | frontend only: `src/lib/api/http.ts:93`, no answer | frontend |
| `SCHEMA_MISMATCH` | any | frontend only: `http.ts:104`, the body fails its Zod schema | frontend |
| `NOT_AVAILABLE` | 501 | frontend only: `src/lib/api/client.ts:26`, no live adapter yet | frontend |
| `DUPLICATE_JOB` | 409 | frontend only: `src/lib/api/jobs.ts:20`, built from a 409 that names the existing job | frontend |

**Exceptions, JobNavigator leftovers no BenchQ screen or the extension calls:** the 11 "already running" trigger 409s
and the Telegram webhook 503 (`main.py:799`), the companies test-scrape 500 (`api/routes_companies.py:670`), the
posting fetch 502s (`api/routes_jobs.py:1199–1206`), "Unsafe URL" (`api/routes_applications.py:1013`), the persona
500s (`api/routes_persona.py:49,62`), Autofill's old routes (`api/routes_autofill.py`: `/api/autofill/config`,
`/answer`, `/answer/stream`), cover letters. Raised errors get the shape from the central handler; hand-built
ones keep the old shape until Abdul's clean-up track, listed in the sweep test.

### 12.2 Rules

1. **No specific code on a 404 or 403, ever.** Every not-found is `NOT_FOUND` with no extension members, so a body
   can't confirm a record exists in another firm (CLAUDE.md, routes and access). Same for `FORBIDDEN`.
2. **`detail` never carries exception text or a setting's name.** Both go to the log. The set-up 500s say what to do
   ("The résumé tailor isn't set up yet. Ask your admin."); the row that isn't set up is logged for the admin
   (`routes_resume_tailoring.py` `_admit`, `candidates/parse.py` `_setup_error`; decided by Uzair 2026-11-20, replacing
   "keep the setting name").
3. **A 422 never echoes input.** `errors` keeps `loc`, `msg`, `type`; nothing else. `loc` may carry a key name the
   sender sent (an unknown field, a typed question's key): that is allowed. A value never is.
4. **The validation 422's `detail` is one actionable sentence:** "BenchQ couldn't take this as it was sent. Refresh
   the page and try again." (confirmed 2026-11-20). The website and the extension show this sentence, not the field
   list; `errors` is for logs and tests. The extension's `failureOf`
   (`extension/src/api.ts:56`) shows a string `detail` and today falls back to this same advice, so it needs no change.
5. **`request_id` is always present** on a backend-made error. The frontend shows "Reference: <request_id>" on an
   unexpected 500 (`INTERNAL`) only; with no id (the Next proxy's own 500, no JSON body) there is no reference line.
6. **`RATE_LIMITED`, `UNAVAILABLE` and `INTERNAL` come only from the senders above.** Any other 429, 503 or 500 has a
   specific code. The route sweep fails a status-default one from any other route (`problem_support.assert_problem`),
   and `test_error_responses_lint.py` fails a hand-built error response outside `backend/problem.py`.
7. **Retries.** Queries never retry a 4xx; network errors and 5xx are retried, waiting what `Retry-After` asks (with
   a ceiling). Mutations are never retried.

**How it's enforced.** The central handlers in `backend/main.py` give every raised error the body; `backend/problem.py`
refuses an unregistered code, and a specific code or extra field on a 403/404, when the error is raised.
`test_error_responses_lint.py` fails a hand-built error response outside `problem.py`. `test_error_detail_lint.py`
fails a `detail` built from a caught exception (`str(e)`, `f"{e}"`, `.args`, `repr`, a traceback) or one with
"please", "Oops" or "!". The route sweep (`test_log_every_route.py` with `problem_support.assert_problem`) checks
every route's error has the shape, a registered code, and a system code only from its named sender.
`test_error_shape.py` covers the cases the sweep doesn't reach. `test_isolation.py` holds out-of-scope records to a
plain `NOT_FOUND`. `test_error_codes_doc.py` fails when §12.1's tables and `backend.problem.CODES` differ (it runs in
CI, which has the whole checkout; the backend container mounts only `backend/`, so locally it skips). On the website,
`src/lib/api/error-display.test.ts` fails a screen that shows a raw `error.message` instead of `describeError`.
Leftovers are listed by file:line in each test, and each list has a stale check.

### 12.3 Writing an error message

For every `detail` the backend writes, and the frontend's own messages.

1. Say what happened, then what to do, in one or two short sentences.
2. Plain words for a BDE at 11pm: no status numbers, setting names, exception text or jargon. An admin's detail goes
   in the log.
3. Give the specifics when they help: the limit, when it resets ("It resets at 6:30 PM IST."), which base.
4. Calm and direct: no "Oops", no "please", no exclamation marks, no blame.
5. Product words spelled one way: "résumé", "BenchQ", "Base 2".
6. Never confirm what the user can't see: every not-found reads the same.

**The frontend's own messages, proposed** (`src/lib/api/error-text.ts`, one map; for Abdul's sign-off). The system
codes read the same on every screen; every other error shows the backend's `detail`.

| Code | Title | When | Message |
|---|---|---|---|
| `UNAVAILABLE` | BenchQ is busy | everywhere (a page's card shows only after its retries ran out) | BenchQ is handling a lot right now. Try again in a few seconds. |
| `RATE_LIMITED` | Too many requests | `Retry-After` present | You've sent a lot of requests in a short time. Try again in 15 minutes. (the real wait, from `Retry-After`) |
| `RATE_LIMITED` | Too many requests | no `Retry-After` | You've sent a lot of requests in a short time. Wait a few minutes, then try again. |
| `RATE_LIMITED` | (the sign-in page's own line) | sign-in (it counts failed passwords) | Too many sign-in attempts. Try again in 15 minutes. (the real wait, from `Retry-After`) |
| `NETWORK` | Can't reach BenchQ | no answer | Check your internet connection, then try again. |
| `INTERNAL` | Something went wrong | with a request id | This one is on our side. Try again; if it keeps happening, send support the reference below. (+ "Reference: <request_id>", with a copy button) |
| `INTERNAL` | Something went wrong | no request id (the Next proxy's own 500) | This one is on our side. Try again; if it keeps happening, tell support. |
| `SCHEMA_MISMATCH` | BenchQ needs a refresh | the answer doesn't match the page | This page is out of date with BenchQ. Refresh the page to continue. |

Every `RATE_LIMITED` sender sends `Retry-After` (`auth/throttle.py` `_refuse_if_over`: sign-in, invite accept, the
password-reset request, the per-user limit), each pinned by a test.

### 12.4 Questions for sign-off (Abdul)

1. This contract: the body, the default codes (the five *new* names) and the registry.
2. The busy code: `UNAVAILABLE` kept for busy (proposed; same pattern as `RATE_LIMITED`, no rename in the frontend),
   with "not configured" and "the search couldn't start" on their own codes. Or a new `BUSY`, leaving `UNAVAILABLE`
   as a plain 503 that shows the backend's text?
3. The groupings: one `DAILY_LIMIT` for the four daily quotas, one `NOT_CONFIGURED` for the set-up errors (500 and
   503), separate `RESUME_READER_FAILED` and `RESUME_READER_TIMEOUT`.
4. The wording of the frontend's own messages (busy, rate-limited, offline, unexpected + reference, data mismatch),
   and the writing rules in §12.3.
5. The JobNavigator leftovers keep the old shape until your clean-up track.
6. Tests in your area that assert the old shape are updated in the step 4b PR (rows in `docs/team/cross-area-changes.md`).
7. "Q2/Q3 of #104" (open in `docs/team/uzair.md` since 2026-11-03): were they settled?

### Extension Autofill routing outcomes

Routing V2 sends screened question and option labels and catalogue descriptions. It canonicalizes recognized generic profile labels before sending them, including contact and location questions. Candidate answer values and answer availability stay in BenchQ. The backend rechecks availability when applying a cached mapping. Standard-only mappings can be reused within the firm. A catalogue containing custom questions is scoped by its résumé-specific keys. Negative results expire sooner than validated matches, and provider failures are excluded from the cache.

The assigned BDE's résumé-scoped `POST …/resumes/{resume_id}/autofill/route` keeps `mode` and the legacy `matches` list. Each `results` item refers to one zero-based request index and reports `status`, `reason`, `retryable`, optional `retry_after_seconds`, and a catalogue `key` only for a match. A `visa-sponsorship` match, in `results` and `matches`, also carries `scope`: `now`, `now_or_future` or `unclear`, the time its question asks about. Only a sponsorship question's own wording is sent for that; the candidate's status and saved answer never leave BenchQ, and the extension decides the answer: about now or in the future, the saved answer; about now, a saved No or an H-1B holder's saved Yes; otherwise the BDE answers (v5, decided 2026-12-08). A batch reports success, partial, no_match, unavailable, failed or off. Privacy exclusions and definitive no-match results are terminal for this page snapshot. Temporarily unavailable fields may be retried by an explicit Autofill press after the stated delay. A partial batch can contain cached matches alongside inference failures. Reasons are fixed codes and never contain provider error text.

**Routing V2 (2026-12-08).** The version read (`GET …/resumes/{resume_id}?autofill=true`) carries `autofill_features`: `routing` and `drafts`, and on a server that has them `routing_version: 2` and `draft_context: true`. An extension that sees `routing_version: 2` sends `version: 2` in the route body (`{fields, version}`, `version` 1 or 2, default 1); without it, it sends no version and keeps V1, so an older extension and a newer server, or the reverse, still fill deterministically. In V2 each match may add `operation` (`identity`: the saved answer itself; `range_match`: the option whose range holds the saved number; or a comparison `gte`, `gt`, `lte`, `lt`, `eq` with a numeric `threshold` and a `unit` of `years`, `months`, `days`, `weeks` or `hours`) and `review: true` for a match the BDE must confirm (a question of the BDE's own): the extension works the answer out from the saved fact and shows a review match as a suggestion, never writing it. The model sees questions and catalogue metadata only, never an answer. `POST …/autofill/draft` takes `{question, application_id?, max_characters?}`: the form's own question (1–300 characters), an untrusted reference to the linked application, which the backend resolves only after checking firm, candidate, résumé version and application scope, and the field's limit. It answers `{draft, status?, evidence?}`: `status` is `drafted`, `insufficient_evidence`, `unavailable`, `failed` or `off`, and `evidence` lists the résumé items the draft cites (`{id, source, text}`). Older extensions' `title` and `company` are accepted and ignored for job context.

### Extension Autofill contextual batch (version 3)

The existing résumé Autofill route accepts version 3 with up to 100 unresolved field descriptors and an optional `application_id`. The server verifies that the application belongs to the candidate and firm and matches the version's posting if it is tailored. It assembles one filtered context from the authorized résumé, saved answers, and distinct professional facts from the corresponding base when applicable. Identity and contact details (names, email, phone, LinkedIn, GitHub, portfolio, street address, ZIP), self-identification and medical answers, criminal history and the floor rate stay within BenchQ; every other saved answer, each with the question it answers, may go with the page's questions, and a question asking for one of those categories is not sent (2026-12-10). The payload puts the instructions and the candidate's facts before the page's questions, so a provider can serve them from its cache, and carries the job only when a question may be drafted. A batch uses one attempt on the configured OpenRouter model. Results use each field's zero-based request index and may include `answer`, `evidence_ids`, and `resolution` (`suggestion` or `draft`). Both types appear for review before any write. Earlier versions keep their existing contracts.
