"""Card events: one live card in an answer, fed by an agent's own tools (plan 50 §3.8).

An agent command's agent (the Workflow builder and Deep Research; ``/plan``
later) shows its work as a **card** rather than as tool cards: a
stage, a log, a small picture of what it is making, then a tile to open the
result. So does any agent that makes a live page (``harness.tools.live_pages``). Its tools and middleware write a card event to LangGraph's stream
writer as ``{CARD_EVENT_KEY: {"name", "value"}}``; the normalizer
(``custom`` mode) validates it against the model registered for its name and
sends it on as a CUSTOM event. The bridge stores CUSTOM events in the
answer's ``raw_events``, so the card replays on reload with no code of its own.

The tools behind a card are **card tools**: their calls get no tool card in
the timeline (the card speaks for them). Only names registered here are ever
emitted: anything else written under the key is dropped, so a tool cannot
invent an event the UI never agreed to.
"""
from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from typing import Any

from pydantic import BaseModel, ValidationError

from core.logging import get_logger
from harness.agui.events import (
    PAGE_READY_EVENT_TYPE,
    PAGE_STARTED_EVENT_TYPE,
    RESEARCH_PROGRESS_EVENT_TYPE,
    RESEARCH_REPORT_EVENT_TYPE,
    WORKFLOW_BUILD_EVENT_TYPE,
    WORKFLOW_DRAFT_EVENT_TYPE,
    PageReadyEvent,
    PageStartedEvent,
    ResearchProgressEvent,
    ResearchReportEvent,
    WorkflowBuildEvent,
    WorkflowDraftEvent,
)

logger = get_logger(__name__)

#: Key of the payload a card tool writes to the stream writer; the normalizer reads it.
CARD_EVENT_KEY = "mx_card_event"

_CARD_EVENTS: dict[str, type[BaseModel]] = {}
_CARD_TOOLS: set[str] = set()


def register_card_event(name: str, model: type[BaseModel]) -> None:
    """Allow a card event ``name``, validated by ``model``. Raises on a duplicate."""
    if name in _CARD_EVENTS:
        raise ValueError(f"Card event {name!r} is already registered.")
    _CARD_EVENTS[name] = model


def register_card_tools(names: Iterable[str]) -> None:
    """Mark tools as card tools: their calls are shown by their card, not as tool cards."""
    _CARD_TOOLS.update(names)


def is_card_tool(name: str | None) -> bool:
    """Whether a tool's calls are silent in the timeline (its card speaks for it)."""
    return bool(name) and name in _CARD_TOOLS


def card_value(name: str, value: BaseModel | Mapping[str, Any]) -> dict[str, Any] | None:
    """The event's wire value (camelCase, nulls dropped), or ``None`` when ``name``
    is not a card event or the value does not fit its model."""
    model = _CARD_EVENTS.get(name)
    if model is None:
        return None
    try:
        parsed = value if isinstance(value, model) else model.model_validate(value)
    except ValidationError:
        logger.warning("card_event_refused", "A card event did not fit its model", card_event=name)
        return None
    return parsed.model_dump(by_alias=True, exclude_none=True, mode="json")


def write_card_event(writer: Callable[[Any], None] | None, name: str, value: BaseModel | Mapping[str, Any]) -> bool:
    """Write one card event to a stream writer; ``False`` when there is none or it is refused."""
    if writer is None:
        return False
    dumped = card_value(name, value)
    if dumped is None:
        return False
    writer({CARD_EVENT_KEY: {"name": name, "value": dumped}})
    return True


def read_card_event(payload: Any) -> tuple[str, dict[str, Any]] | None:
    """A ``custom`` stream payload as ``(name, value)`` when it is an allowed card event."""
    if not isinstance(payload, Mapping):
        return None
    card = payload.get(CARD_EVENT_KEY)
    if not isinstance(card, Mapping):
        return None
    name, value = card.get("name"), card.get("value")
    if not isinstance(name, str) or not isinstance(value, Mapping):
        return None
    dumped = card_value(name, value)
    return (name, dumped) if dumped is not None else None


register_card_event(WORKFLOW_BUILD_EVENT_TYPE, WorkflowBuildEvent)
register_card_event(WORKFLOW_DRAFT_EVENT_TYPE, WorkflowDraftEvent)
register_card_event(RESEARCH_PROGRESS_EVENT_TYPE, ResearchProgressEvent)
register_card_event(RESEARCH_REPORT_EVENT_TYPE, ResearchReportEvent)
register_card_event(PAGE_STARTED_EVENT_TYPE, PageStartedEvent)
register_card_event(PAGE_READY_EVENT_TYPE, PageReadyEvent)


__all__ = [
    "CARD_EVENT_KEY",
    "card_value",
    "is_card_tool",
    "read_card_event",
    "register_card_event",
    "register_card_tools",
    "write_card_event",
]
