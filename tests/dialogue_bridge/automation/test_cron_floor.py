"""The least time between two runs, for a cron rule as for an interval (``utils.cron``).

One file in two services: the copy in ``agents`` must be this one.
"""
from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import ValidationError

from engine.automation.workflow_schedules import desired_schedule
from schema import ScheduledTaskCreate
from utils.cron import cron_gap_minutes

SERVICES = Path(__file__).resolve().parents[3] / "magenticx"


@pytest.mark.parametrize(("expr", "minutes"), [
    ("* * * * *", 1), ("*/5 * * * *", 5), ("*/7 * * * *", 4), ("0,2 8 * * *", 2), ("58,1 * * * *", 3),
    ("58 7,8 * * *", 60), ("0 8 * * 1-5", 60), ("59,0 8 * * *", 59), ("59,0 23,0 * * *", 1), ("@daily", 60),
    ("* * * * * *", 0),
])
def test_the_gap_is_read_from_the_minutes_and_hours(expr, minutes):
    assert cron_gap_minutes(expr) == minutes


def test_a_schedule_and_a_workflow_hold_the_same_floor():
    def schedule(expr: str) -> ScheduledTaskCreate:
        return ScheduledTaskCreate(agentId="a", prompt="x", scheduleKind="cron", cronExpr=expr)

    def workflow(expr: str):
        config = {"schedule_kind": "cron", "schedule_spec": {"cron_expr": expr}, "timezone": "UTC"}
        return desired_schedule({"nodes": [{"id": "start", "kind": "trigger.schedule", "config": config}]})

    assert schedule("*/5 * * * *").cronExpr == workflow("*/5 * * * *").spec["cron_expr"] == "*/5 * * * *"
    with pytest.raises(ValidationError, match="every 5 minutes at most"):
        schedule("*/4 * * * *")
    assert workflow("*/4 * * * *") is None


def test_both_services_have_the_same_file():
    assert (SERVICES / "dialogue_bridge/utils/cron.py").read_bytes() == (SERVICES / "agents/utils/cron.py").read_bytes()
