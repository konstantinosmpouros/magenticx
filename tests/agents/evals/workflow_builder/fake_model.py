"""A scripted chat model for ``run_eval.py --dry-run``: the harness end to end, no provider.

:class:`ScriptedChatModel` replays a fixed list of assistant turns (tool calls,
then a closing text), whatever it is sent. :data:`DRY_RUN_SCRIPTS` holds one
script per case that has one: it begins, asks one round of questions, looks the
tools up, patches a strict-valid workflow and finishes — so a dry run drives
the real workflow tools, the real ``ask_user`` pause and resume, the real store
and the grader, and only the model is fake. It proves the plumbing, not the
model: its grades say nothing about the agent's quality.
"""
from __future__ import annotations

import uuid
from collections.abc import Sequence
from typing import Any

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from pydantic import Field

#: The closing text once the script is spent.
SCRIPT_DONE = "It is saved and posts to #eng every day at 9:00. I could not test the steps."


class ScriptedChatModel(BaseChatModel):
    """Replays ``script`` turn by turn (then :data:`SCRIPT_DONE`); tool binding is a no-op."""

    script: list[AIMessage] = Field(default_factory=list)
    position: list[int] = Field(default_factory=lambda: [0])

    @property
    def _llm_type(self) -> str:
        return "scripted-eval"

    def bind_tools(self, tools: Sequence[Any], **kwargs: Any) -> ScriptedChatModel:
        """The script already names its tools."""
        return self

    def _next(self) -> AIMessage:
        index = self.position[0]
        self.position[0] += 1
        if index < len(self.script):
            turn = self.script[index]
            return AIMessage(content=turn.content, tool_calls=list(turn.tool_calls), id=str(uuid.uuid4()),
                             usage_metadata={"input_tokens": 100, "output_tokens": 50, "total_tokens": 150})
        return AIMessage(content=SCRIPT_DONE, id=str(uuid.uuid4()),
                         usage_metadata={"input_tokens": 100, "output_tokens": 20, "total_tokens": 120})

    def _generate(self, messages: list[BaseMessage], stop: list[str] | None = None,
                  run_manager: Any = None, **kwargs: Any) -> ChatResult:
        return ChatResult(generations=[ChatGeneration(message=self._next())])

    async def _agenerate(self, messages: list[BaseMessage], stop: list[str] | None = None,
                         run_manager: Any = None, **kwargs: Any) -> ChatResult:
        return ChatResult(generations=[ChatGeneration(message=self._next())])


def _call(tool: str, /, **args: Any) -> AIMessage:
    return AIMessage(content="", tool_calls=[{"name": tool, "args": args, "id": f"call_{uuid.uuid4().hex[:12]}"}])


def _use(tool: str, /, **args: Any) -> AIMessage:
    """A call through ``use_tool``: how the model reaches every tool that is not always in front of it."""
    return _call("use_tool", name=tool, arguments=args)


def _github_activity_script() -> list[AIMessage]:
    """``ask-github-activity-slack``: begin, ask, look up, build, finish."""
    return [
        _use("build_workflow", purpose="Summarise the GitHub activity of a repository every day"),
        _call("ask_user", questions=[
            {"question": "Which GitHub repository should it cover?", "options": ["acme/web", "acme/api"]},
            {"question": "Which Slack channel should the summary go to?", "options": ["#eng", "#general"]},
            {"question": "At what time should it run each day?", "options": ["9:00", "17:00"]},
        ]),
        _use("build_workflow", destination="The Slack channel #eng"),
        _use("workflow_node_schema", kinds=["trigger.schedule", "tool", "llm", "end"]),
        _use("workflow_options", what="tools", query="github pull slack post"),
        _use("draft_patch", ops=[
            {"op": "set_meta", "name": "Daily GitHub activity", "description": "Summarise acme/web each morning."},
            {"op": "add_node", "id": "daily", "kind": "trigger.schedule", "label": "Every day 9:00",
             "config": {"schedule_kind": "cron", "schedule_spec": {"cron_expr": "0 9 * * *"},
                        "timezone": "Europe/Athens"}},
            {"op": "add_node", "id": "prs", "kind": "tool", "label": "List pull requests", "after": "daily",
             "config": {"tool": {"source": "mcp", "name": "github__list_pull_requests"},
                        "args": {"repo": "acme/web", "state": "all"}}},
            {"op": "add_node", "id": "summarize", "kind": "llm", "label": "Summarise", "after": "prs",
             "config": {"prompt": "Summarise today's activity in acme/web in five bullets:\n{{nodes.prs.output}}"}},
            {"op": "add_node", "id": "post", "kind": "tool", "label": "Post to #eng", "after": "summarize",
             "config": {"tool": {"source": "mcp", "name": "slack__post_message"},
                        "args": {"channel": "#eng", "text": "{{nodes.summarize.output}}"}}},
            {"op": "add_node", "id": "done", "kind": "end", "label": "Done", "after": "post",
             "config": {"outputs": {"summary": "{{nodes.summarize.output}}"}}},
        ]),
        _use("workflow_finish", name="Daily GitHub activity", summary="Every day at 9:00 it lists acme/web's pull requests, summarises them and posts the summary to #eng.",
             assumptions=["Runs in the Europe/Athens time zone."]),
    ]


#: Case id → the scripted turns its dry run replays.
DRY_RUN_SCRIPTS = {"ask-github-activity-slack": _github_activity_script}


def scripted_model_for(case_id: str) -> ScriptedChatModel:
    """A fresh scripted model for ``case_id``; ``KeyError`` when the case has no script."""
    return ScriptedChatModel(script=DRY_RUN_SCRIPTS[case_id]())


__all__ = ["DRY_RUN_SCRIPTS", "SCRIPT_DONE", "ScriptedChatModel", "scripted_model_for"]
