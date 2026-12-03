"""Keep the images a tool returns within what the model is shown at once.

A tool result can carry images as image content blocks — an MCP tool's
(``utils.mcp_sessions`` turns them into blocks so the model can see them),
``view_image``'s, any other. The model sees them, which is the point: an agent
that asks for a chart must be able to read it. But a result with forty
screenshots would put forty images in front of the model on every later call
of the run.

So around every tool call this middleware saves **every** image of the
result to the conversation's files, under
``/large_tool_results/images/<call>/image-<n>.<ext>``, keeps the first
``TOOL_RESULT_INLINE_IMAGES`` (default 4) in the ``ToolMessage`` and adds one
text note naming each saved path (and which are shown). The agent opens any of
them again — now or later in the conversation — with ``view_image`` (that tool
reads ``/large_tool_results/images/`` too). Nothing is lost and nothing floods
the context. ``view_image`` and ``read_file`` are left alone: their image is
already a file the agent named.

The card is unaffected: the thumbnails it shows come from the result's
artifact (``harness.agui.previews``), not from these blocks.

**Chat Completions cannot carry them.** OpenAI's Chat Completions API (and the
OpenAI-compatible servers local models run behind) takes only text in a tool
message: the images would be dropped and the model would guess (measured: it
described a red six-bar chart as "7 bars, green and red"). The Responses API,
Anthropic and Gemini read images in a tool result. So on each model call to a
``ChatOpenAI`` that will use Chat Completions, the images of the tool results
are moved into one user message right after them, introduced as the tools'
images — for that request only; the stored messages keep them where they are.

Never breaks a call: an image that could not be saved simply has no path in
the note; past the inline count it is dropped from the model's view with a
note ("could not be saved"), so the bound always holds. Without a conversation
(no files to save into) the same.

**Placement.** ``DeepAgent._run_middleware`` puts it directly outside
``ToolErrorMiddleware``, inside ``SourcesMiddleware`` and the metrics: it sees
the tool's own result, and everything further out sees the bounded one.
"""
from __future__ import annotations

import base64
import binascii
import re
from collections.abc import Awaitable, Callable
from typing import Any

from langchain.agents.middleware.types import AgentMiddleware, ModelCallResult, ModelRequest, ToolCallRequest
from langchain_core.messages import HumanMessage, ToolMessage
from langgraph.types import Command

from core.logging import get_logger
from core.settings import settings
from harness.conversation_files import ConversationFiles
from harness.conversation_files.paths import TOOL_IMAGES_ROOT

try:  # optional: only an OpenAI chat model can need its tool images moved
    from langchain_openai.chat_models.base import BaseChatOpenAI
except ImportError:  # pragma: no cover - langchain-openai is pinned in requirements
    BaseChatOpenAI = None  # type: ignore[assignment,misc]

logger = get_logger(__name__)

#: Tools whose image is already a file the agent named (nothing to save).
ALREADY_FILES = frozenset({"view_image", "read_file"})

#: Key on ``ToolMessage.response_metadata`` holding the note written for the
#: model: the normalizer leaves it out of what the card shows (the card has
#: every image as a tile already).
IMAGE_NOTE_KEY = "mx_tool_images_note"

