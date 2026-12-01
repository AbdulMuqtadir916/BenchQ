"""A firm's activity log: who did what in the firm, newest first (docs/integration/01-ledger.md, 07-auth §4 track 01).

Failed sign-ins and lockouts are the Super Admin's alone: `_visible` leaves them out for everyone here, a support view
included. The path stays `/ledger`; the rows are in `activity_logs`. The path names the firm, `reader_firm_id` says which firm the
caller may read, `scoped()` adds the filter, and `_limit_to_reader` applies the role. Another firm's log is 404, the
same as a missing firm (principle 4). Platform-only events (`firm_id` null) are the Super Admin's, in `/api/admin/audit`.

History follows the stamps on each entry, not today's assignments: what a BDE or manager did stays theirs after they
move. OWNER, VIEWER and a support view read the whole firm. A MANAGER reads their team's actions, a BDE their own and
their AI agents'. Each also sees the assignments on their side, and, once a candidate is picked, everything on it from
while it was theirs.

Days are in the time zone the reader chose (`tz`): IST, the default, or the firm's own (`firms.primary_timezone`)
(decided 2026-12-01). `cursor` pages by the last row seen, so a row added meanwhile never repeats or skips one.
"""
from collections import Counter
from datetime import date, datetime, time, timedelta, timezone
import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import DateTime, String, and_, cast, func, literal, or_
from sqlalchemy.orm import Session as DbSession

from backend.api.routes_auth import current_principal
from backend.auth import support
from backend.auth.ledger import extension_actor
from backend.auth.scoping import own_scope, reader_firm_id, scoped, team_scope
from backend.auth.serialize import _RESTRICTED, EPOCH, ledger_entry_json
from backend.auth.sessions import Principal
from backend.candidates import profile
from backend.models.candidates import Candidate
from backend.models.db import get_db
from backend.models.tenancy import LEDGER_ACTOR_TYPES, SUPER_ADMIN_ONLY_ACTIONS, ActivityEntry, Firm, User

router = APIRouter(prefix="/firms/{firm_id}", tags=["ledger"])

# What a support view reads replaced (serialize._RESTRICTED), so it can't search for it either.
RESTRICTED_SUMMARIES = tuple(_RESTRICTED)
RESTRICTED_LABELS = tuple(entity_type for entity_type, (label, _) in _RESTRICTED.items() if label is not None)
IST = "Asia/Kolkata"
# The actor filter's extra choice: every entry sent from the extension, whoever sent it (ledger.EXTENSION_SUFFIX).
EXTENSION = "EXTENSION"


class Filters:
    """The filters every log read shares, all optional, combined with AND."""

    def __init__(self, entity_type: str | None = Query(None, max_length=64),
                 entity_id: str | None = Query(None, max_length=128), action: str | None = Query(None, max_length=32),
                 candidate_id: uuid.UUID | None = None, actor_id: uuid.UUID | None = None,
                 team_id: uuid.UUID | None = None, actor_type: str | None = Query(None, max_length=32),
                 from_date: date | None = None, to_date: date | None = None,
                 q: str | None = Query(None, min_length=1, max_length=100),
                 tz: str = Query("ist", pattern="^(ist|firm)$")):
        self.entity_type, self.entity_id, self.action = entity_type, entity_id, action
        self.candidate_id, self.actor_id, self.team_id, self.actor_type = candidate_id, actor_id, team_id, actor_type
        self.from_date, self.to_date, self.q, self.tz = from_date, to_date, q, tz

    def zone(self, firm_zone: str | None) -> str:
        """Where the reader's days start and end: IST, or the firm's own time zone when they chose it and there is one
        firm on show."""
        return firm_zone if self.tz == "firm" and firm_zone else IST

    def apply(self, entries, zone: str, *, hide_email: bool, person: bool = True, candidate: bool = True):
        """`person=False` leaves out who was picked, for the counts beside them; `candidate=False` the candidate, for
        the list to pick one from."""
        actor_type = None if self.actor_type == EXTENSION else self.actor_type
        for column, value in ((ActivityEntry.entity_type, self.entity_type), (ActivityEntry.entity_id, self.entity_id),
                              (ActivityEntry.action, self.action), (ActivityEntry.actor_type, actor_type)):
            if value is not None:
                entries = entries.filter(column == value)
        if self.actor_type == EXTENSION:
            entries = entries.filter(extension_actor(ActivityEntry.actor_name))
        if candidate and self.candidate_id is not None:
            entries = entries.filter(ActivityEntry.candidate_id == self.candidate_id)
        if person and self.actor_id is not None:
            entries = entries.filter(or_(ActivityEntry.actor_user_id == self.actor_id,
                                         ActivityEntry.on_behalf_of_user_id == self.actor_id))
        if person and self.team_id is not None:
            entries = entries.filter(ActivityEntry.team_manager_id == self.team_id)
        if self.from_date is not None:
            entries = entries.filter(ActivityEntry.created_at >= _start_of(self.from_date, zone))
        if self.to_date is not None:
            entries = entries.filter(ActivityEntry.created_at < _start_of(self.to_date + timedelta(days=1), zone))
        if self.q is not None:
            summary = ActivityEntry.summary.icontains(self.q, autoescape=True)
            label = ActivityEntry.entity_label.icontains(self.q, autoescape=True)
            if hide_email:      # what the support view can't read, it can't search for either (serialize._RESTRICTED)
                summary = and_(ActivityEntry.entity_type.notin_(RESTRICTED_SUMMARIES), summary)
                label = and_(ActivityEntry.entity_type.notin_(RESTRICTED_LABELS), label)
            entries = entries.filter(or_(summary, ActivityEntry.actor_name.icontains(self.q, autoescape=True), label))
        return entries


