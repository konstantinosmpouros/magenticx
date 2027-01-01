"""Agent tools: ``start_page`` and ``present_page``, which make a live page.

A live page is a small website of the conversation: a folder the agent writes
under ``/conversation/output/`` with an ``index.html``, shown to the user as a
card that opens beside the chat. ``present_artifact`` hands over one file to
keep; this hands over something to look at or use.

* ``start_page`` puts the card in the answer at once (``PAGE_STARTED``), before
  a file exists, and returns how a page is written (:mod:`.rules`).
* ``present_page`` reads the page, refuses it with the exact list of what would
  not work (:mod:`.check`), and otherwise stores it as a version
  (``PageVersionStore``) and completes the card (``PAGE_READY``).

A page the user has needs neither: changing a file of it opens its card, and
what was not presented is when the run ends (``harness.middlewares.live_pages``).
Both ways share the run's ``PageCards``, so nothing is shown twice.

Both are **card tools** (``harness.agui.cards``): the card speaks for them.
Neither asks for approval: writing the files did, where the mode wants it, and
showing them changes nothing. Neither raises into the run: whatever stops them
is a sentence the model can act on.

**No byte is copied.** The user's uploads are used where they are, and the
version names what the page is made of. Logs carry counts and sizes, never a
name or a title.
"""
from __future__ import annotations

import re
import unicodedata
from collections.abc import Sequence

import psycopg
from langchain.tools import ToolRuntime
from langchain_core.tools import StructuredTool
from pydantic import BaseModel, Field

from core.logging import get_logger
from harness.agui.cards import register_card_tools, write_card_event
from harness.agui.events import PAGE_READY_EVENT_TYPE, PAGE_STARTED_EVENT_TYPE
from harness.conversation_files import ConversationFiles, InputsUnavailable, PageVersionStore
from harness.conversation_files.pages import PageVersion
from harness.conversation_files.paths import OUTPUT_PREFIX
from harness.tools.live_pages.check import MAX_FILES
from harness.tools.live_pages.ending import problem_list
from harness.tools.live_pages.rules import writing_rules
from harness.tools.live_pages.storing import ready_event, store_page

logger = get_logger(__name__)

START_PAGE_TOOL_NAME = "start_page"
PRESENT_PAGE_TOOL_NAME = "present_page"
LIVE_PAGE_TOOL_NAMES = (START_PAGE_TOOL_NAME, PRESENT_PAGE_TOOL_NAME)
register_card_tools(LIVE_PAGE_TOOL_NAMES)

MAX_TITLE = 120
MAX_FOLDER = 63

_BAD_FOLDER = "'folder' needs a short name in Latin letters or digits, such as 'naxos-trip'."
_NO_TITLE = "'title' is required: a short name for the page, in the user's language."
_DOWN = "the page could not be stored just now. Try present_page again."


class _StartPageArgs(BaseModel):
    folder: str = Field(description="Short name of the page's folder: small Latin letters, digits and dashes "
                                    "('naxos-trip'). Use the same one to change a page you already made.")
    title: str = Field(description="The page's name on its card, in the user's language.")


class _PresentPageArgs(BaseModel):
    folder: str = Field(description="The folder start_page gave you.")
    title: str = Field(description="The page's name on its card, in the user's language.")
    files: list[str] = Field(
        default_factory=list, max_length=MAX_FILES,
        description="The exact names of uploads the page stands on without pointing to them: a spreadsheet its "
                    "numbers come from, or a picture whose name a script puts together from pieces. "
                    "Everything else the page uses is found by itself.",
    )


def page_folder(name: str) -> str | None:
    """The folder a page lives in, from what the agent called it, or None when nothing usable is left.

    Lower-case Latin letters, digits and dashes only, so the page's address is
    the same everywhere it is written: on disk, in the browser and in the ZIP.
    """
    name = re.sub(r"^/?(?:conversation/)?(?:output/)?|/index\.html$", "", (name or "").strip())
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii").lower()
    return re.sub(r"[^a-z0-9]+", "-", plain)[:MAX_FOLDER].strip("-") or None


def _title(title: str) -> str:
    return " ".join((title or "").split())[:MAX_TITLE].strip()


