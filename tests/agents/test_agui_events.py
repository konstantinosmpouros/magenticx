"""The AG-UI custom-event payload models: what they dump, their defaults, and what they refuse."""
import pytest
from pydantic import ValidationError


# ----------------------------------------------------------------------
# HITLInterruptEvent
# ----------------------------------------------------------------------
def test_hitl_interrupt_event_full(agents_service):
    ev = agents_service.agui_events
    model = ev.HITLInterruptEvent(
        thread_id="thread-1",
        interrupt={"value": "needs approval"},
        metadata={"source": "node-a"},
    )
    dumped = model.model_dump()
    assert dumped == {
        "thread_id": "thread-1",
        "interrupt": {"value": "needs approval"},
        "metadata": {"source": "node-a"},
    }


def test_hitl_interrupt_event_metadata_defaults_none(agents_service):
    ev = agents_service.agui_events
    model = ev.HITLInterruptEvent(thread_id="t", interrupt="raw-interrupt")
    dumped = model.model_dump()
    assert dumped["thread_id"] == "t"
    assert dumped["interrupt"] == "raw-interrupt"
    assert dumped["metadata"] is None


# ----------------------------------------------------------------------
# PlanItem + PlanSnapshot
# ----------------------------------------------------------------------
def test_plan_item_full(agents_service):
    ev = agents_service.agui_events
    item = ev.PlanItem(content="do thing", status="in_progress", metadata={"x": 1})
    dumped = item.model_dump()
    assert dumped == {
        "content": "do thing",
        "status": "in_progress",
        "metadata": {"x": 1},
    }


@pytest.mark.parametrize("status", ["pending", "in_progress", "completed"])
def test_plan_item_valid_statuses(agents_service, status):
    ev = agents_service.agui_events
    item = ev.PlanItem(content="c", status=status)
    assert item.status == status


def test_plan_item_invalid_status_rejected(agents_service):
    ev = agents_service.agui_events
    with pytest.raises(ValidationError):
        ev.PlanItem(content="c", status="done")


def test_plan_snapshot_full(agents_service):
    ev = agents_service.agui_events
    snapshot = ev.PlanSnapshot(
        items=[
            ev.PlanItem(content="a", status="pending"),
            ev.PlanItem(content="b", status="completed", metadata={"k": "v"}),
        ],
        updated_at=123456,
        metadata={"plan": "main"},
    )
    dumped = snapshot.model_dump()
    assert dumped["updated_at"] == 123456
    assert dumped["metadata"] == {"plan": "main"}
    assert len(dumped["items"]) == 2
    assert dumped["items"][0] == {"content": "a", "status": "pending", "metadata": None}
    assert dumped["items"][1] == {"content": "b", "status": "completed", "metadata": {"k": "v"}}


def test_plan_snapshot_optional_fields_default_none(agents_service):
    ev = agents_service.agui_events
    snapshot = ev.PlanSnapshot(items=[])
    dumped = snapshot.model_dump()
    assert dumped["items"] == []
    assert dumped["updated_at"] is None
    assert dumped["metadata"] is None


# ----------------------------------------------------------------------
# Required fields
# ----------------------------------------------------------------------
@pytest.mark.parametrize(
    "model, kwargs",
    [
        ("HITLInterruptEvent", {"interrupt": "x"}),
        ("HITLInterruptEvent", {"thread_id": "t"}),
        ("PlanItem", {"status": "pending"}),
        ("PlanSnapshot", {}),
    ],
    ids=["interrupt-without-thread_id", "interrupt-without-interrupt", "item-without-content", "snapshot-without-items"],
)
def test_a_missing_required_field_is_refused(agents_service, model, kwargs):
    with pytest.raises(ValidationError):
        getattr(agents_service.agui_events, model)(**kwargs)