def _start_of(day: date, zone: str):
    """The moment a day starts in `zone`."""
    return func.timezone(zone, literal(datetime.combine(day, time.min), DateTime()))


def _limit_to_reader(entries, db: DbSession, principal: Principal, firm_id: uuid.UUID, *, picked: bool):
    """What the role may read (07 Q52, Q65). `picked`: a candidate is chosen, so the rows on it from while it was
    theirs count too."""
    bde, manager = own_scope(principal), team_scope(principal)
    if bde is not None:
        me, side, then = bde, "bde_id", ActivityEntry.candidate_bde_id
        by_them = or_(ActivityEntry.actor_user_id == bde, ActivityEntry.on_behalf_of_user_id == bde)
        now = Candidate.bde_id == bde
    elif manager is not None:
        me, side, then = manager, "manager_id", ActivityEntry.candidate_manager_id
        by_them = or_(ActivityEntry.actor_user_id == manager, ActivityEntry.team_manager_id == manager)
        now = Candidate.manager_id == manager
    else:
        return entries
    theirs_now = scoped(db, Candidate, firm_id, cast(Candidate.id, String)).filter(now).scalar_subquery()
    # An assignment is seen by both sides: whoever got the candidate, and whoever it came from.
    assignment = and_(ActivityEntry.action == "ASSIGN", ActivityEntry.entity_type == "candidate",
                      or_(then == me, ActivityEntry.changes[(side, "before")].astext == str(me),
                          ActivityEntry.entity_id.in_(theirs_now)))
    return entries.filter(or_(by_them, assignment, *([then == me] if picked else [])))


def _visible(db: DbSession, principal: Principal, firm_id: uuid.UUID, filters: Filters, *, person: bool = True,
             candidate: bool = True, any_candidate: bool = False):
    """`any_candidate`: read as if each candidate were picked (the picker's own list), without filtering to one."""
    picked = any_candidate or (candidate and filters.candidate_id is not None)
    firm_rows = scoped(db, ActivityEntry, firm_id).filter(ActivityEntry.action.notin_(SUPER_ADMIN_ONLY_ACTIONS))
    entries = _limit_to_reader(firm_rows, db, principal, firm_id, picked=picked)
    zone = filters.zone(db.get(Firm, firm_id).primary_timezone)
    return filters.apply(entries, zone, hide_email=principal.support_view_id is not None, person=person,
                         candidate=candidate)


def _after_cursor(entries, cursor: str):
    """The rows after the one `cursor` names (`<microseconds since 1970>_<id>`, as each row carries it), in the
    list's order: older first, and among rows at the same moment, the higher id."""
    try:
        micros, row_id = cursor.split("_", 1)
        at, row_id = EPOCH + timedelta(microseconds=int(micros)), uuid.UUID(row_id)
    except (ValueError, OverflowError):
        raise HTTPException(status_code=400, detail="That page marker isn't valid.")
    return entries.filter(or_(ActivityEntry.created_at < at, and_(ActivityEntry.created_at == at, ActivityEntry.id > row_id)))


SORTS = {"when": ActivityEntry.created_at, "actor": ActivityEntry.actor_name, "action": ActivityEntry.action}


