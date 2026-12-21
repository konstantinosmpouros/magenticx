"""Deep Research's card tools: clarify, plan, note, finish (plan 06 §3.3–§3.4).

Four tools, bound to one run's :class:`ResearchSession` and silent in the
timeline (card tools: the research card speaks for them):

``research_clarify(questions)``
    The model's 1-3 drill-down questions, plus the session's two fixed ones
    (depth, report format), asked as one ``ask_user`` panel. The answers to
    the fixed questions set the run's budget and template — never the model.
``research_plan(title, questions, scope)``
    The plan on the card and a light confirm (Start · Narrow it · Change
    direction). Starting it is what allows the searches (§12 Q3). At most two
    revisions; then the last plan starts with the user's note.
``research_note(text, question_id?, status?)``
    A line in the card's log, and a plan question's status.
``research_finish(path, title, gist, open_questions)``
    Closes the research: the report must exist under ``/conversation/output/``
    (a ``.md``); an "Open questions" section is appended when it has none;
    the card turns into the report's tile (``RESEARCH_REPORT``).

The two pausing tools use LangGraph's ``interrupt`` with the ordinary
``ask_user`` payload, so the bridge and the UI handle them as any question
panel. A pause re-runs the tool on ``/resume``: everything before the
interrupt is written to run once (by call id).
"""
from __future__ import annotations

from collections.abc import Mapping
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
from harness.tools.deep_research.presets import DEFAULT_DEPTH, DEFAULT_TEMPLATE
from harness.tools.deep_research.session import (
    CARD_TOOL_NAMES,
    CLARIFY_TOOL_NAME,
    FINISH_TOOL_NAME,
    NOTE_TOOL_NAME,
    PLAN_TOOL_NAME,
    ResearchSession,
)

logger = get_logger(__name__)

#: The model's own clarifying questions (the session adds depth and format).
MAX_CLARIFY_QUESTIONS = 3
#: Plan revisions the user may ask for before the last plan starts anyway.
MAX_PLAN_REVISIONS = 2
_MAX_ANSWER_CHARS = 2000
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


class ClarifyInput(BaseModel):
    questions: list[ClarifyQuestion] = Field(
        min_length=1, max_length=MAX_CLARIFY_QUESTIONS,
        description="1-3 drill-down questions. Do NOT ask about depth or report format: those are added for you.",
    )
    #: The call's id (injected, never shown to the model): a resume re-runs the call.
    tool_call_id: Annotated[str, InjectedToolCallId]


class PlanInput(BaseModel):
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
    """An answer's choices and its free text, for matching against the fixed labels."""
    if not answer:
        return []
    selected = [str(choice) for choice in answer.get("selected") or [] if isinstance(choice, str)]
    text = str(answer.get("text") or "").strip()
    return [*selected, text] if text else selected


def _answer_text(answer: Mapping[str, Any] | None) -> str:
    choices = _choices(answer)
    return "; ".join(choices)[:_MAX_ANSWER_CHARS] or "(no answer)"


