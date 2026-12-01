"""Applications stuck in one status (decided 2026-12-01): the dashboards' "N applications in one status 5+ days"
and the Applications list's `?stuck=` filter.

An application is stuck after `days` full days (24 hours each) in the status it is in now, counted from when it
entered that status: its last status change when that change led to the status it has now, else when it was
applied to. Saved (not applied to yet), Offer and Move on (the end of the road) never count.

The website counts the same way from the same history (src/lib/applications/stuck.ts), so the dashboard's count and
the filtered list always agree.
"""
from datetime import timedelta

from sqlalchemy import DateTime, and_, case, cast, func

from backend.applications.tracking import STATUSES
from backend.models.db import Application

DEFAULT_DAYS = 5
NEVER_STUCK = frozenset({"saved", "offer", "move_on"})
STUCK_STATUSES = tuple(sorted(STATUSES - NEVER_STUCK))


def entered_status_at():
    """When the application entered the status it is in now, in SQL (see the module's docstring). A last move whose
    `at` isn't a timestamp (old hand-edited history) counts as no move, so one odd row can't break the whole list."""
    last = Application.status_transitions.op("->")(-1)
    at = last.op("->>")("at")
    is_time = func.pg_input_is_valid(at, "timestamptz")          # Postgres 16, as every environment runs
    return case((and_(last.op("->>")("to") == Application.status, is_time), cast(at, DateTime(timezone=True))),
                else_=Application.applied_at)


def stuck_for(days: int):
    """The SQL filter: in a status that counts, and in it for `days` full days or more."""
    return and_(Application.status.in_(STUCK_STATUSES),
                entered_status_at() <= func.now() - timedelta(days=days))