def build_start_page_tool(*, files: ConversationFiles, pages: PageVersionStore | None = None) -> StructuredTool:
    """``start_page`` bound to this run's conversation files."""

    async def start_page(folder: str, title: str, runtime: ToolRuntime) -> str:
        slug, name = page_folder(folder), _title(title)
        if slug is None:
            return f"Not started: {_BAD_FOLDER}"
        if not name:
            return f"Not started: {_NO_TITLE}"
        root = f"{OUTPUT_PREFIX}{slug}/"
        try:
            existing = await files.store.list_files(files.user_id, files.conversation_id, root.rstrip("/"))
            version = await (pages or files.store.sibling(PageVersionStore)).latest_number(
                files.user_id, files.conversation_id, slug)
        except psycopg.Error as exc:
            logger.warning("live_page_start_failed", "Could not look at a live page's folder",
                           error_type=type(exc).__name__)
            return "Not started: the conversation's files cannot be reached just now. Try again."
        if any(entry.path == root.rstrip("/") for entry in existing):
            return f"Not started: {root.rstrip('/')} is a file. Choose another folder."
        write_card_event(runtime.stream_writer, PAGE_STARTED_EVENT_TYPE, files.page_cards.start(slug, name))
        logger.info("live_page_started", "The agent started a live page", agent_slug=files.agent_slug,
                    conversation_id=files.conversation_id, existing_files=len(existing))
        return writing_rules(slug, root, existing=len(existing), version=version)

    return StructuredTool.from_function(
        coroutine=start_page,
        name=START_PAGE_TOOL_NAME,
        description=(
            "Start a live page: a small web page of your own that opens beside the chat, made to be looked at or "
            "used. It fits photos with their story or numbers, a small dashboard, a calculator, a questionnaire, a "
            "timeline. It does not fit a text to read or edit: that stays a document (.md, .docx). Call this before "
            "you write any file of a new page: it returns how a page is written. Changing a page needs no new call. "
            "For a page with fields to fill in, first ask the user what should happen with the answers, unless they "
            "said so: nothing, a button that copies them, or one that puts them in the chat."
        ),
        args_schema=_StartPageArgs, infer_schema=False,
    )


def build_present_page_tool(*, files: ConversationFiles, pages: PageVersionStore | None = None) -> StructuredTool:
    """``present_page`` bound to this run's conversation files, storing on the run's branch."""

    run = files  # the tool's own argument is called `files` too

    async def present_page(folder: str, title: str, runtime: ToolRuntime, files: Sequence[str] = ()) -> str:
        slug, name = page_folder(folder), _title(title)
        if slug is None:
            return f"The page is not shown yet: {_BAD_FOLDER}"
        if not name:
            return f"The page is not shown yet: {_NO_TITLE}"
        store = pages or run.store.sibling(PageVersionStore)
        try:
            page = await store_page(run, store, slug, name, files)
        except InputsUnavailable:
            return ("The page is not shown yet: the user's uploads cannot be reached just now, so it could not be "
                    "checked. Call present_page again.")
        except psycopg.Error as exc:
            logger.warning("live_page_store_failed", "Could not store a live page", error_type=type(exc).__name__)
            return f"The page is not shown yet: {_DOWN}"
        if not isinstance(page, PageVersion):
            logger.info("live_page_refused", "A live page has things to fix", problems=len(page),
                        agent_slug=run.agent_slug, conversation_id=run.conversation_id)
            return f"The page is not shown yet. Fix this and call present_page again:\n{problem_list(page)}"
        if run.page_cards.finish(slug, page.title, page.id):
            write_card_event(runtime.stream_writer, PAGE_READY_EVENT_TYPE, ready_event(page))
        logger.info("live_page_presented", "The agent presented a live page", agent_slug=run.agent_slug,
                    conversation_id=run.conversation_id, version=page.version, files=len(page.files),
                    inputs=len(page.inputs), size_bytes=page.total_bytes)
        return (
            f"'{page.title}' (version {page.version}) is now a card in the conversation, which the user can open or "
            f"download: {len(page.files)} files and {len(page.inputs)} of the user's uploads. You have not seen it "
            "drawn, so do not say how it looks. Carry on in the same reply, below the card, without repeating what "
            "the page says."
        )

    return StructuredTool.from_function(
        coroutine=present_page,
        name=PRESENT_PAGE_TOOL_NAME,
        description=(
            "Show the user a live page you started with start_page, once its files are written. It checks the page "
            "and tells you exactly what to fix, or puts its card in your reply. After a later change of its files "
            "the next version is shown by itself when you finish; calling this shows it at once."
        ),
        args_schema=_PresentPageArgs, infer_schema=False,
    )


__all__ = ["LIVE_PAGE_TOOL_NAMES", "PRESENT_PAGE_TOOL_NAME", "START_PAGE_TOOL_NAME", "build_present_page_tool",
           "build_start_page_tool", "page_folder"]
