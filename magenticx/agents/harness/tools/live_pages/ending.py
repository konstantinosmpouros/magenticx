"""The end of a run: a page that changed is presented, whether or not the agent did it.

The user has a page; any change of its files must reach them as its next
version. ``present_page`` is the agent's own way, and when it was the last
thing to happen to the page there is nothing left here: the folder is exactly
what its latest version names. Otherwise the page goes the same way the tool
takes (:mod:`.storing`), under the title it has. One that would not work is not
shown; the agent is given the list, once, and may go on.

Looked at is a page this run wrote to, and one whose card is still being built.
A page that never had a version is among them only if ``start_page`` opened it.
"""
from __future__ import annotations

import asyncio
import uuid
from collections.abc import Callable, Sequence
from typing import Any

import psycopg

from core.logging import get_logger
from harness.agui.cards import write_card_event
from harness.agui.events import PAGE_READY_EVENT_TYPE
from harness.conversation_files import ConversationFiles, InputsUnavailable, PageVersionStore
from harness.conversation_files.pages import PageVersion
from harness.tools.live_pages.check import MAX_PROBLEMS, check_page
from harness.tools.live_pages.storing import is_text, page_files, ready_event, store_page

logger = get_logger(__name__)


def problem_list(problems: Sequence[str]) -> str:
    """What to fix, one line each, cut to a length the agent can work through."""
    shown = list(problems[:MAX_PROBLEMS])
    if len(problems) > MAX_PROBLEMS:
        shown.append(f"…and {len(problems) - MAX_PROBLEMS} more like these.")
    return "\n".join(f"- {problem}" for problem in shown)


async def _named_before(files: ConversationFiles, pages: PageVersionStore, latest: PageVersion | None) -> list[str]:
    """The uploads the agent once named for the page because its text does not (a spreadsheet, say).

    Nobody names them now, so they are what the last version uses beyond what
    its own text points to. One that was deleted since is left out.
    """
    if latest is None or not latest.inputs:
        return []
    uploads = await files.inputs.files()
    texts: dict[str, str] = {}
    for entry in filter(is_text, latest.files):
        data = await pages.read_file(files.user_id, files.conversation_id, uuid.UUID(latest.id), entry.sha256)
        if data is not None:
            texts[entry.path] = data.decode("utf-8-sig", errors="replace")
    found = await asyncio.to_thread(check_page, latest.folder, latest.files, texts, uploads)
    pointed_to = {entry.name for entry in found.inputs}
    return [entry.name for entry in latest.inputs if entry.name in uploads and entry.name not in pointed_to]


async def _finish_page(files: ConversationFiles, pages: PageVersionStore, folder: str,
                       writer: Callable[[Any], None] | None, *, may_ask: bool) -> str | None:
    """Show one page as it is now, or return what the agent should be told about it."""
    cards = files.page_cards
    now = await page_files(files, folder)
    if not now:
        return None  # a card opened and nothing written: its answer ends, and the card says so
    latest = await pages.latest(files.user_id, files.conversation_id, folder)
    found: PageVersion | list[str]
    if latest is not None and list(latest.files) == now:
        if folder not in cards.building:
            return None  # presented after its last change
        found = latest  # announced, then refused or undone: the card shows the page as it was
    else:
        title = cards.building.get(folder) or (latest.title if latest else folder)
        found = await store_page(files, pages, folder, title, await _named_before(files, pages, latest))
    if isinstance(found, PageVersion):
        if cards.finish(folder, found.title, found.id):
            write_card_event(writer, PAGE_READY_EVENT_TYPE, ready_event(found))
        logger.info("live_page_shown_at_end", "Showed a live page the run changed and did not present",
                    agent_slug=files.agent_slug, conversation_id=files.conversation_id, version=found.version,
                    unchanged=found is latest)
        return None
    logger.info("live_page_not_shown_at_end", "A live page the run changed has things to fix",
                agent_slug=files.agent_slug, conversation_id=files.conversation_id, problems=len(found))
    if not (may_ask and cards.tell(folder)):
        return None
    return f"/conversation/output/{folder}/\n{problem_list(found)}"


async def finish_pages(files: ConversationFiles, writer: Callable[[Any], None] | None, *,
                       others_working: bool) -> str | None:
    """Present what this run changed and did not present; returns a note for the agent when one cannot be shown.

    ``others_working``: sub-agents still run. A page only they write to is left
    alone, as it is not finished, and nothing is asked about any.
    """
    cards = files.page_cards
    if not cards.titles and not cards.building:
        return None  # no page here: nothing to look up
    pages = files.store.sibling(PageVersionStore)
    notes: list[str] = []
    try:
        written = (await pages.folders_written_by(files.user_id, files.conversation_id, files.run_id)
                   if files.run_id else set())
        waiting = set() if others_working else set(cards.building)
        for folder in sorted((written & (cards.titles.keys() | cards.building.keys())) | waiting):
            note = await _finish_page(files, pages, folder, writer, may_ask=not others_working)
            if note:
                notes.append(note)
    except (psycopg.Error, InputsUnavailable) as exc:
        logger.warning("live_pages_end_failed", "Could not show the live pages a run changed",
                       error_type=type(exc).__name__)
    if not notes:
        return None
    return ("[From the platform, not from the user, who does not see it] A live page you changed is not shown yet, "
            "because of this:\n" + "\n".join(notes) + "\nFix it. It is then shown by itself when you finish; do not "
            "repeat what you already told the user.")


__all__ = ["finish_pages", "problem_list"]
