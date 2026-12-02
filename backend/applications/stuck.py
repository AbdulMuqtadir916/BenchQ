"""Applications stuck in one status (decided 2026-12-01): the dashboards' "N applications in one status 5+ days"
and the Applications list's `?stuck=` filter.

An application is stuck after `days` full days (24 hours each) in the status it is in now, counted from when it
entered that status: its last status change (with a readable time) when that change led to the status it has now,
else when it was applied to. A review confirming the same status is not a change. Saved (not applied to yet),
Offer and Move on (the end of the road) never count.

The website counts the same way from the same history (src/lib/derive/stuck.ts), so the dashboard's count and
the filtered list always agree.
"""
from datetime import timedelta

from sqlalchemy import JSON, DateTime, and_, case, cast, func, literal_column

from backend.applications.tracking import STATUSES
from backend.models.db import Application

DEFAULT_DAYS = 5
NEVER_STUCK = frozenset({"saved", "offer", "move_on"})
STUCK_STATUSES = tuple(sorted(STATUSES - NEVER_STUCK))


# The last actual status change whose time can be read. Same-status review confirmations don't restart the clock.
# A row with an unreadable `at` (old hand-edited history) is skipped, as
# the website's mapper skips it (src/lib/api/dto/applications.ts, toEvents), so one odd row can't break the list and
# both sides count from the same move. `pg_input_is_valid` is Postgres 16, which every environment runs. Anything but
# a JSON array is no history.
_LAST_READABLE_MOVE = literal_column("""(
    SELECT move.value FROM json_array_elements(
        CASE WHEN json_typeof(applications.status_transitions) = 'array' THEN applications.status_transitions
             ELSE '[]'::json END) WITH ORDINALITY AS move(value, position)
    WHERE pg_input_is_valid(move.value ->> 'at', 'timestamptz')
      AND (move.value ->> 'from') IS DISTINCT FROM (move.value ->> 'to')
    ORDER BY move.position DESC LIMIT 1)""", type_=JSON)


def entered_status_at():
    """When the application entered the status it is in now, in SQL (see the module's docstring)."""
    last = _LAST_READABLE_MOVE
    return case((last.op("->>")("to") == Application.status, cast(last.op("->>")("at"), DateTime(timezone=True))),
                else_=Application.applied_at)


def stuck_for(days: int):
    """The SQL filter: in a status that counts, and in it for `days` full days or more."""
    return and_(Application.status.in_(STUCK_STATUSES),
                entered_status_at() <= func.now() - timedelta(days=days))
