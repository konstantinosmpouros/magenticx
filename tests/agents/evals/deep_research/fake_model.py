"""The dry run's scripted model: one research by the book, per case, with no provider.

clarify → plan → ``web_search`` → note → ``write_file`` (the case's format
headings, a citation of each canned page, every ``must_cover`` group's first
word) → ``research_finish`` → a closing answer. It proves the harness (the
real tools, both pauses and their answers, the card events, the report
capture, the grader) end to end; it says nothing about the agent's quality.
"""
from __future__ import annotations

import uuid
from typing import Any

from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage

from evals.deep_research.cases import TEMPLATE_HEADINGS, EvalCase
from evals.deep_research.search import canned_pages
from harness.sources.ids import source_id


class ScriptedModel(FakeMessagesListChatModel):
    """Replays the script and accepts any tools."""

    def bind_tools(self, tools: Any, **kwargs: Any) -> ScriptedModel:
        return self


def _call(name: str, **args: Any) -> AIMessage:
    return AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": f"call_{uuid.uuid4().hex[:10]}"}])


def report_path(case: EvalCase) -> str:
    """Where the scripted research writes its report."""
    return f"/conversation/output/{case.id}.md"


def _report(case: EvalCase) -> str:
    cites = " ".join(f"[src:{source_id(url)}]" for _title, url in canned_pages(case.id))
    covered = ", ".join(group[0] for group in case.must_cover)
    sections = [f"## {heading}\n\nScripted text on {covered} {cites}.\n"
                for heading in TEMPLATE_HEADINGS[case.template] if heading != "Open questions"]
    # One more section, so even a one-section format cites enough pages for a Standard depth.
    sections.append(f"## Details\n\nMore on {covered} {cites}.\n")
    return f"# {case.id}\n\n" + "\n".join(sections)


def scripted_model_for(case: EvalCase) -> ScriptedModel:
    """The script for one case."""
    path = report_path(case)
    return ScriptedModel(responses=[
        _call("research_clarify", questions=[{"question": "Which angle matters most?", "options": ["Overview"]}]),
        _call("research_plan", title=case.id, questions=["What is known?", "What is open?"], scope="Dry run"),
        _call("web_search", query=case.question),
        _call("research_note", text="Read the canned pages", question_id="p1", status="done"),
        _call("write_file", file_path=path, content=_report(case)),
        _call("research_finish", path=path, title=case.id, gist="Scripted report.", open_questions=["Dry run only"]),
        AIMessage(content="Done.", id=f"final-{uuid.uuid4().hex[:6]}"),
    ])


__all__ = ["ScriptedModel", "report_path", "scripted_model_for"]
