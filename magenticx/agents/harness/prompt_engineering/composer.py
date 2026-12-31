"""Assemble a deep agent's system prompt: the agent's instructions, plus ours.

The instructions are the base and stay first. Everything this module adds is
appended after them, so a user-authored agent keeps its own voice at the top of
the prompt and gains a factual description of what it is underneath.

Section order is fixed here rather than at each call site, so there is exactly
one answer to "what does the prompt look like":

1. the agent's own instructions (``AGENT.md``, or a code agent's constant)
2. how to work — which source wins (the one precedence statement), then the
   working method: goal, what exists, when to ask, effort, tools, checks, stop
3. the workspace — which mounts exist, which refuse writes; then what the
   user sees — none of that machinery (paths, tools, these instructions)
   then the tools it does not see and how it reaches them (plan 59), and the
   part of the conversation a compaction folded away (``look_back``)
4. the platform verbs — ``view_image`` / ``present_artifact`` / ``render_chart``,
   the sandbox, and background delegation (``start_async_task``) when the
   agent has sub-agents
5. documents — when to make a canvas document, a file, or just answer, and
   how to edit a document the user edits too (plan 44)
6. citations — how to cite the ``[src:ID]`` sources a search tool returns
7. efficient file work
8. when to write between tool calls — one sentence before the work, then the answer
9. messages the user sends while the agent works (steering)
10. the app the user is in — its pages, and what the mobile app lacks
11. long-term memory
12. personalization — the user's preset + custom instructions

Stable first, per-user last. 1-11 depend only on the agent and the run's
flags, so that prefix is the same for every user of an agent and a provider
can cache it across users; 12 differs per user, so it comes after them.
deepagents' middleware appends its own text (the to-do list, skills, the
memory index) after all of this at request time.

**Nothing here changes from call to call — there is no clock in the system
prompt.** A provider caches the request's prefix (tools, system prompt, then
the conversation), so a time stamp here would invalidate the cache for the
whole history behind it every minute. The time rides each run's new user
message instead, as a ``<context>`` line (``harness.prompt_engineering.
local_time``), stored in the checkpoint with that message; ``method_prompt``
explains the convention in stable words. The app a message was sent from rides
the same line, for the same reason: 10 covers both apps and never changes.

Every section returns "" when its feature is off, so an agent with nothing
enabled composes to exactly its own instructions.
"""
from __future__ import annotations

from harness.prompt_engineering.context import PromptContext
from harness.prompt_engineering.prompts.capabilities_prompt import capabilities_prompt
from harness.prompt_engineering.prompts.citations_prompt import citations_prompt
from harness.prompt_engineering.prompts.discretion_prompt import discretion_prompt
from harness.prompt_engineering.prompts.documents_prompt import documents_prompt
from harness.prompt_engineering.prompts.efficiency_prompt import efficiency_prompt
from harness.prompt_engineering.prompts.filesystem_prompt import filesystem_prompt
from harness.prompt_engineering.prompts.look_back_prompt import look_back_prompt
from harness.prompt_engineering.prompts.memory_prompt import memory_prompt
from harness.prompt_engineering.prompts.method_prompt import method_prompt
from harness.prompt_engineering.prompts.on_demand_prompt import on_demand_prompt
from harness.prompt_engineering.prompts.parent_prompt import parent_prompt
from harness.prompt_engineering.prompts.platform_prompt import platform_prompt
from harness.prompt_engineering.prompts.progress_prompt import progress_prompt
from harness.prompt_engineering.prompts.steering_prompt import steering_prompt

#: The stable platform sections, in composition order. A section is
#: `(name, builder)`; the name is what `describe_sections` reports, which is
#: what makes "why does this agent's prompt say X" answerable without
#: re-deriving the order. Personalization follows them (see
#: `platform_sections`).
_SECTIONS = (
    ("method", method_prompt),
    ("filesystem", filesystem_prompt),
    ("discretion", discretion_prompt),
    ("on_demand", on_demand_prompt),
    ("look_back", look_back_prompt),
    ("capabilities", capabilities_prompt),
    ("documents", documents_prompt),
    ("citations", citations_prompt),
    ("efficiency", efficiency_prompt),
    ("progress", progress_prompt),
    ("steering", steering_prompt),
    ("platform", platform_prompt),
    ("memory", memory_prompt),
)


def platform_sections(context: PromptContext) -> list[tuple[str, str]]:
    """The non-empty platform sections for this run, in order, with their names.

    The stable sections first; then the user's personalization, the only
    per-user text we add, so everything above it stays one cacheable prefix
    for every user of the agent. No section depends on the clock.
    """
    out = [(name, text) for name, build in _SECTIONS if (text := build(context))]
    if context.personalization:
        out.append(("personalization", context.personalization))
    return out


def compose_system_prompt(instructions: str | None, context: PromptContext) -> str:
    """Return the agent's full system prompt for this run.

    ``instructions`` is the agent's own — it leads, and is never rewritten or
    trimmed. Passing nothing is legitimate (a run with no authored prompt) and
    yields the platform sections alone.
    """
    parts = [text for _, text in platform_sections(context)]
    base = (instructions or "").strip()
    if base:
        parts.insert(0, base)
    return "\n\n".join(parts)


#: What a background sub-agent task adds to its own instructions. Not the main
#: agent's whole set: the workspace, the platform verbs (``present_artifact``
#: is ignored from a sub-agent) and memory are the main agent's; a task gets
#: the same working method and precedence as the main agent, in its sub-agent
#: wording (its goal is its brief, it cannot ask the user), how to talk with the
#: agent that started it, how to cite what it
#: searched (its result keeps the markers, so the orchestrator can carry them
#: into its answer), how to work with the shared files and how to narrate for
#: its task panel.
_TASK_SECTIONS = (
    ("method", method_prompt),
    ("parent", parent_prompt),
    ("on_demand", on_demand_prompt),
    ("look_back", look_back_prompt),
    ("citations", citations_prompt),
    ("efficiency", efficiency_prompt),
    ("progress", progress_prompt),
)


def task_sections(context: PromptContext) -> list[tuple[str, str]]:
    """The non-empty sections a background task's prompt gets, in order.

    No clock here either: a task researching "this week" reads the date from
    the ``<context>`` line on its brief, in the user's zone it inherited.
    """
    return [(name, text) for name, build in _TASK_SECTIONS if (text := build(context))]


def compose_task_prompt(instructions: str | None, context: PromptContext) -> str:
    """A background task's system prompt: its own instructions (already with
    its delegation section, if it delegates), then the task sections."""
    parts = [text for _, text in task_sections(context)]
    base = (instructions or "").strip()
    if base:
        parts.insert(0, base)
    return "\n\n".join(parts)


def describe_sections(context: PromptContext) -> list[str]:
    """Names of the sections this run would append. For logging, not for prompts."""
    return [name for name, _ in platform_sections(context)]


__all__ = ["compose_system_prompt", "compose_task_prompt", "describe_sections", "platform_sections", "task_sections"]
