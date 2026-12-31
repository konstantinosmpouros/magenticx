"""``look_back``: the way back to what a compaction folded away.

Pinned:

* it reads the history of the run's own thread and nothing else: no argument
  names a file, and a state that names one outside the history folder is refused;
* nothing compacted is said plainly, without reading a file;
* words are found without case, accents or exact endings, in Greek and English,
  and a stretch or one long message is read a page at a time;
* the user is shown quotes: no path, no number, no tool's output;
* every compaction is reachable, also from a branch made by an edit, and a
  compaction that was undone and made again counts once;
* the summary message leads to the tool, not to the file;
* every agent has it, a sub-agent with a tool list of its own included.
"""
from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from deepagents.backends import FilesystemBackend
from langchain.agents import create_agent
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage, get_buffer_string
from langgraph.checkpoint.memory import InMemorySaver

from harness.agui.normalizer import AGUIStreamNormalizer
from harness.middlewares import EVENT_KEY, ConfigurableSummarizationMiddleware
from harness.prompt_engineering import PromptContext, compose_system_prompt, compose_task_prompt
from harness.tools.builtins import BUILTIN_BY_NAME, MAIN_ONLY_TOOLS, ToolCategory
from harness.tools.look_back import build_look_back_tool
from harness.tools.look_back.history import excerpt, plain, read_history, search

CONTEXT = "<context>Sent Saturday, 5 December 2026, 14:02 (Europe/Athens, UTC+02:00) — 12:02 UTC · locale el</context>\n\n"
OWN = "/conversation_history/t-1.md"


def _section(*messages) -> str:
    return f"## Summarized at 2026-12-05T12:30:00+00:00\n\n{get_buffer_string(list(messages), format='xml')}\n\n"


def _history() -> str:
    return _section(
        HumanMessage(CONTEXT + "Ποια ήταν η Απόφαση για την τιμή;"),
        AIMessage("Θα το δω.", tool_calls=[{"id": "c1", "name": "read_file", "args": {"file_path": "/x"}}]),
        ToolMessage('{"secret": "raw <output>"}', tool_call_id="c1"),
        AIMessage("Οι αποφάσεις: 12 € per seat, a < b [src:3fa2c1]."),
        HumanMessage([{"type": "text", "text": "and this one"},
                      {"type": "image", "url": "/conversation_history/media/ab12.png"}]),
    )


class _Files:
    """One conversation's files; every path asked for is recorded."""

    conversation_id = "conv-1"

    def __init__(self, files: dict[str, str]) -> None:
        self.files, self.asked = files, []

    async def read_bytes(self, path: str) -> bytes | None:
        self.asked.append(path)
        text = self.files.get(path)
        return text.encode() if text is not None else None


async def _look(files, state, *, is_subagent=False, thread="t-1", **args):
    tool = build_look_back_tool(files=files, is_subagent=is_subagent)
    runtime = SimpleNamespace(state=state, config={"configurable": {"thread_id": thread}})
    return await tool.coroutine(runtime=runtime, **args)


COMPACTED = {EVENT_KEY: {"cutoff_index": 5, "file_path": OWN}}


# -------------------------------------------------------------------- the history
def test_the_history_reads_back_as_messages_with_who_and_when():
    entries = read_history(_history())
    assert [(e.number, e.who) for e in entries] == [(1, "user"), (2, "agent"), (3, "tool"), (4, "agent"), (5, "user")]
    assert entries[0].text == "Ποια ήταν η Απόφαση για την τιμή;"
    assert entries[0].sent_at.isoformat() == "2026-12-05T14:02:00+02:00"
    assert entries[1].calls == ('read_file {"file_path": "/x"}',)
    assert entries[3].text == "Οι αποφάσεις: 12 € per seat, a < b [src:3fa2c1]."
    assert entries[4].media == ("/conversation_history/media/ab12.png",) and entries[4].text == "and this one"


def test_a_message_from_a_sub_agent_is_not_the_users():
    news = "An update. This is not a message from the user.\n <task-notification>\ndone\n</task-notification>"
    assert [e.who for e in read_history(_section(HumanMessage(news), HumanMessage("what is a <task-x>?")))] == ["note", "user"]


def test_an_undone_compaction_made_again_counts_once():
    first = _section(HumanMessage("one"), AIMessage("two"))
    again = _section(HumanMessage("one"), AIMessage("two"), HumanMessage("three"))
    assert [e.text for e in read_history(first + again + _section(HumanMessage("four")))] == ["one", "two", "three", "four"]


