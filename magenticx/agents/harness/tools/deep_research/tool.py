"""Deep Research's card tools: clarify, plan, note, finish (plan 06 §3.3–§3.4).

Four tools, bound to one run's :class:`ResearchSession` and silent in the
timeline (card tools: the research card speaks for them once it exists):

``research_clarify(questions)``
    The model's 1-3 drill-down questions about the topic, asked as one
    ``ask_user`` panel; a question it cannot go on without (what to research
    at all) is ``required`` and cannot be skipped. Optional: when nothing is
    unclear the model goes straight to the plan. The budget is the run's
    mode's (set by the session), never an answer's.
``research_plan(topic, title, questions, scope)``
    A light confirm of the plan the model wrote in its message (Start ·
    Narrow it · Change direction). Refused without a real research question.
    Starting it is when the research begins: the hourly start is counted by
    the bridge (refused past the limit), the budget starts and the card
    appears. At most two revisions; "narrow" or "change" with no words asks
    the user what to change, never starts.
``research_note(text, question_id?, status?)``
    A line in the card's log, and a plan question's status.
``research_finish(path, title, gist, open_questions)``
    Closes the research: the report must exist under ``/conversation/output/``
    (a ``.md``) and a new one must stand on at least one source read; an
    "Open questions" section is appended when it has none; the card turns
    into the report's tile (``RESEARCH_REPORT``).

Before the plan starts nothing here writes a card event: the conversation is
an ordinary one (:attr:`ResearchSession.quiet`).

The two pausing tools use LangGraph's ``interrupt`` with the ordinary
``ask_user`` payload, so the bridge and the UI handle them as any question
panel. A pause re-runs the tool on ``/resume``: everything before the
interrupt is written to run once (by call id).
"""
from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
from typing import Annotated, Any

from langchain_core.tools import InjectedToolCallId, StructuredTool
from langgraph.types import interrupt
from pydantic import BaseModel, Field

from core.logging import get_logger
from harness.agui.cards import register_card_tools
from harness.agui.events import MAX_RESEARCH_OPEN_QUESTIONS, MAX_RESEARCH_PLAN_QUESTIONS
from harness.tools.ask_user.schema import MAX_OPTIONS, MAX_QUESTION_CHARS
from harness.tools.ask_user.tool import ask_user_payload
from harness.tools.deep_research import labels
from harness.tools.deep_research.session import (
    CARD_TOOL_NAMES,
    CLARIFY_TOOL_NAME,
    FINISH_TOOL_NAME,
    NOTE_TOOL_NAME,
    PLAN_TOOL_NAME,
    ResearchSession,
)

logger = get_logger(__name__)

#: The clarifying round's questions: the model's own, about the topic only.
MAX_CLARIFY_QUESTIONS = 3
#: Plan revisions the user may ask for before the last plan starts anyway.
MAX_PLAN_REVISIONS = 2
_MAX_ANSWER_CHARS = 2000
#: A plan question is a real one when it has at least this many words (not "?", "TBD", "N/A").
MIN_QUESTION_WORDS = 3
#: The research question in the user's words: at least this many characters.
MIN_TOPIC_CHARS = 8
#: The heading the report's open questions live under (the prompt asks for it).
OPEN_QUESTIONS_HEADING = "## Open questions"

register_card_tools(CARD_TOOL_NAMES)


# -------------------------------------------------------------------- schemas
class ClarifyQuestion(BaseModel):
    question: str = Field(min_length=1, max_length=MAX_QUESTION_CHARS,
                          description="One short question about one thing: scope, angle, what they know, time range.")
    options: list[str] = Field(default_factory=list, max_length=MAX_OPTIONS,
                               description="2-5 short suggested answers, or none for an open question. Never 'Other'.")
    multiple: bool = Field(default=False, description="True when several options may be chosen together.")
    required: bool = Field(default=False, description=(
        "True when you cannot go on without the answer (what to research at all): the user cannot skip it."))


class ClarifyInput(BaseModel):
    questions: list[ClarifyQuestion] = Field(
        min_length=1, max_length=MAX_CLARIFY_QUESTIONS,
        description=("1-3 drill-down questions about the topic. Never about depth, speed or the report's "
                     "format: the mode sets the depth, and the format follows what the user asked."),
    )
    #: The call's id (injected, never shown to the model): a resume re-runs the call.
    tool_call_id: Annotated[str, InjectedToolCallId]


