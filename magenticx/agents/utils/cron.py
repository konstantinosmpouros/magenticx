"""How often a cron rule runs, for the floor every schedule has.

The same file in ``dialogue_bridge`` and ``agents`` (a test keeps the two
alike): the bridge holds the floor for schedules and workflows, the agents
service for a workflow being published and a schedule an agent proposes.
"""
from __future__ import annotations

from itertools import pairwise

# Optional at import, as wherever schedules are read: a bare dev host may lack it.
try:
    from croniter import croniter
except ImportError:
    croniter = None


def cron_gap_minutes(expr: str) -> int:
    """The fewest minutes between two runs of a valid cron rule, 60 when it is an hour or more.

    Read from its minutes and hours alone: a rule with no two runs within the
    hour is never near the floor, whatever its days.
    """
    if croniter is None:
        return 60
    fields = croniter.expand(expr)[0]
    if len(fields) > 5:
        return 0  # a field for seconds (or years): more often than any floor allows
    minutes = sorted(range(60) if fields[0] == ["*"] else fields[0])
    hours = set(range(24) if fields[1] == ["*"] else fields[1])
    gaps = [later - earlier for earlier, later in pairwise(minutes)]
    if any((hour + 1) % 24 in hours for hour in hours):
        gaps.append(60 - minutes[-1] + minutes[0])
    return min(gaps, default=60)


__all__ = ["cron_gap_minutes"]