_EXTENSIONS = {"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}
_DATA_URL = re.compile(r"^data:(image/[a-z0-9.+-]+);base64,(.+)$", re.IGNORECASE | re.DOTALL)


def image_data(block: Any) -> tuple[str, str] | None:
    """``(base64, mime)`` of an image content block, or None.

    The standard block (``{"type": "image", "base64", "mime_type"}``) and the
    OpenAI-style data URL (``{"type": "image_url", "image_url": {"url":
    "data:…"}}``) are both read; an image only referenced by URL has no bytes
    here and is left alone.
    """
    if not isinstance(block, dict):
        return None
    if block.get("type") == "image" and isinstance(block.get("base64"), str):
        return block["base64"], str(block.get("mime_type") or "image/png")
    if block.get("type") == "image_url":
        url = block.get("image_url")
        url = url.get("url") if isinstance(url, dict) else url
        match = _DATA_URL.match(url) if isinstance(url, str) else None
        if match:
            return match.group(2), match.group(1).lower()
    return None


def needs_images_moved(model: Any, model_settings: Any = None) -> bool:
    """Whether this model call goes to OpenAI's Chat Completions API, whose tool
    messages carry text only. Asked of langchain-openai's own switch, with the
    call's settings (a reasoning effort can select the Responses API). When it
    cannot tell, moving is the safe answer: every provider reads a user image."""
    if BaseChatOpenAI is None or not isinstance(model, BaseChatOpenAI):
        return False
    try:
        return not model._use_responses_api(dict(model_settings or {}))
    except Exception:  # a private switch whose shape may change: fall back to moving
        return True


def _carrier(pending: list[tuple[str, list[dict[str, Any]]]]) -> HumanMessage:
    """One user message holding the images of the tool results just before it."""
    blocks: list[Any] = [{"type": "text", "text": "Images returned by the tool results above (from the tools, not the user):"}]
    for name, images in pending:
        blocks.append({"type": "text", "text": f"From {name}:"})
        blocks.extend(images)
    return HumanMessage(content=blocks)


def move_tool_images(messages: list[Any]) -> list[Any]:
    """``messages`` with each tool result's images moved into a user message
    after that turn's tool results; the same list when no result had any."""
    out: list[Any] = []
    pending: list[tuple[str, list[dict[str, Any]]]] = []
    moved = False
    for message in messages:
        if pending and not isinstance(message, ToolMessage):
            out.append(_carrier(pending))
            pending = []
        content = getattr(message, "content", None)
        if isinstance(message, ToolMessage) and isinstance(content, list):
            images = [block for block in content if image_data(block) is not None]
            if images:
                rest = [block for block in content if image_data(block) is None]
                count = len(images)
                rest.append({"type": "text", "text": f"[{count} image{'s' if count != 1 else ''} from this result follow in the next message.]"})
                out.append(message.model_copy(update={"content": rest}))
                pending.append((message.name or "the tool", images))
                moved = True
                continue
        out.append(message)
    if pending:
        out.append(_carrier(pending))
    return out if moved else messages


def _folder(tool_call_id: str) -> str:
    """The call's folder: its id, reduced to characters safe in a path."""
    safe = re.sub(r"[^A-Za-z0-9_-]", "_", tool_call_id or "call")[:80] or "call"
    return f"{TOOL_IMAGES_ROOT}/{safe}"


class ToolImagesMiddleware(AgentMiddleware):
    """Show the model at most ``inline`` images of a tool result; save the rest.

    ``files`` returns the run's conversation files, or None when the run has
    no conversation; it is called only when a result has images to save, so
    building an agent never touches the store.
    """

    def __init__(self, *, files: Callable[[], ConversationFiles | None], inline: int | None = None) -> None:
        super().__init__()
        self._files = files
        self._inline = settings.filesystem.tool_result_inline_images if inline is None else inline

    # ---------------------------------------------------------------- model calls
    @staticmethod
    def _for_model(request: ModelRequest) -> ModelRequest:
        """The request with tool images moved where a Chat Completions model sees them."""
        if not needs_images_moved(request.model, getattr(request, "model_settings", None)):
            return request
        original = list(request.messages)
        messages = move_tool_images(original)
        return request if messages is original else request.override(messages=messages)

    def wrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], ModelCallResult],
    ) -> ModelCallResult:
        return handler(self._for_model(request))

    async def awrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], Awaitable[ModelCallResult]],
    ) -> ModelCallResult:
        return await handler(self._for_model(request))

    # ----------------------------------------------------------------- tool calls
    def wrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], ToolMessage | Command],
    ) -> ToolMessage | Command:
        # The sync path cannot write files: the images past the inline count
        # are dropped with a note, the rest stay as they are.
        result = handler(request)
        images = self._images(result)
        if not images or len(images) <= self._inline:
            return result
        return self._bounded(result, images, paths=[None] * len(images))  # type: ignore[arg-type]

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        result = await handler(request)
        images = self._images(result)
        if not images:
            return result
        paths = await self._save(result, images)  # type: ignore[arg-type]
        return self._bounded(result, images, paths=paths)  # type: ignore[arg-type]

    # ------------------------------------------------------------------ helpers
    @staticmethod
    def _images(result: Any) -> list[int]:
        """Positions of a result's image blocks, for the tools whose images
        are not already files (``view_image`` and ``read_file`` read one)."""
        if not isinstance(result, ToolMessage) or result.name in ALREADY_FILES:
            return []
        content = result.content
        if not isinstance(content, list):
            return []
        return [i for i, block in enumerate(content) if image_data(block) is not None]

    async def _save(self, result: ToolMessage, images: list[int]) -> list[str | None]:
        """Write every image to the conversation's files: its path, or None when it could not be."""
        files = self._files()
        if files is None:
            return [None] * len(images)
        folder = _folder(str(result.tool_call_id or ""))
        paths: list[str | None] = []
        for n, index in enumerate(images, start=1):
            data, mime = image_data(result.content[index])  # type: ignore[misc]  # _images kept only images
            path = f"{folder}/image-{n}{_EXTENSIONS.get(mime, '.png')}"
            try:
                raw = base64.b64decode(data, validate=True)
                outcome = await files.create(path, raw)
                if outcome == "exists":
                    outcome = await files.replace(path, raw)
            except (binascii.Error, ValueError, OSError) as exc:
                logger.warning("tool_image_save_failed", "Could not save a tool result's image",
                               tool=result.name, error_type=type(exc).__name__)
                outcome = "failed"
            paths.append(path if outcome == "ok" else None)
        saved = sum(1 for path in paths if path)
        logger.info("tool_images_saved", "Saved a tool result's images to the conversation's files",
                    tool=result.name, saved=saved, failed=len(paths) - saved, shown=min(self._inline, len(paths)))
        return paths

    def _bounded(self, result: ToolMessage, images: list[int], *, paths: list[str | None]) -> ToolMessage:
        """The result with at most ``inline`` images and one note naming every saved one."""
        drop = set(images[self._inline:])
        content = [block for i, block in enumerate(result.content) if i not in drop]  # type: ignore[arg-type]
        shown = min(self._inline, len(images))
        saved = [(n, path) for n, path in enumerate(paths, start=1) if path]
        hidden_unsaved = sum(1 for n, path in enumerate(paths, start=1) if not path and n > shown)
        parts: list[str] = []
        if saved:
            listed = "; ".join(f"{path}{' (shown above)' if n <= shown else ''}" for n, path in saved)
            parts.append(
                f"This result returned {len(images)} image{'s' if len(images) != 1 else ''}, saved to the "
                f"conversation's files: {listed}."
            )
            if len(images) > shown:
                parts.append(f"Only the first {shown} are shown above; open any other with view_image.")
            parts.append("view_image opens any of them again later in this conversation.")
        if hidden_unsaved:
            parts.append(f"{hidden_unsaved} image{'s' if hidden_unsaved != 1 else ''} could not be saved and "
                         f"{'are' if hidden_unsaved != 1 else 'is'} not shown.")
        if not parts:
            return result if not drop else result.model_copy(update={"content": content})
        note = "[" + " ".join(parts) + "]"
        content.append({"type": "text", "text": note})
        metadata = {**(result.response_metadata or {}), IMAGE_NOTE_KEY: note}
        return result.model_copy(update={"content": content, "response_metadata": metadata})


__all__ = ["IMAGE_NOTE_KEY", "ToolImagesMiddleware", "image_data", "move_tool_images", "needs_images_moved"]