@router.get("/ledger", summary="The firm's activity log, newest first, limited by role")
def list_ledger(firm_id: uuid.UUID, limit: int = Query(50, ge=1, le=500), offset: int = Query(0, ge=0),
                cursor: str | None = Query(None, max_length=128), sort: str = Query("when", pattern="^(when|actor|action)$"),
                direction: str = Query("desc", alias="dir", pattern="^(asc|desc)$"), filters: Filters = Depends(),
                cursor_at: datetime | None = None, cursor_id: uuid.UUID | None = None,
                principal: Principal = Depends(current_principal), my_firm: uuid.UUID = Depends(reader_firm_id),
                db: DbSession = Depends(get_db)):
    if firm_id != my_firm:
        raise HTTPException(status_code=404, detail="Not found.")
    if (cursor_at is None) != (cursor_id is None) or (cursor_at is not None and cursor_at.utcoffset() is None):
        raise HTTPException(status_code=422, detail="Supply both cursor fields, with a timezone.")
    if (cursor is not None or cursor_at is not None) and (sort != "when" or direction != "desc"):
        # A marker says "the rows after this one, newest first". Under another order the next page would skip and
        # repeat rows, so page a sorted list by `offset`.
        raise HTTPException(status_code=422, detail="A page marker only works newest first; page a sorted list by offset.")
    support.settle_expired(db)      # a support view that ran out shows its end here, dated at its expiry
    db.commit()
    entries = _visible(db, principal, my_firm, filters)
    if cursor is not None:
        entries = _after_cursor(entries, cursor)
    if cursor_at is not None:
        # The same marker as two fields (the whole-ledger paging on main, BUG-022): the rows after that one, in
        # this order. Both or neither, with a timezone (checked above).
        entries = entries.filter(or_(ActivityEntry.created_at < cursor_at,
                                     and_(ActivityEntry.created_at == cursor_at, ActivityEntry.id > cursor_id)))
    column = SORTS[sort]
    # Then newest first; rows at the same moment by id, lowest first, as on main (the page markers depend on it).
    entries = entries.order_by(column.asc() if direction == "asc" else column.desc(), ActivityEntry.created_at.desc(),
                               ActivityEntry.id).offset(offset).limit(limit).all()
    # The log keeps the candidate's id; the name shown is the one they have now, from their résumé (07 Q57).
    ids = {entry.candidate_id for entry in entries if entry.candidate_id is not None}
    named = scoped(db, Candidate, my_firm).filter(Candidate.id.in_(ids)).all()
    profile.prime(db, my_firm, named)
    names = {candidate.id: candidate.full_name for candidate in named}
    people = dict(db.query(User.id, User.name).filter(
        User.id.in_({e.on_behalf_of_user_id for e in entries if e.on_behalf_of_user_id is not None})).all())
    return [ledger_entry_json(e, hide_email=principal.support_view_id is not None, candidate_name=names.get(e.candidate_id),
                              person_name=people.get(e.on_behalf_of_user_id)) for e in entries]


@router.get("/ledger/people", summary="Who the reader can see in the log, with each person's action count")
def ledger_people(firm_id: uuid.UUID, filters: Filters = Depends(), principal: Principal = Depends(current_principal),
                  my_firm: uuid.UUID = Depends(reader_firm_id), db: DbSession = Depends(get_db)):
    """Counts follow the other filters but not who is picked, so the list doesn't shrink as someone is chosen. An AI's
    action counts towards the person it worked for. A former member appears only if they have rows to show."""
    if firm_id != my_firm:
        raise HTTPException(status_code=404, detail="Not found.")
    entries = _visible(db, principal, my_firm, filters, person=False)
    bde, manager = own_scope(principal), team_scope(principal)
    picked = filters.actor_id if filters.actor_id is not None and _has_history(db, principal, my_firm, filters.actor_id) else None
    types = [] if bde is not None else [t for t in LEDGER_ACTOR_TYPES if manager is None or t in ("USER", "AGENT")]
    types.append(EXTENSION)          # everyone, a BDE included: what they did in the extension (PR 9 review)
    zone = filters.zone(db.get(Firm, my_firm).primary_timezone)
    return {"timezone": zone, "actor_types": types, "total": entries.count(),
            "matching": _visible(db, principal, my_firm, filters).count(),
            "people": people_in_view(db, my_firm, entries, bde=bde, manager=manager, picked=picked),
            "team_actions": team_counts(entries)}


