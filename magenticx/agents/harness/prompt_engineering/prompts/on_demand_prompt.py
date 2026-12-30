"""Where the tools are that the model does not see (plan 59).

The three tools' own descriptions say how they work. This section keeps what no
description can: that the other sections name some of those tools, and what the
agent answers from when it is asked what it has. It is the same text in every
run, whatever is connected: a word about one connector here would throw away
the cached prompt of every conversation the day it is added or removed. What is
connected stands in the ``<context>`` line of a message instead.
"""
from __future__ import annotations

from harness.prompt_engineering.context import PromptContext

_SECTION = """\
## Tools You Do Not See

The tools listed to you are the ones you need all the time. You have more:
`discover_tools` shows them, `load_tools` tells you how one is used, and
`use_tool` runs it. A message's `<context>` line names the services connected
now; the latest one that does is right.
- A tool that these instructions or a message name and you do not see is one of
  them. Load it by its name, no need to look for it first.
- When you are asked what you have access to, those services are the answer
  first, with what you can do yourself after them. Name them as the user knows
  them, never by the names of tools.
- Load all the tools a step needs in one call, and do not load one twice.
- Speak of what you do, never of finding, loading or running a tool: the user
  sees only the action itself."""


def on_demand_prompt(context: PromptContext) -> str:
    """The section, for an agent whose tool list is fixed; empty for the others."""
    return _SECTION if context.tools_on_demand else ""


__all__ = ["on_demand_prompt"]