def clarify_questions(session: ResearchSession, questions: list[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """The panel: the model's questions, then the fixed depth and format questions."""
    asked = [
        {"question": str(q.get("question") or "").strip(), "options": list(q.get("options") or []),
         "multiple": bool(q.get("multiple", False))}
        for q in questions[:MAX_CLARIFY_QUESTIONS] if str(q.get("question") or "").strip()
    ]
    return [*asked, labels.depth_question(session.lang), labels.format_question(session.lang)]


def apply_clarify_reply(session: ResearchSession, payload: Mapping[str, Any], reply: Any) -> str:
    """Set depth and format from the reply (defaults when skipped); the model's summary of it."""
    questions = list(payload.get("questions") or [])
    answers = _answers(reply)
    depth_id, format_id = questions[-2]["id"], questions[-1]["id"]
    depth = labels.match_depth(_choices(answers.get(depth_id))) or DEFAULT_DEPTH
    template = labels.match_format(_choices(answers.get(format_id))) or DEFAULT_TEMPLATE
    session.set_depth(depth)
    session.set_template(template)
    session.clarified = True
    lines = ["The user skipped the questions; use reasonable assumptions and state them in the plan's scope."
             if not answers else "The user answered:"]
    if answers:
        for question in questions[:-2]:
            lines.append(f"- {question['question']} → {_answer_text(answers.get(question['id']))}")
    lines.append(f"Depth (set by the session): {labels.depth_label(session.depth)}. "
                 f"Report format: {labels.format_label(session.template)}.")
    lines.append("Next: propose the research plan with research_plan (do not search yet).")
    return "\n".join(lines)


def apply_plan_reply(session: ResearchSession, reply: Any) -> str:
    """Start the plan, or hand a revision request back to the model."""
    answers = _answers(reply)
    answer = answers.get("q1")
    choice = labels.match_plan(_choices(answer)) if answer else None
    note = str((answer or {}).get("text") or "").strip()[:500]
    if choice is None and note:
        choice = "narrow"  # their own words, with no button: a change they want
    if choice in ("narrow", "redirect") and session.plan_rounds < MAX_PLAN_REVISIONS:
        session.plan_rounds += 1
        session.plan_note = note
        what = "narrow the plan" if choice == "narrow" else "change the plan's direction"
        session.emit("planning", f"Revising the plan{': ' + note if note else ''}", kind="plan", force=True)
        return (f"The user wants you to {what}" + (f": {note}" if note else ".") +
                " Revise the plan and call research_plan again. Do not search yet.")
    session.start_plan(note)
    session.emit("searching", "Plan started", kind="plan", force=True)
    started = "The user started the plan" + (f", noting: {note}" if note else "") + "."
    if choice in ("narrow", "redirect"):
        started = f"No more revisions: the plan starts with the user's note: {note or '(none)'}."
    return (f"{started} Research it now, question by question: search broadly, then read the best primary "
            "sources. Mark each plan question with research_note (status active when you start it, done when "
            "answered). Then write the report and call research_finish.")


# -------------------------------------------------------------------- tools
def build_research_tools(session: ResearchSession, *, files: Any | None) -> list[StructuredTool]:
    """The four card tools for this run (``research_clarify`` only when someone can answer).

    ``files`` is the run's :class:`ConversationFiles` (the report's reads and
    the Open-questions append); without it ``research_finish`` cannot check
    the report and refuses.
    """

    async def research_clarify(questions: list[Any], tool_call_id: Annotated[str, InjectedToolCallId]) -> str:
        if session.clarified:
            return "The questions were already asked. Propose the plan with research_plan."
        payload = ask_user_payload(clarify_questions(session, [_as_dict(q) for q in questions]))
        if tool_call_id not in session.announced_calls:
            session.announced_calls.add(tool_call_id)
            count = len(payload["questions"])
            session.emit("waiting", f"Asked {count} clarifying questions", kind="clarify",
                         waiting_for="answers", force=True)
        reply = interrupt(payload)
        result = apply_clarify_reply(session, payload, reply)
        session.emit("planning", f"{labels.depth_label(session.depth)} · {labels.format_label(session.template)}",
                     kind="clarify", force=True)
        logger.info("research_clarified", "A research's clarifying round was answered",
                    research_id=session.research_id, depth=session.depth, template=session.template,
                    skipped=not _answers(reply))
        return result

    async def research_plan(title: str, questions: list[str], tool_call_id: Annotated[str, InjectedToolCallId],
                            scope: str = "") -> str:
        if session.plan_started:
            return "The plan is already started. Research it; record progress with research_note."
        if not session.clarified and session.target_path is None and session.can_ask:
            return "Ask the clarifying questions first with research_clarify; plan with the answers."
        if tool_call_id not in session.announced_calls:
            session.announced_calls.add(tool_call_id)
            session.set_plan(title, questions, scope)
            session.emit("waiting" if session.can_ask else "planning",
                         f"Proposed a plan of {len(session.plan)} questions", kind="plan",
                         waiting_for="plan" if session.can_ask else None, force=True)
        if not session.can_ask:
            # Nobody to confirm with (a background run): the plan starts as proposed.
            return apply_plan_reply(session, {"answers": [], "skipped": True})
        reply = interrupt(ask_user_payload([labels.plan_question(session.lang)]))
        return apply_plan_reply(session, reply)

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
            description=("Propose the research plan (title, 2-6 sub-questions, scope) and wait for the user to "
                         "start it. Searching is refused until the plan is started."),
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
            description=("Ask the user 1-3 short drill-down questions before planning (scope, angle, what they "
                         "already know, time range). Depth and report format are added for you. The run waits "
                         "for the answers."),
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
