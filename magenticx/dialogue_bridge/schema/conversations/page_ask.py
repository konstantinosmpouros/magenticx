"""The ask bar of a live page: which page, and what of it, a user message is about.

The bar under an open page sends an ordinary user message whose ``content`` is
the user's words, plus ``pageAsk``: the version on screen, where in it the user
was, and the element they picked, if any. A user-only field like
``canvasEdit``: stored on the message row (``messages.page_ask``), returned on
reads, and carried to the agents service for that turn only.

``folder``, ``version`` and ``title`` are taken from the stored version before
anything is kept (``engine/conversations/live_pages/ask.py``). The rest was
said by a script in the page, where the agent's own code runs too, so it is
bounded here and is only ever data: for the chat a quote, for the model text
between markers.
"""
import re
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

PageElementKind = Literal["button", "link", "image", "icon", "chart", "field", "heading", "text", "table", "list",
                          "section", "other"]

PAGE_ASK_HEADINGS_MAX = 6
#: The secret part of an open page's address. The page's script takes it out;
#: a page can post the same message by itself, and then nobody did.
_LIVE_ADDRESS = re.compile(r"(/pages/live/)[^/\s\"'<>]+")


def _page_text(value: str) -> str:
    """Refuse a NUL, which Postgres cannot hold; take out the token of an open page."""
    if "\x00" in value:
        raise ValueError("The text holds a NUL character.")
    return _LIVE_ADDRESS.sub(r"\1…", value)


def _text(most: int):
    return Annotated[str, Field(max_length=most), AfterValidator(_page_text)]


class _PageElement(BaseModel):
    """The picked element. ``label`` is never what the user typed into a field."""

    kind: PageElementKind
    label: _text(200) | None = None
    path: _text(400)
    html: _text(400)


class _PageAsk(BaseModel):
    """The fields, in the camelCase of the rest of ``MessageIn``."""

    versionId: str = Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
    folder: _text(200)
    version: int = Field(ge=1)
    title: _text(200)
    file: _text(300) | None = None
    section: _text(200) | None = None
    inView: list[_text(120)] = Field(default_factory=list, max_length=PAGE_ASK_HEADINGS_MAX)


class PageElementIn(_PageElement):
    """A picked element as sent: unknown keys are refused."""

    model_config = ConfigDict(extra="forbid")


class PageAskIn(_PageAsk):
    """``MessageIn.pageAsk``: unknown keys are refused."""

    model_config = ConfigDict(extra="forbid")

    element: PageElementIn | None = None


class PageElementOut(_PageElement):
    """A stored element read back; unknown keys are dropped."""

    model_config = ConfigDict(extra="ignore")


class PageAskOut(_PageAsk):
    """``MessageOut.pageAsk``: a stored value read back. Unknown keys are dropped;
    a value that does not fit becomes null in the message's validator."""

    model_config = ConfigDict(extra="ignore")

    element: PageElementOut | None = None
