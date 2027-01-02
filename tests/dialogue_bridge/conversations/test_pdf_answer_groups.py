"""The PDF export reads an answer the way the chat shows it (plan 42 era).

An orchestrator with background tasks answers in several runs, with a hidden
task notice before each later run. The PDF prints them as one answer, never the
notices as the user's messages, and "export this message" takes the whole
answer with its question.
"""
from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace

from engine.conversations.share_pdf.parts import TaskEnd, TextPart
from engine.conversations.share_pdf.scope import _answer_with_question, conversation_turns

T0 = datetime(2026, 11, 13, 10, 0, tzinfo=UTC)


def msg(mid: str, sender: str, content: str = "", **extra):
    return SimpleNamespace(
        id=mid, sender=sender, content=content, created_at=T0, attachments=[], raw_events=None, agent_name=None,
        kind=extra.get("kind"), task_notice=extra.get("task_notice"), command=None, canvas_edit=None, page_ask=None,
        is_error=False, streaming_status="completed",
    )


def notice(mid: str, name: str = "researcher", status: str = "success", duration_ms: int = 134_000):
    return msg(mid, "user", "<task notification for the model>", kind="task_notification",
               task_notice={"task_id": "t", "name": name, "status": status, "duration_ms": duration_ms})


BRANCH = [
    msg("u1", "user", "What caused the Greek debt crisis?"),
    msg("a1", "ai", "I'll research it."),
    notice("n1", "general-purpose", duration_ms=22_000),
    msg("a2", "ai", "The audit is in."),
    notice("n2", "coordinator", status="error"),
    msg("a3", "ai", "Final answer."),
]


def test_one_answer_is_one_block_and_notices_are_never_the_users_words():
    turns = conversation_turns(BRANCH)
    assert [t.sender for t in turns] == ["user", "ai"]
    assert turns[1].parts == [
        TextPart("I'll research it."), TaskEnd("General purpose", "success", 22_000),
        TextPart("The audit is in."), TaskEnd("Coordinator", "error", 134_000),
        TextPart("Final answer."),
    ]


def test_an_answers_model_calls_become_paragraphs_again():
    glued = msg("a9", "ai", "Searching first.Here is the answer.")
    glued.raw_events = [
        {"type": "TEXT_MESSAGE_START"}, {"type": "TEXT_MESSAGE_CONTENT", "delta": "Searching first."},
        {"type": "TEXT_MESSAGE_END"},
        {"type": "CUSTOM", "name": "SUBAGENT_EVENT", "value": {"event": {"type": "TEXT_MESSAGE_CONTENT", "delta": "x"}}},
        {"type": "TEXT_MESSAGE_START"}, {"type": "TEXT_MESSAGE_CONTENT", "delta": "Here is the answer."},
    ]
    assert conversation_turns([glued])[0].parts == [TextPart("Searching first.\n\nHere is the answer.")]

    # Events that do not match the stored text are not trusted.
    glued.content = "Edited elsewhere."
    assert conversation_turns([glued])[0].parts == [TextPart("Edited elsewhere.")]


def test_a_message_from_a_task_at_work_prints_nothing():
    row = notice("n1", status="running", duration_ms=None)
    row.task_notice["text"] = "Which one?"
    (block,) = conversation_turns([msg("a1", "ai", "One."), row, msg("a2", "ai", "Two.")])
    assert block.parts == [TextPart("One."), TextPart("Two.")]


def test_exporting_this_message_takes_the_whole_answer_and_its_question():
    assert [m.id for m in _answer_with_question(BRANCH)] == ["u1", "a1", "n1", "a2", "n2", "a3"]
    later = [*BRANCH, msg("u2", "user", "And now?"), msg("a4", "ai", "Now this.")]
    assert [m.id for m in _answer_with_question(later)] == ["u2", "a4"]

