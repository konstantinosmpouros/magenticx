"""The ask bar of a live page in the bridge: a user message about a page on screen.

A user message may carry ``pageAsk`` (schema/conversations/page_ask.py). Like
``canvasEdit`` it is

* **refused where no run starts or no page can be yet** (:func:`refuse_page_ask`):
  the plain message route, and every start that creates its conversation;
* **checked before anything commits** (:func:`check_page_ask`): the version
  must be one of this conversation's, asked of the agents service with the
  user and the conversation, and its folder, number and title are taken from
  there, not from the browser;
* **carried on the run context** (:func:`page_ask_context`), read back from the
  stored message, so a retry asks about the same thing.

A share shows the quote and nothing the viewer does not see (:func:`shared_page_ask`).

Logs never carry a title, a label or any other text of it.
"""
from __future__ import annotations

from typing import Any

from fastapi import HTTPException, status
from pydantic import ValidationError

from core.database import MessageTable
from core.logging import get_logger
from engine.conversations.live_pages.manifest import load_manifest
from schema import MessageIn, PageAskIn, PageAskOut

logger = get_logger(__name__)

_NOT_HERE = "A message about a live page is sent with a run, in the conversation that has the page."
_NOT_FOUND = "That page is not in this conversation."


def refuse_page_ask(message: MessageIn | None) -> None:
    """422 for a message about a page where no run acts on it or the conversation has no page yet."""
    if message is not None and message.pageAsk is not None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=_NOT_HERE)


async def check_page_ask(user_id: str, conversation_id: str, ask: PageAskIn) -> PageAskIn | None:
    """``ask`` with what the stored version says of itself, or None when the conversation has no such version.

    The caller has established that the conversation is the user's. 503 / 502
    when the agents service cannot answer.
    """
    manifest = await load_manifest(user_id, conversation_id, ask.versionId)
    if manifest is None:
        return None
    own = {entry.path for entry in manifest.files}
    logger.info("page_ask_checked", "Checked a message about a live page", conversation_id=conversation_id,
                version=manifest.version, picked=ask.element.kind if ask.element else None)
    return ask.model_copy(update={
        "folder": manifest.folder,
        "version": manifest.version,
        "title": manifest.title[:200],
        # The page said where it is; a file it does not have is no place.
        "file": ask.file if f"output/{manifest.folder}/{ask.file}" in own else None,
    })


async def settle_page_ask(user_id: str, conversation_id: str, message: MessageIn, *, editing: bool) -> MessageIn:
    """``message`` with its ``pageAsk`` checked, as it may be stored. 404 when the page is not here.

    An edit keeps the new words without it instead: when the page is no longer
    in the conversation, the message could otherwise never be edited.
    """
    if message.pageAsk is None:
        return message
    checked = await check_page_ask(user_id, conversation_id, message.pageAsk)
    if checked is None and not editing:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=_NOT_FOUND)
    return message.model_copy(update={"pageAsk": checked})


def _stored(message: MessageTable | None) -> PageAskOut | None:
    """The stored value, or None when there is none or it no longer fits."""
    stored = getattr(message, "page_ask", None)
    if not isinstance(stored, dict) or not stored:
        return None
    try:
        return PageAskOut.model_validate(stored)
    except ValidationError:
        logger.warning("page_ask_unreadable", "Dropped an unreadable stored message about a live page")
        return None


def page_ask_context(user_message: MessageTable | None) -> dict[str, Any]:
    """The run context's ``page_ask`` entry for the turn ``user_message`` starts, or ``{}``.

    snake_case like the rest of the run context. Without one there is no key at
    all, so an ordinary run sends the config it always did.
    """
    ask = _stored(user_message)
    if ask is None:
        return {}
    return {"page_ask": {
        "version_id": ask.versionId, "folder": ask.folder, "version": ask.version, "title": ask.title,
        "file": ask.file, "section": ask.section, "in_view": ask.inView,
        "element": ask.element.model_dump() if ask.element else None,
    }}


def shared_page_ask(message: MessageTable) -> dict[str, Any] | None:
    """What a share holds of it: the quote over the words, and nothing else of the page.

    The viewer cannot open the page, so neither its markup nor the headings
    that were on the owner's screen go along.
    """
    ask = _stored(message)
    if ask is None:
        return None
    element = ask.element
    return {
        "versionId": ask.versionId, "folder": ask.folder, "version": ask.version, "title": ask.title,
        "section": ask.section if element else None,
        "element": {"kind": element.kind, "label": element.label} if element else None,
    }


__all__ = ["check_page_ask", "page_ask_context", "refuse_page_ask", "settle_page_ask", "shared_page_ask"]
