"""``ToolImagesMiddleware`` — the model sees a few images, the rest wait in files.

A tool result's image blocks reach the model (multimodal results), but a result
with many would put every one in front of the model on each later call. The
middleware keeps the first ``TOOL_RESULT_INLINE_IMAGES`` and saves the rest to
the conversation's files under ``/large_tool_results/images/<call>/``, naming
each path so the agent can open it with ``view_image``. Pinned here:

* up to the inline count, a result passes untouched;
* past it, the extra images are saved (decoded bytes, one file each), dropped
  from the content, and named in one text note;
* without a conversation, or when a save fails, the extra images are still
  dropped and the note says so — the bound always holds;
* ``view_image`` reads that folder (and still nothing outside its mounts);
* for a model on OpenAI's Chat Completions API (tool messages are text only)
  the images move into a user message after that turn's tool results, for the
  request only.
"""
from __future__ import annotations

import asyncio
import base64
import importlib
import io

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_openai import ChatOpenAI
from PIL import Image


def _png() -> str:
    buffer = io.BytesIO()
    Image.new("RGB", (8, 6), (0, 120, 200)).save(buffer, format="PNG")
    return base64.b64encode(buffer.getvalue()).decode()


PNG = _png()


def _result(images: int, call_id: str = "call_9") -> ToolMessage:
    blocks = [{"type": "text", "text": "Rendered."}]
    blocks += [{"type": "image", "base64": PNG, "mime_type": "image/png"} for _ in range(images)]
    return ToolMessage(content=blocks, tool_call_id=call_id, name="charts__render")


class _Files:
    """The run's conversation files, as a dict; ``fail`` makes every write fail."""

    def __init__(self, fail: bool = False):
        self.saved: dict[str, bytes] = {}
        self.fail = fail

    async def create(self, path, data):
        if self.fail:
            raise OSError("store down")
        if path in self.saved:
            return "exists"
        self.saved[path] = data
        return "ok"

    async def replace(self, path, data):
        self.saved[path] = data
        return "ok"


@pytest.fixture
def mw(agents_service):
    return importlib.import_module("harness.middlewares.tool_images")


def _run(middleware, result):
    async def handler(_request):
        return result

    return asyncio.run(middleware.awrap_tool_call(object(), handler))


def _kinds(message):
    return [block["type"] for block in message.content]


def test_up_to_the_inline_count_every_image_is_shown_and_still_saved(mw):
    files = _Files()
    out = _run(mw.ToolImagesMiddleware(files=lambda: files, inline=4), _result(2))
    assert _kinds(out) == ["text", "image", "image", "text"]
    assert sorted(files.saved) == [
        "/large_tool_results/images/call_9/image-1.png",
        "/large_tool_results/images/call_9/image-2.png",
    ]
    note = out.content[-1]["text"]
    assert "image-1.png (shown above)" in note and "Only the first" not in note


def test_past_it_all_are_saved_four_are_shown_and_every_path_is_named(mw):
    files = _Files()
    out = _run(mw.ToolImagesMiddleware(files=lambda: files, inline=4), _result(7))

    assert _kinds(out) == ["text", "image", "image", "image", "image", "text"]
    assert sorted(files.saved) == [f"/large_tool_results/images/call_9/image-{n}.png" for n in range(1, 8)]
    assert all(data == base64.b64decode(PNG) for data in files.saved.values())
    note = out.content[-1]["text"]
    assert "Only the first 4 are shown above" in note and "view_image" in note
    assert all(path in note for path in files.saved)
    assert "image-4.png (shown above)" in note and "image-5.png (shown above)" not in note


def test_without_a_conversation_the_extra_images_are_dropped_with_a_note(mw):
    out = _run(mw.ToolImagesMiddleware(files=lambda: None, inline=2), _result(3))
    assert _kinds(out) == ["text", "image", "image", "text"]
    assert "1 image could not be saved and is not shown" in out.content[-1]["text"]


def test_a_failed_save_still_keeps_the_bound(mw):
    out = _run(mw.ToolImagesMiddleware(files=lambda: _Files(fail=True), inline=1), _result(3))
    assert _kinds(out) == ["text", "image", "text"]
    assert "2 images could not be saved and are not shown" in out.content[-1]["text"]


