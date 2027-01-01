"""What a run can use beyond the tools it always sees: its connectors and the built-in groups.

Built once per agent build from the run's own tools, so it holds exactly what
the user allowed this agent and nothing else. No embeddings and no index:
finding a tool is reading a list, or matching words in names and descriptions.
"""
from __future__ import annotations

import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError
from langchain_core.tools import BaseTool
from langchain_core.utils.function_calling import convert_to_openai_tool
from pydantic import BaseModel, ValidationError

from harness.tools.canvas_comments import ADD_TOOL_NAME, LIST_TOOL_NAME, REPLY_TOOL_NAME
from harness.tools.canvas_suggestions import REVIEW_TOOL_NAME
from harness.tools.conversations import CONVERSATION_TOOL_NAMES
from harness.tools.notify_user import NOTIFY_USER_TOOL_NAME
from harness.tools.schedules.names import CREATE_TOOL_NAME, SCHEDULE_TOOL_NAMES
from harness.tools.schedules.rules import SCHEDULE_OR_WORKFLOW
from harness.tools.workflow_builder.names import BUILD_TOOL_NAME, WORKFLOW_TOOL_NAMES
from utils.mcp_sessions import META_SERVER

#: How long a tool's line may be: a server's description can be paragraphs.
_LINE_CHARS = 110
#: The first sentence of a description, which nearly always says what the tool does.
_SENTENCE = re.compile(r"(?<=[.!?])\s+(?=[A-Z(\[])")
#: Schema problems told at once, so one retry can fix them all.
_MAX_PROBLEMS = 5


@dataclass(frozen=True)
class BuiltinGroup:
    """Built-in tools the agent needs only when the user asks for what they do."""

    title: str
    #: What it is for, in the words of ``discover_tools``' fixed description.
    about: str
    tools: tuple[str, ...]
    #: What to say in a run that has none of them.
    absent: str
    #: How to choose between some of its tools, told with its list where a run has them all.
    choose: tuple[frozenset[str], str] | None = None


#: A new built-in tool the agent need not think of by itself goes in a group
#: here, not in front of the model. Changing this list changes every agent's
#: tool list, so it moves only with a release.
BUILTIN_GROUPS: dict[str, BuiltinGroup] = {
    "conversations": BuiltinGroup(
        "Conversations", "start a new conversation, or list, rename, pin and archive the user's",
        tuple(sorted(CONVERSATION_TOOL_NAMES)), "This run may not act on the user's conversations.",
    ),
    "canvas": BuiltinGroup(
        "Canvas", "read, answer and add comments on an open document, accept or reject the user's suggestions",
        (LIST_TOOL_NAME, REPLY_TOOL_NAME, ADD_TOOL_NAME, REVIEW_TOOL_NAME),
        "This conversation has no document open in the canvas.",
    ),
    "charts": BuiltinGroup(
        "Charts", "draw a chart inside the answer", ("render_chart",), "Charts are not available in this run.",
    ),
    "skills": BuiltinGroup(
        "Skills", "write a new skill for the user", ("create_skill",), "Skills cannot be written in this run.",
    ),
    "notify": BuiltinGroup(
        "Notify the user", "send a notification to the user's phone while you work", (NOTIFY_USER_TOOL_NAME,),
        "The user cannot be notified from this run.",
    ),
    # What should happen without the user starting it.
    "automations": BuiltinGroup(
        "Automations", "make something run by itself, once at a time or every morning (a schedule), or as fixed steps "
        "(a workflow); see, change or delete the user's schedules and workflows",
        (*SCHEDULE_TOOL_NAMES, *WORKFLOW_TOOL_NAMES),
        "Schedules and workflows can only be made in a chat with the user.",
        choose=(frozenset({CREATE_TOOL_NAME, BUILD_TOOL_NAME}), SCHEDULE_OR_WORKFLOW),
    ),
}
_GROUP_OF = {name: key for key, group in BUILTIN_GROUPS.items() for name in group.tools}


def _plain(text: Any) -> str:
    return " ".join(str(text or "").split())


def _is_called(asked: str, *names: str) -> bool:
    """Whether ``asked`` is one of ``names``, whatever the case and spacing."""
    def bare(text: str) -> str:
        return re.sub(r"[^a-z0-9]", "", text.lower())

    return bare(asked) in {bare(name) for name in names}