def test_the_untagged_history_of_before_still_reads():
    text = "## Summarized at 2026-10-01T00:00:00\n\nHuman: the price?\nAI: twelve\nper seat\n\n"
    assert [(e.who, e.text) for e in read_history(text)] == [("user", "the price?"), ("agent", "twelve\nper seat")]


@pytest.mark.parametrize("words", ["ΑΠΟΦΑΣΗ", "αποφασεις", "απόφασης"])
def test_greek_words_are_found_whatever_their_case_accents_and_ending(words):
    assert [e.number for e in search(read_history(_history()), words)][:2] in ([4, 1], [1, 4])


def test_an_excerpt_is_cut_around_the_word():
    text = "α" * 900 + " Τιμή " + "ω" * 900
    cut = excerpt(text, "τιμη", 300)
    assert "Τιμή" in cut and len(cut) <= 302 and cut.startswith("…") and cut.endswith("…")
    assert len(plain("Άϊ ß ﬁ İ")) == len("Άϊ ß ﬁ İ")


def test_a_long_list_is_shown_where_the_rare_word_stands():
    text = "\n".join(f"{n}. Ferry birch-{n}: code A{n}77, last checked by {'Nikos' if n == 77 else 'Maria'}" for n in range(1, 331))
    cut = excerpt(text, "tram 214 ferry 77 inventory", 1000, parts=3)
    assert "77. Ferry birch-77: code A7777, last checked by Nikos" in cut
    assert "214. Ferry birch-214" in cut
    assert len(cut) < 1100


# ----------------------------------------------------------------------- the tool
async def test_it_finds_words_and_shows_the_user_only_quotes():
    text, shown = await _look(_Files({OWN: _history()}), COMPACTED, words="per seat")
    assert "[4] You: Οι αποφάσεις" in text
    assert shown == {"compacted": True, "passages": [
        {"who": "agent", "when": "2026-12-05T14:02:00+02:00", "text": "Οι αποφάσεις: 12 € per seat, a < b."}]}

    _, shown = await _look(_Files({OWN: _history()}), COMPACTED, words="secret")
    assert shown["passages"] == [{"who": "tool", "when": "2026-12-05T14:02:00+02:00", "text": ""}]


async def test_it_reads_around_a_message_and_names_a_kept_image():
    text, _ = await _look(_Files({OWN: _history()}), COMPACTED, message=5)
    assert "[4] You" in text and "[5] User, 05 December 2026 14:02: and this one" in text
    assert "(open with view_image: /conversation_history/media/ab12.png)" in text


async def test_the_latest_stretch_comes_first_and_pages_go_back():
    history = _section(*(HumanMessage(f"m{i} " + "x" * 2900) for i in range(10)))
    files = _Files({OWN: history})
    newest, _ = await _look(files, COMPACTED)
    assert "m9 " in newest and "m0 " not in newest and "page 2" in newest and len(newest) < 14_000
    older, _ = await _look(files, COMPACTED, page=2)
    assert "m5 " in older and "m9 " not in older
    assert (await _look(files, COMPACTED, page=9))[0] == "There is nothing before that."


async def test_a_long_message_is_read_a_part_at_a_time():
    files = _Files({OWN: _section(AIMessage("a" * 8000 + "END"))})
    first, _ = await _look(files, COMPACTED, message=1)
    assert "END" not in first and "page 2" in first
    assert "END" in (await _look(files, COMPACTED, message=1, page=2))[0]


async def test_nothing_compacted_is_said_without_reading_a_file():
    files = _Files({OWN: _history()})
    text, shown = await _look(files, {}, words="price")
    assert "still in front of you" in text and shown == {"compacted": False, "passages": []}
    assert files.asked == []


@pytest.mark.parametrize("path", [
    "/conversation/output/x.md", "/conversation_history/../conversation/output/x.md", "/conversation_history/media/x.md",
    "/large_tool_results/x.md",
])
async def test_a_file_outside_the_history_is_never_read(path):
    files = _Files({path: _history()})
    await _look(files, {EVENT_KEY: {"file_path": path}}, words="price")
    assert files.asked == []


async def test_a_sub_agent_reads_its_own_threads_history():
    files = _Files({"/conversation_history/task-1.md": _history(), OWN: "parent"})
    text, shown = await _look(files, {EVENT_KEY: {"file_path": None}}, is_subagent=True, thread="task-1", message=1)
    assert files.asked == ["/conversation_history/task-1.md"]
    assert "[1] Your brief" in text and shown["passages"][0]["who"] == "note"