class PlanInput(BaseModel):
    topic: str = Field(min_length=MIN_TOPIC_CHARS, max_length=500, description=(
        "The research question as the user put it (their words, their language). If they have not said what "
        "to research, do not call this tool: ask them in the chat."))
    title: str = Field(min_length=1, max_length=120, description="A short title for the research (the report's title).")
    questions: list[str] = Field(
        min_length=1, max_length=MAX_RESEARCH_PLAN_QUESTIONS,
        description="2-6 sub-questions the research will answer, each one line, in the order you will research them.",
    )
    scope: str = Field(default="", max_length=500,
                       description="One or two lines: what is in and out of scope (period, regions, kinds of sources).")
    #: The call's id (injected, never shown to the model): a resume re-runs the call.
    tool_call_id: Annotated[str, InjectedToolCallId]


class NoteInput(BaseModel):
    text: str = Field(min_length=1, max_length=300, description="One short line for the user's activity log.")
    question_id: str | None = Field(default=None, max_length=16, description="A plan question id (p1, p2, …) this is about.")
    status: str | None = Field(default=None, description="That question's new status: active, done or skipped.")


class FinishInput(BaseModel):
    path: str = Field(min_length=1, max_length=512, description="The report you wrote: a .md under /conversation/output/.")
    title: str = Field(min_length=1, max_length=120, description="The report's title.")
    gist: str = Field(min_length=1, max_length=400, description="Two sentences: what the research found.")
    open_questions: list[str] = Field(
        default_factory=list, max_length=MAX_RESEARCH_OPEN_QUESTIONS,
        description="What you could not resolve or verify (also in the report's Open questions section).",
    )


# -------------------------------------------------------------------- helpers
def _answers(reply: Any) -> dict[str, dict[str, Any]]:
    if not isinstance(reply, Mapping) or reply.get("skipped"):
        return {}
    return {
        str(answer.get("id")): answer
        for answer in reply.get("answers") or () if isinstance(answer, Mapping)
    }


def _choices(answer: Mapping[str, Any] | None) -> list[str]:
    """An answer's choices and its free text (matched against the plan confirm's labels)."""
    if not answer:
        return []
    selected = [str(choice) for choice in answer.get("selected") or [] if isinstance(choice, str)]
    text = str(answer.get("text") or "").strip()
    return [*selected, text] if text else selected


def _answer_text(answer: Mapping[str, Any] | None) -> str:
    choices = _choices(answer)
    return "; ".join(choices)[:_MAX_ANSWER_CHARS] or "(no answer)"


