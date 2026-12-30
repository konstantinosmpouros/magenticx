"""What an agent may see of a user's setup (``engine/account/setup_overview.py``).

Pinned: only this user's things; a connector's one state in words; the workflows
missing does not cost the rest; nothing secret or personal in the answer.
"""
from __future__ import annotations

from datetime import datetime, timezone

import pytest
from fastapi import HTTPException

import engine.account.setup_overview as overview
from core.database import McpCatalogueEntryTable, ScheduledTaskTable, UserMcpServerTable, UserTable
from schema import McpServerOut


@pytest.fixture(autouse=True)
def _agents_service_down(monkeypatch):
    async def unavailable(_user_id):
        raise HTTPException(status_code=503, detail="down")

    monkeypatch.setattr(overview, "list_workflows", unavailable)


async def test_it_is_this_users_and_a_missing_part_is_said(session_factory, seeded_user, seeded_agent):
    async with session_factory() as s:
        other = UserTable(id="other", username="other", email="other@example.com")
        s.add(other)
        await s.flush()
        for user_id, title in ((seeded_user.id, "News"), ("other", "Not yours")):
            s.add(ScheduledTaskTable(
                user_id=user_id, agent_id=seeded_agent.id, agent_name=seeded_agent.name, title=title,
                prompt="Read my private mail", schedule_kind="cron", schedule_spec={"cron_expr": "0 8 * * *"},
                timezone="Europe/Athens", status="active",
                next_run_at=datetime(2027, 1, 8, 6, tzinfo=timezone.utc).replace(tzinfo=None),
            ))
        await s.commit()
        out = await overview.setup_for_agent(s, seeded_user.id)
    assert [(row.name, row.when) for row in out.schedules] == [("News", "cron 0 8 * * * (Europe/Athens)")]
    assert out.workflows is None
    assert "private mail" not in out.model_dump_json() and "example.com" not in out.model_dump_json()


async def test_a_connector_is_named_with_its_state_and_leaves_the_ones_to_add(session_factory, seeded_user):
    async with session_factory() as s:
        for entry_id, name in (("notion", "Notion"), ("linear", "Linear")):
            s.add(McpCatalogueEntryTable(id=entry_id, kind="vendor_remote", display_name=name, description=name,
                                         url=f"https://{entry_id}.example.com/mcp", auth_type="none", oauth=None,
                                         tools_hint=["x"], web_search=False))
        await s.flush()
        s.add(UserMcpServerTable(user_id=seeded_user.id, server_id="notion", catalogue_id="notion",
                                 display_name="Notion", url="https://notion.example.com/mcp", auth_type="none",
                                 enabled=False))
        await s.commit()
        out = await overview.setup_for_agent(s, seeded_user.id)
    assert [(row.id, row.name, row.state) for row in out.connectors] == [("notion", "Notion", "off")]
    assert [row.id for row in out.connectors_to_add] == ["linear"]
    assert "https://" not in out.model_dump_json()


@pytest.mark.parametrize(("kind", "spec", "words"), [
    ("interval", {"interval_seconds": 5400}, "every 1:30:00 (h:mm:ss)"),
    ("cron", {"cron_expr": "0 8 * * 1"}, "cron 0 8 * * 1 (Europe/Athens)"),
    ("once", {"run_at": "2027-01-08T08:00:00"}, "once, 2027-01-08T08:00:00 (Europe/Athens)"),
    ("cron", None, "cron None (Europe/Athens)"),
])
def test_a_rule_in_words(kind, spec, words):
    assert overview.when_in_words(kind, spec, "Europe/Athens") == words