def test_no_argument_names_a_file():
    tool = build_look_back_tool(files=_Files({}), is_subagent=False)
    assert set(tool.args_schema.model_fields) == {"words", "message", "page"}


# --------------------------------------------------------------- with a compaction
class _Replies(GenericFakeChatModel):
    def bind_tools(self, tools, **kwargs):
        return self


async def test_a_run_looks_back_into_what_its_own_compaction_folded(tmp_path):
    backend = FilesystemBackend(root_dir=str(tmp_path), virtual_mode=True)

    class Disk(_Files):
        async def read_bytes(self, path):
            self.asked.append(path)
            return (await backend.adownload_files([path]))[0].content

    files = Disk({})
    call = AIMessage("", tool_calls=[{"id": "c9", "name": "look_back", "args": {"words": "blue door"}}])
    summary = GenericFakeChatModel(messages=iter([AIMessage("SUM")] * 3))
    summarizer = ConfigurableSummarizationMiddleware(
        summary, backend=backend, trigger=("messages", 5), keep=("messages", 2))
    graph = create_agent(
        model=_Replies(messages=iter([AIMessage("the blue door is 4711"), AIMessage("ok"), call, AIMessage("4711")])),
        tools=[build_look_back_tool(files=files, is_subagent=False)], middleware=[summarizer], checkpointer=InMemorySaver())
    cfg = {"configurable": {"thread_id": "t-9"}}
    for question in ("what is the code?", "thanks", "which code was it?"):
        state = await graph.ainvoke({"messages": [HumanMessage(question)]}, cfg)

    assert files.asked == ["/conversation_history/t-9.md"]
    [result] = [m for m in state["messages"] if isinstance(m, ToolMessage)]
    assert "the blue door is 4711" in result.content
    message = (await graph.aget_state(cfg)).values.get(EVENT_KEY) or (
        await graph.checkpointer.aget_tuple(cfg)).checkpoint["channel_values"][EVENT_KEY]
    said = message["summary_message"].content
    assert "`look_back`" in said and "SUM" in said and "/conversation_history" not in said

    # The chat gets the quotes, never the text the model read.
    norm = AGUIStreamNormalizer(thread_id="run-1")
    norm.handle_chunk(((), "updates", {"model": {"messages": [call]}}))
    sent = b"".join(norm.handle_chunk(((), "updates", {"tools": {"messages": [result]}}))).decode()
    assert "blue door is 4711" in sent and "earlier messages" not in sent and "conversation_history" not in sent


async def test_a_branchs_first_compaction_keeps_what_its_source_folded(tmp_path):
    backend = FilesystemBackend(root_dir=str(tmp_path), virtual_mode=True)
    engine = ConfigurableSummarizationMiddleware(
        GenericFakeChatModel(messages=iter([])), backend=backend, trigger=("messages", 5), keep=("messages", 2))
    source = await engine._aoffload_to_backend(backend, [HumanMessage("from the source")], "src")
    [summary] = engine._build_new_messages_with_path("S", source)
    old_style = HumanMessage(f"saved to {source} should", additional_kwargs={"lc_source": "summarization"})

    for branch, front in (("b-1", summary), ("b-2", old_style)):
        for text in ("own one", "own two"):
            path = await engine._aoffload_to_backend(backend, [front, HumanMessage(text)], branch)
        kept = (await backend.adownload_files([path]))[0].content.decode()
        assert [e.text for e in read_history(kept)] == ["from the source", "own one", "own two"]


# ------------------------------------------------------------- where it is offered
def test_every_agent_has_it_and_it_asks_like_a_read():
    tool = BUILTIN_BY_NAME["look_back"]
    assert (tool.group, tool.category, tool.hitl_default) == ("Conversations", ToolCategory.READ, False)
    assert "look_back" not in MAIN_ONLY_TOOLS


def test_the_prompt_says_when_to_look_and_when_not():
    heading = "## What Was Said Earlier Here"
    main = compose_system_prompt("x", PromptContext(can_look_back=True))
    task = compose_task_prompt("x", PromptContext(can_look_back=True, is_subagent=True))
    assert heading in main and heading in task and heading not in compose_system_prompt("x", PromptContext())
    assert "Otherwise don't" in main and "One focused search first" in main and "never a tool" in main
    assert "the user" not in task.split(heading, 1)[1]
    assert json.dumps(main) == json.dumps(compose_system_prompt("x", PromptContext(can_look_back=True)))