def people_in_view(db: DbSession, firm_id: uuid.UUID, entries, *, bde: uuid.UUID | None = None,
                   manager: uuid.UUID | None = None, picked: uuid.UUID | None = None) -> list[dict]:
    """The firm's people a reader sees, counting `entries` towards each. `picked`, a former member the reader picked and
    can see history of, stays in the list even when `entries` has none of their rows."""
    counts = Counter()
    for column in (ActivityEntry.actor_user_id, ActivityEntry.on_behalf_of_user_id):
        counts.update(dict(entries.filter(column.isnot(None)).with_entities(column, func.count()).group_by(column).all()))
    people = []
    for user in scoped(db, User, firm_id).order_by(User.name, User.id):
        if bde is not None and user.id != bde:
            continue
        in_view = user.is_active and (manager is None or manager in (user.id, user.manager_id))
        # A manager also reads the assignments others made; that doesn't make the owner a member of their team.
        # A former member someone picked stays while their history is visible, even when the filters find none of it.
        was_member = (counts[user.id] > 0 or user.id == picked) and (manager is None or user.role == "BDE")
        if in_view or was_member:
            people.append({"user_id": str(user.id), "name": user.name, "role": user.role,
                           "manager_id": str(user.manager_id) if user.manager_id else None,
                           "is_former": not in_view, "actions": counts[user.id]})
    return people


def team_counts(entries) -> list[dict]:
    """Each team's rows as the team view filters them: by the team stamped on the row when it was written, so work a
    BDE did under an earlier manager stays that manager's (issue #156)."""
    teams = (entries.filter(ActivityEntry.team_manager_id.isnot(None))
             .with_entities(ActivityEntry.team_manager_id, func.count()).group_by(ActivityEntry.team_manager_id).all())
    return [{"manager_id": str(team), "actions": count} for team, count in sorted(teams, key=str)]


@router.get("/ledger/days", summary="The days with activity the reader can see, in the chosen time zone")
def ledger_days(firm_id: uuid.UUID, filters: Filters = Depends(), principal: Principal = Depends(current_principal),
                my_firm: uuid.UUID = Depends(reader_firm_id), db: DbSession = Depends(get_db)):
    """For the calendar's dots: `from_date` and `to_date` name the month on show."""
    if firm_id != my_firm:
        raise HTTPException(status_code=404, detail="Not found.")
    zone = filters.zone(db.get(Firm, my_firm).primary_timezone)
    day = func.to_char(func.timezone(zone, ActivityEntry.created_at), "YYYY-MM-DD")
    return sorted(row[0] for row in _visible(db, principal, my_firm, filters).with_entities(day).distinct())


def _has_history(db: DbSession, principal: Principal, firm_id: uuid.UUID, user_id: uuid.UUID) -> bool:
    """Whether the reader can see any row by `user_id` (or by an AI working for them), whatever the filters."""
    entries = _limit_to_reader(scoped(db, ActivityEntry, firm_id), db, principal, firm_id, picked=False)
    return entries.filter(or_(ActivityEntry.actor_user_id == user_id, ActivityEntry.on_behalf_of_user_id == user_id)) \
        .with_entities(ActivityEntry.id).first() is not None


@router.get("/ledger/candidates", summary="The candidates the reader can pick in the log")
def ledger_candidates(firm_id: uuid.UUID, filters: Filters = Depends(),
                      principal: Principal = Depends(current_principal), my_firm: uuid.UUID = Depends(reader_firm_id),
                      db: DbSession = Depends(get_db)):
    """The candidates with a row the reader can see once that candidate is picked (their history from while it was
    theirs included), narrowed by the other filters. The candidate already picked doesn't narrow its own list."""
    if firm_id != my_firm:
        raise HTTPException(status_code=404, detail="Not found.")
    entries = _visible(db, principal, my_firm, filters, candidate=False, any_candidate=True)
    ids = entries.filter(ActivityEntry.candidate_id.isnot(None)).with_entities(ActivityEntry.candidate_id).distinct()
    rows = scoped(db, Candidate, my_firm).filter(Candidate.id.in_(ids.scalar_subquery())).all()
    profile.prime(db, my_firm, rows)
    return candidate_options(rows)


def candidate_options(candidates) -> list[dict]:
    """Candidates by name: the name is the résumé's (07 Q57), so it is sorted here, not in the query."""
    named = sorted(((candidate.full_name, str(candidate.id)) for candidate in candidates), key=lambda row: (row[0].lower(), row[1]))
    return [{"id": candidate_id, "name": name} for name, candidate_id in named]