def clarify_questions(questions: list[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """The panel: the model's questions (at most :data:`MAX_CLARIFY_QUESTIONS`), blank ones dropped."""
    return [
        {"question": str(q.get("question") or "").strip(), "options": list(q.get("options") or []),
         "multiple": bool(q.get("multiple", False)), "required": bool(q.get("required", False))}
        for q in questions[:MAX_CLARIFY_QUESTIONS] if str(q.get("question") or "").strip()
    ]


def substantive_questions(questions: list[str]) -> list[str]:
    """The plan questions that are real questions (:data:`MIN_QUESTION_WORDS` words or more)."""
    return [q.strip() for q in questions if len(q.split()) >= MIN_QUESTION_WORDS]


def apply_clarify_reply(session: ResearchSession, payload: Mapping[str, Any], reply: Any) -> str:
    """The model's summary of the answers (nothing here changes the budget)."""
    questions = list(payload.get("questions") or [])
    answers = _answers(reply)
    session.clarified = True
    lines = ["The user skipped the questions; use reasonable assumptions and state them in the plan's scope."
             if not answers else "The user answered:"]
    if answers:
        for question in questions:
            lines.append(f"- {question['question']} → {_answer_text(answers.get(question['id']))}")
    lines.append("Next: propose the research plan with research_plan (do not search yet).")
    return "\n".join(lines)


#: Counts the research's start with the bridge: ``None`` when it may start, else why not.
StartCounter = Callable[[], Awaitable[str | None]]


async def apply_plan_reply(session: ResearchSession, reply: Any, count_start: StartCounter | None = None) -> str:
    """Start the plan, or hand a revision request back to the model.

    "Narrow it" or "Change direction" with no words is no answer: the model
    asks the user what to change, and the plan stays unstarted. Starting
    counts one research against the command's hourly limit (``count_start``,
    the bridge's); past it the research does not start.
    """
    answers = _answers(reply)
    answer = answers.get("q1")
    choice = labels.match_plan(_choices(answer)) if answer else None
    note = str((answer or {}).get("text") or "").strip()[:500]
    if choice is None and note:
        choice = "narrow"  # their own words, with no button: a change they want
    if choice in ("narrow", "redirect") and not note:
        what = "narrow" if choice == "narrow" else "change"
        return (f"The user wants to {what} the plan but did not say how. Ask them in the chat, in a short "
                "sentence, what to change. Do not call research_plan again until they answer, and do not search.")
    if choice in ("narrow", "redirect") and session.plan_rounds < MAX_PLAN_REVISIONS:
        session.plan_rounds += 1
        session.plan_note = note
        what = "narrow the plan" if choice == "narrow" else "change the plan's direction"
        return (f"The user wants you to {what}: {note}. Revise the plan and call research_plan again. "
                "Do not search yet.")
    if count_start is not None:
        refused = await count_start()
        if refused is not None:
            return (f"The research cannot start: {refused} Tell the user this in one or two sentences, in their "
                    "language. Do not search and do not write a report.")
    session.start_plan(note)
    session.emit("searching", "Plan started", kind="plan", force=True)
    started = "The user started the plan" + (f", noting: {note}" if note else "") + "."
    if choice in ("narrow", "redirect"):
        started = f"No more revisions: the plan starts with the user's note: {note or '(none)'}."
    mode = "Deep research" if session.mode == "deep" else "Research"
    budget = (f"Your budget ({mode}, set by the session): at most {session.limits.max_tool_calls} searches and "
              f"reads, {session.max_sources} sources, about {round(session.limits.max_seconds / 60)} minutes. "
              "It is a ceiling, not a target: if the user wants something brief, use much less.")
    return (f"{started} {budget} Research it now, question by question: search broadly, then read the best "
            "primary sources. Mark each plan question with research_note (status active when you start it, done "
            "when answered). Then write the report and call research_finish.")


# -------------------------------------------------------------------- tools
def build_research_tools(
    session: ResearchSession, *, files: Any | None, count_start: StartCounter | None = None
) -> list[StructuredTool]:
    """The four card tools for this run (``research_clarify`` only when someone can answer).

    ``files`` is the run's :class:`ConversationFiles` (the report's reads and
    the Open-questions append); without it ``research_finish`` cannot check
    the report and refuses. ``count_start`` counts the research's start with
    the bridge (:mod:`harness.tools.deep_research.starts`); ``None`` counts
    nothing (a test).
    """

    async def research_clarify(questions: list[Any], tool_call_id: Annotated[str, InjectedToolCallId]) -> str:
        if session.clarified:
            return "The questions were already asked. Propose the plan with research_plan."
        asked = clarify_questions([_as_dict(q) for q in questions])
        if not asked:
            return "Nothing to ask: propose the plan with research_plan."
        payload = ask_user_payload(asked)
        reply = interrupt(payload)
        result = apply_clarify_reply(session, payload, reply)
        logger.info("research_clarified", "A research's clarifying round was answered",
                    research_id=session.research_id, mode=session.mode, skipped=not _answers(reply))
        return result

    async def research_plan(topic: str, title: str, questions: list[str],
                            tool_call_id: Annotated[str, InjectedToolCallId], scope: str = "") -> str:
        if session.plan_started:
            return "The plan is already started. Research it; record progress with research_note."
        real = substantive_questions(questions)
        if not topic.strip() or not real:
            # No topic, no research: the model asks the user what to research instead.
            return ("Error: there is no research question to plan. Ask the user in the chat what they want "
                    "researched, and wait for their answer. Do not propose a plan, search or write a report "
                    "until they have said it.")
        if tool_call_id not in session.announced_calls:
            session.announced_calls.add(tool_call_id)
            session.set_plan(title, real, scope)
        if not session.can_ask:
            # Nobody to confirm with (a background run): the plan starts as proposed.
            return await apply_plan_reply(session, {"answers": [], "skipped": True}, count_start)
        reply = interrupt(ask_user_payload([labels.plan_question(session.lang)]))
        return await apply_plan_reply(session, reply, count_start)

    async def research_note(text: str, question_id: str | None = None, status: str | None = None) -> str:
        if question_id and status and not session.mark_question(question_id, status):
            return f"No plan question {question_id!r} with status {status!r}; use p1… and active, done or skipped."
        if status == "active":
            for question in session.plan:  # one question is active at a time
                if question["id"] != question_id and question["status"] == "active":
                    question["status"] = "done"
        session.emit(None, text, kind="note")
        return "Noted."

    async def research_finish(path: str, title: str, gist: str, open_questions: list[str] | None = None) -> str:
        resolved = session.report_path(path)
        if resolved is None:
            return "The report must be a .md file under /conversation/output/. Write it there, then call research_finish."
        if files is None:
            return "The report cannot be checked right now. Reply to the user with the findings in chat."
        if resolved != session.target_path and not session.sources:
            # No report without research: nothing was read, so there is nothing to report.
            return ("Error: no source was read, so there is no report to finish. Reply to the user in the chat "
                    "instead, in a few sentences.")
        data = await files.read_bytes(resolved)
        if data is None:
            return f"There is no report at {resolved}. Write it with write_file first, then call research_finish."
        text = data.decode("utf-8", errors="replace")
        questions = [" ".join(q.split())[:200] for q in open_questions or [] if q and q.strip()]
        if OPEN_QUESTIONS_HEADING.lower() not in text.lower():
            section = "\n".join(f"- {q}" for q in questions) or "- None recorded."
            appended = f"{text.rstrip()}\n\n{OPEN_QUESTIONS_HEADING}\n\n{section}\n"
            await files.replace(resolved, appended.encode("utf-8"))
            text = appended
        session.title = " ".join(title.split())[:120]
        session.wrote(resolved)
        session.finish_plan()
        status = "partial" if session.exhausted_by else "done"
        cited = session.cited(text)
        session.outcome = status
        session.emit_report(status=status, gist=gist, open_questions=questions, cited=cited)
        session.emit("done", "Report ready", kind="write", force=True)
        session.finished = True
        logger.info("research_finished", "A research finished its report", research_id=session.research_id,
                    status=status, sources=len(session.sources), cited=len(cited), tool_calls=session.tool_calls)
        return ("The report is ready and shown to the user as a document. Reply in two or three sentences: "
                "the main finding and the most important open question. Do not repeat the report.")

    tools = [
        StructuredTool.from_function(
            coroutine=research_plan, name=PLAN_TOOL_NAME, args_schema=PlanInput,
            description=("Ask the user to start the research plan you have just written in your message (the "
                         "research question in their words, a title, 2-6 sub-questions, the scope). Only once they "
                         "have said what to research. Searching is refused until the plan is started."),
        ),
        StructuredTool.from_function(
            coroutine=research_note, name=NOTE_TOOL_NAME, args_schema=NoteInput,
            description="Add one line to the user's activity log; optionally set a plan question's status.",
        ),
        StructuredTool.from_function(
            coroutine=research_finish, name=FINISH_TOOL_NAME, args_schema=FinishInput,
            description=("Close the research once the report file is written: its path, title, a two-sentence "
                         "gist and the open questions."),
        ),
    ]
    if session.can_ask:
        tools.insert(0, StructuredTool.from_function(
            coroutine=research_clarify, name=CLARIFY_TOOL_NAME, args_schema=ClarifyInput,
            description=("Ask the user 1-3 short drill-down questions about the topic before planning (scope, "
                         "angle, what they already know, time range) — only when something is unclear; else go "
                         "straight to research_plan. The run waits for the answers."),
        ))
    return tools


def _as_dict(question: Any) -> dict[str, Any]:
    return question.model_dump() if hasattr(question, "model_dump") else dict(question)


__all__ = [
    "MAX_CLARIFY_QUESTIONS",
    "MAX_PLAN_REVISIONS",
    "OPEN_QUESTIONS_HEADING",
    "apply_clarify_reply",
    "apply_plan_reply",
    "build_research_tools",
    "clarify_questions",
]