def absent_group(asked: str) -> BuiltinGroup | None:
    """The built-in group meant by ``asked``, for a run that has none of its tools."""
    return next((group for key, group in BUILTIN_GROUPS.items() if _is_called(asked, key, group.title)), None)


def one_line(description: Any) -> str:
    """A tool's description as one short line: its first sentence, cut at a word."""
    line = _SENTENCE.split(_plain(description), maxsplit=1)[0]
    if len(line) <= _LINE_CHARS:
        return line
    return line[:_LINE_CHARS].rsplit(" ", 1)[0].rstrip(" ,;:.-") + "…"


@dataclass(frozen=True)
class Source:
    """One connector, or one built-in group, with the tools this run has of it."""

    key: str
    title: str
    builtin: bool
    tools: tuple[BaseTool, ...]


def _source_key(tool: Any) -> str | None:
    """Which source ``tool`` belongs to; None when the model always sees it."""
    metadata = getattr(tool, "metadata", None)
    server = metadata.get(META_SERVER) if isinstance(metadata, Mapping) else None
    if isinstance(server, str) and server:
        return server
    return _GROUP_OF.get(getattr(tool, "name", ""))


class ToolCatalogue:
    """The run's tools that are one step away, by connector and group."""

    def __init__(self, tools: Sequence[Any]) -> None:
        grouped: dict[str, list[BaseTool]] = {}
        for tool in tools:
            key = _source_key(tool)
            if key is not None:
                grouped.setdefault(key, []).append(tool)
        self.sources: dict[str, Source] = {}
        # By name, so the same tools always read the same whatever order they opened in.
        for key in sorted(grouped):
            group = BUILTIN_GROUPS.get(key)
            title = group.title if group else re.sub(r"[-_]+", " ", key).strip().title()
            members = tuple(sorted(grouped[key], key=lambda tool: tool.name))
            self.sources[key] = Source(key=key, title=title, builtin=group is not None, tools=members)
        self._by_name = {tool.name: tool for source in self.sources.values() for tool in source.tools}

    @property
    def names(self) -> frozenset[str]:
        """Every tool the model reaches only through ``use_tool``."""
        return frozenset(self._by_name)

    @property
    def connectors(self) -> list[str]:
        """The connectors' titles, for the line that tells the agent they are there."""
        return sorted((s.title for s in self.sources.values() if not s.builtin), key=str.casefold)

    def get(self, name: str) -> BaseTool | None:
        return self._by_name.get(name)

    # -------------------------------------------------------------- discover
    def find_source(self, asked: str) -> Source | None:
        """The source meant by ``asked``: its title or key, whatever the case and spacing."""
        return next((s for s in self.sources.values() if _is_called(asked, s.key, s.title)), None)

    def overview(self) -> str:
        """The connectors and groups with how many tools each has."""
        connectors = [s for s in self.sources.values() if not s.builtin]
        groups = [s for s in self.sources.values() if s.builtin]
        rows = [f"- {s.title}: {len(s.tools)} tools" for s in sorted(connectors, key=lambda s: s.title.casefold())]
        text = "Connectors the user has connected:\n" + ("\n".join(rows) if rows else "none")
        text += "\n\nBuilt in:\n" + "\n".join(f"- {s.title}: {BUILTIN_GROUPS[s.key].about}" for s in groups)
        return text + "\n\nCall again with a source to see its tools."

    @staticmethod
    def _rows(tools: Sequence[BaseTool]) -> str:
        return "\n".join(f"- {tool.name}: {one_line(tool.description)}" for tool in tools)

    def listing(self, source: Source) -> str:
        """One source's tools, a line each."""
        group = BUILTIN_GROUPS.get(source.key)
        between, rule = (group and group.choose) or (frozenset(), "")
        choose = f"\n\n{rule}" if rule and between <= {tool.name for tool in source.tools} else ""
        return f"{source.title}:\n{self._rows(source.tools)}{choose}\n\nLoad the ones you need with load_tools."

    def matching(self, words: str) -> dict[str, list[BaseTool]]:
        """The tools with the most of ``words`` in their name or description, by source key."""
        wanted = [word for word in re.findall(r"\w+", words.lower()) if len(word) > 1]
        scored: list[tuple[int, str, BaseTool]] = []
        for source in self.sources.values():
            for tool in source.tools:
                text = f"{source.title} {tool.name} {tool.description}".lower()
                score = sum(word in text for word in wanted)
                if score:
                    scored.append((score, source.key, tool))
        best = max((score for score, _, _ in scored), default=0)
        found: dict[str, list[BaseTool]] = {}
        for score, key, tool in scored:
            if score == best:
                found.setdefault(key, []).append(tool)
        return found

    def found_listing(self, found: Mapping[str, Sequence[BaseTool]]) -> str:
        """What :meth:`matching` found, a line for each tool under its source."""
        rows = "\n\n".join(f"{self.sources[key].title}:\n{self._rows(tools[:15])}" for key, tools in found.items())
        return f"{rows}\n\nLoad the ones you need with load_tools."

    # ------------------------------------------------------------------ load
    @staticmethod
    def definition(tool: BaseTool) -> dict[str, Any]:
        """What a provider would have been sent for ``tool``: name, description and parameters."""
        return convert_to_openai_tool(tool)["function"]

    def described(self, tool: BaseTool) -> str:
        """``tool``'s whole definition, as the model reads it."""
        return json.dumps(self.definition(tool), ensure_ascii=False, separators=(",", ":"))

    def close_to(self, name: str) -> list[str]:
        """Names like ``name``, for a model that wrote one slightly wrong."""
        parts = {part for part in re.split(r"[^a-z0-9]+", name.lower()) if len(part) > 2}
        scored = [(len(parts & set(re.split(r"[^a-z0-9]+", known.lower()))), known) for known in sorted(self._by_name)]
        return [known for score, known in sorted(scored, key=lambda item: -item[0]) if score][:5]

    # ------------------------------------------------------------------- use
    def readable(self, name: str, arguments: Mapping[str, Any]) -> dict[str, Any]:
        """The arguments with a list or an object that was written as JSON text read as what it is.

        Small models do that, and the tool takes only the list or the object:
        as text it would be refused, over and over. Anything else stays as written.
        """
        read = dict(arguments)
        tool = self._by_name.get(name)
        if tool is None:
            return read
        fields = (self.definition(tool).get("parameters") or {}).get("properties") or {}
        for key, value in arguments.items():
            field = fields.get(key)
            if not isinstance(field, dict) or not isinstance(value, str):
                continue
            # An optional one is written as "this or null".
            kinds = {str(each.get("type")) for each in field.get("anyOf") or [field] if isinstance(each, dict)} - {"null"}
            wanted = {"array": list, "object": dict}.get(kinds.pop()) if len(kinds) == 1 else None
            if wanted is None:
                continue
            try:
                parsed = json.loads(value)
            except ValueError:
                continue
            if isinstance(parsed, wanted):
                read[key] = parsed
        return read

    def problems(self, name: str, arguments: Mapping[str, Any]) -> list[str]:
        """What is wrong with a call's arguments, checked before anybody is asked to approve it."""
        tool = self._by_name.get(name)
        if tool is None:
            return []
        schema = self.definition(tool).get("parameters") or {}
        try:
            errors = sorted(Draft202012Validator(schema).iter_errors(dict(arguments)), key=lambda e: list(map(str, e.path)))
        except SchemaError:  # a server's own schema can be malformed: it judges the call itself
            return []
        if errors:
            return [f"{'.'.join(map(str, error.path)) or 'arguments'}: {error.message[:200]}" for error in errors[:_MAX_PROBLEMS]]
        # Our own tools may know more than a schema can say, such as a moment that has passed.
        if not (isinstance(tool.args_schema, type) and issubclass(tool.args_schema, BaseModel)):
            return []
        try:
            tool.args_schema.model_validate(dict(arguments))
        except ValidationError as exc:
            # An argument the run fills in itself (``tool_call_id``) is not the agent's to give.
            own = [error for error in exc.errors() if not error["loc"] or error["loc"][0] in schema.get("properties", {})]
            return [f"{'.'.join(map(str, error['loc'])) or 'arguments'}: {error['msg'].removeprefix('Value error, ')}"
                    for error in own[:_MAX_PROBLEMS]]
        return []


__all__ = ["BUILTIN_GROUPS", "BuiltinGroup", "Source", "ToolCatalogue", "absent_group", "one_line"]
