"""``discover_tools``, ``load_tools`` and ``use_tool``: how an agent reaches a tool it does not see.

Their definitions are the same for every user and every run. They come before
the whole conversation in what a provider caches, so a connector added, removed
or changed must never show in them; what the user has is only in their results
and in the ``<context>`` line of a message
(``harness.middlewares.tools_on_demand``).

A ``use_tool`` call that is right never runs here: the middleware has already
turned it into the call it stands for. What reaches this ``use_tool`` is a call
that cannot run, and the answer says why, with the tool's definition, so the
next one can.
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from langchain_core.tools import StructuredTool, ToolException
from pydantic import BaseModel, Field

from harness.tools.on_demand.catalogue import BUILTIN_GROUPS, ToolCatalogue
from harness.tools.on_demand.names import DISCOVER_TOOLS_NAME, LOAD_TOOLS_NAME, USE_TOOL_NAME

#: The most definitions one call may bring: a whole connector would be the cost this avoids.
MAX_LOADED = 10

_GROUPS = "; ".join(f"{group.title} ({group.about})" for group in BUILTIN_GROUPS.values())

_DISCOVER = (
    "Find tools you have but do not see. Beyond the tools listed to you, the user's connected services (mail, calendar, "
    "files, code, notes, web search and others) each bring tools of their own, and so do these built-in groups: "
    f"{_GROUPS}. "
    "Call it without arguments to see which services are connected now, with `source` for one service's or group's "
    "tools, or with `words` to look in all of them. Use it whenever the user names a service, wants something no tool "
    "you see can do, or asks what you have access to. Never say you cannot reach something before you have looked here."
)
_LOAD = (
    "Get the full description and parameters of tools found with discover_tools, by their exact names, before you use "
    "them. Load the ones the task needs, together. A loaded tool stays known for the rest of the conversation."
)
_USE = (
    "Run a tool you loaded with load_tools: its exact name, and its own arguments as load_tools described them. "
    "Tools listed to you directly are called directly, not through this."
)


class _DiscoverArgs(BaseModel):
    source: str = Field("", max_length=100, description="One service or group, by its name: Gmail, Canvas. Empty for all.")
    words: str = Field("", max_length=200, description="Words to look for in every tool's name and description, in English.")


class _LoadArgs(BaseModel):
    names: list[str] = Field(min_length=1, max_length=MAX_LOADED, description="Exact tool names from discover_tools.")


class _UseArgs(BaseModel):
    name: str = Field(max_length=64, description="The tool's exact name.")
    arguments: dict[str, Any] = Field(default_factory=dict, description="The tool's own arguments, as an object.")


def _not_there(catalogue: ToolCatalogue, name: str) -> str:
    close = catalogue.close_to(name)
    hint = f" Close to it: {', '.join(close)}." if close else ""
    return f"There is no tool named {name!r} here now.{hint} See what there is with {DISCOVER_TOOLS_NAME}."


def build_on_demand_tools(catalogue: ToolCatalogue) -> list[StructuredTool]:
    """The three tools over one run's catalogue, always in this order."""

    def _seen(counts: Mapping[str, int]) -> dict[str, Any]:
        """What the user is shown of a look: the services and groups, with how many tools."""
        return {"found": [{"id": key, "title": catalogue.sources[key].title, "builtin": catalogue.sources[key].builtin,
                           "tools": count} for key, count in counts.items()]}

    async def _discover(source: str = "", words: str = "") -> tuple[str, dict[str, Any]]:
        everything = {key: len(found.tools) for key, found in catalogue.sources.items()}
        if source.strip():
            found = catalogue.find_source(source)
            if found is not None:
                return catalogue.listing(found), _seen({found.key: len(found.tools)})
            group = BUILTIN_GROUPS.get(source.strip().lower())
            if group is not None:
                return group.absent, _seen({})
            return f"{source.strip()} is not connected.\n\n{catalogue.overview()}", _seen({})
        if words.strip():
            matches = catalogue.matching(words)
            if matches:
                return catalogue.found_listing(matches), _seen({key: len(tools) for key, tools in matches.items()})
            return f"No tool matches {words!r}.\n\n{catalogue.overview()}", _seen({})
        return catalogue.overview(), _seen(everything)

    async def _load(names: list[str]) -> str:
        parts = []
        for name in dict.fromkeys(names):
            tool = catalogue.get(name)
            parts.append(catalogue.described(tool) if tool is not None else _not_there(catalogue, name))
        return "\n".join(parts) + f"\n\nRun them with {USE_TOOL_NAME}."

    async def _use(name: str, arguments: dict[str, Any] | None = None) -> str:
        tool = catalogue.get(name)
        if tool is None:
            raise ToolException(f"{_not_there(catalogue, name)} A tool that is listed to you is called directly.")
        wrong = "\n".join(f"- {problem}" for problem in catalogue.problems(name, arguments or {}))
        raise ToolException(f"Not run, the arguments do not fit:\n{wrong}\nThe tool:\n{catalogue.described(tool)}")

    return [
        StructuredTool.from_function(coroutine=_discover, name=DISCOVER_TOOLS_NAME, description=_DISCOVER, args_schema=_DiscoverArgs,
                                     response_format="content_and_artifact"),
        StructuredTool.from_function(coroutine=_load, name=LOAD_TOOLS_NAME, description=_LOAD, args_schema=_LoadArgs),
        StructuredTool.from_function(coroutine=_use, name=USE_TOOL_NAME, description=_USE, args_schema=_UseArgs),
    ]


__all__ = ["MAX_LOADED", "build_on_demand_tools"]