def test_a_call_id_cannot_escape_the_folder(mw):
    files = _Files()
    _run(mw.ToolImagesMiddleware(files=lambda: files, inline=0), _result(1, call_id="../../conversation/output/x"))
    assert list(files.saved) == ["/large_tool_results/images/______conversation_output_x/image-1.png"]


def test_text_results_and_data_url_images_are_read(mw):
    files = _Files()
    text = ToolMessage(content="just text", tool_call_id="c", name="t")
    assert _run(mw.ToolImagesMiddleware(files=lambda: files, inline=0), text) is text
    viewed = ToolMessage(content=[{"type": "image", "base64": PNG, "mime_type": "image/png"}], tool_call_id="v", name="view_image")
    assert _run(mw.ToolImagesMiddleware(files=lambda: files, inline=0), viewed) is viewed  # already a file
    data_url = ToolMessage(
        content=[{"type": "image_url", "image_url": {"url": f"data:image/png;base64,{PNG}"}}], tool_call_id="c2", name="t",
    )
    out = _run(mw.ToolImagesMiddleware(files=lambda: files, inline=0), data_url)
    assert _kinds(out) == ["text"] and "/large_tool_results/images/c2/image-1.png" in files.saved


def test_view_image_reads_the_saved_images(agents_service):
    view_image = importlib.import_module("harness.tools.view_image.tool")

    class _Saved:
        agent_slug = "omni"
        conversation_id = "c1"

        async def read_bytes(self, path):
            return base64.b64decode(PNG) if path == "/large_tool_results/images/call_9/image-5.png" else None

    tool = view_image.build_view_image_tool(files=_Saved())
    call = {"type": "tool_call", "id": "v1", "name": "view_image",
            "args": {"path": "/large_tool_results/images/call_9/image-5.png"}}
    message = asyncio.run(tool.ainvoke(call))
    assert any(block.get("type") == "image" for block in message.content)

    elsewhere = {**call, "args": {"path": "/large_tool_results/other.txt.png"}}
    refused = asyncio.run(tool.ainvoke(elsewhere))
    assert "path must be under" in str(refused.content)


# ----------------------------------------------------------------------
# Chat Completions models: tool images move into a user message
# ----------------------------------------------------------------------
def test_only_a_chat_completions_model_needs_its_tool_images_moved(mw):
    assert mw.needs_images_moved(ChatOpenAI(model="gpt-4.1-mini", api_key="x")) is True
    assert mw.needs_images_moved(ChatOpenAI(model="gpt-5-mini", api_key="x", reasoning={"summary": "auto"})) is False
    assert mw.needs_images_moved(ChatOpenAI(model="gpt-4.1-mini", api_key="x", use_responses_api=True)) is False
    assert mw.needs_images_moved(object()) is False  # Anthropic, Gemini… read tool images themselves


def test_the_images_follow_that_turn_s_tool_results(mw):
    calls = AIMessage(content="", tool_calls=[{"id": "a", "name": "charts__render", "args": {}},
                                              {"id": "b", "name": "lookup", "args": {}}])
    messages = [HumanMessage("chart please"), calls, _result(2, call_id="a"),
                ToolMessage(content="plain", tool_call_id="b", name="lookup"), AIMessage("Here it is.")]
    out = mw.move_tool_images(messages)

    assert [type(m).__name__ for m in out] == ["HumanMessage", "AIMessage", "ToolMessage", "ToolMessage", "HumanMessage", "AIMessage"]
    assert _kinds(out[2]) == ["text", "text"] and "2 images from this result follow" in out[2].content[-1]["text"]
    carrier = out[4].content
    assert carrier[0]["text"].startswith("Images returned by the tool results above")
    assert [b["type"] for b in carrier] == ["text", "text", "image", "image"]
    assert messages[2].content[1]["type"] == "image"  # the stored message is untouched


def test_messages_without_tool_images_are_returned_as_they_are(mw):
    messages = [ToolMessage(content="plain", tool_call_id="b", name="lookup")]
    assert mw.move_tool_images(messages) is messages
