"""What a model call's context is made of: instructions, tools, skills, sub-agents, messages.

The context gauge shows how full the window is — the provider's own count of
the prompt (``input_tokens``), which is exactly what the agent received. This
module answers the next question: *what* fills it. It sorts everything a call
carried into a fixed set of parts and measures each, so the panel can show the
system prompt, the tool definitions, the skills, the sub-agents, the memory
and the conversation side by side.

**Where the payload is read.** Not from the ``ModelRequest`` the usage
middleware sees: deepagents splices user middleware ahead of its own tail, so
the skills list and the memory are appended to the system prompt *after* our
middleware has run. The payload is read where it is final — the chat model's
``on_chat_model_start`` callback (``harness.middlewares.first_token``), which
gets the exact messages and the bound tools the provider is sent.

**How it is measured.** The provider counts the prompt as one number. Each
part is counted approximately (``count_tokens_approximately`` — characters
over four, plus per-message overhead), and the provider's exact total is then
split in those proportions, so the parts always add up to the real count.

**How the system prompt is split.** deepagents appends each section as its own
content block (``append_to_system_message``), so the first block is the
agent's composed prompt and every later block is one middleware's section,
recognised by its own opening text. The first block is split further with the
two texts the agent itself put in it (``PromptLayout``): its own instructions
lead it, the user's personalization closes it, and everything between is the
platform's sections (``harness.prompt_engineering.composer``).
"""
from __future__ import annotations

import math
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.messages.utils import count_tokens_approximately

from core.logging import get_logger

logger = get_logger(__name__)

#: Every part a context is sorted into, in the order the panel lists them.
PARTS: tuple[str, ...] = (
    "instructions",     # the agent's own instructions (AGENT.md, the builder's prompt)
    "platform",         # the platform's sections: working method, workspace, citations…
    "personalization",  # the user's preset and custom instructions
    "memory",           # the agent's long-term memory, and the memory tools
    "skills",           # the skills list, and the skill tools
    "subagents",        # the sub-agent list, their tools, and what they reported back
    "tools",            # the built-in tool definitions
    "mcp",              # the tool definitions of the user's MCP servers
    "messages",         # what the user wrote
    "replies",          # what the agent answered, tool calls included
    "tool_results",     # what tools returned
    "summary",          # the summary that replaced older turns after a compaction
)

#: deepagents' sub-agent tools: the blocking ``task`` and the async task set.
SUBAGENT_TOOLS = frozenset({
    "task", "start_async_task", "check_async_task", "update_async_task", "cancel_async_task", "list_async_tasks",
})
#: The tools that read and write the agent's long-term memory.
MEMORY_TOOLS = frozenset({"remember", "forget", "memory_search"})
#: The tools that manage skills.
SKILL_TOOLS = frozenset({"create_skill"})

#: How each section deepagents appends to the system prompt opens.
_SKILLS_OPENING = "## Skills System"
_MEMORY_OPENING = "<agent_memory>"
_SUBAGENT_MARKERS = ("Available subagent types:", "Available async subagent types:")


@dataclass(frozen=True)
class PromptLayout:
    """The texts an agent put in its own system prompt, so the first block can be split.

    ``mcp_tools`` names this run's MCP tools (their tool objects carry the
    server key; the provider payload does not).
    """

    instructions: str = ""
    personalization: str = ""
    mcp_tools: frozenset[str] = field(default_factory=frozenset)


def _text_tokens(text: str) -> int:
    """Characters over four — the same estimate ``count_tokens_approximately`` uses."""
    return math.ceil(len(text) / 4) if text else 0


def _block_texts(message: SystemMessage) -> list[str]:
    """The system message's content as its blocks' texts (a plain string is one block)."""
    content = message.content
    if isinstance(content, str):
        return [content]
    texts = []
    for block in content or []:
        if isinstance(block, str):
            texts.append(block)
        elif isinstance(block, Mapping) and isinstance(block.get("text"), str):
            texts.append(block["text"])
    return texts


def _system_parts(message: SystemMessage, layout: PromptLayout, out: dict[str, float]) -> None:
    """Sort the system prompt: the agent's composed prompt, then each appended section."""
    blocks = _block_texts(message)
    if not blocks:
        return
    base, appended = blocks[0], blocks[1:]
    own = layout.instructions.strip()
    if own and base.startswith(own):
        out["instructions"] += _text_tokens(own)
        base = base[len(own):]
    personal = layout.personalization.strip()
    if personal and personal in base:
        out["personalization"] += _text_tokens(personal)
        base = base.replace(personal, "", 1)
    out["platform"] += _text_tokens(base.strip())
    for text in appended:
        stripped = text.lstrip()
        if stripped.startswith(_SKILLS_OPENING):
            out["skills"] += _text_tokens(text)
        elif stripped.startswith(_MEMORY_OPENING):
            out["memory"] += _text_tokens(text)
        elif any(marker in text for marker in _SUBAGENT_MARKERS):
            out["subagents"] += _text_tokens(text)
        else:
            out["platform"] += _text_tokens(text)


def tool_name(tool: Any) -> str | None:
    """A tool's name, whether a tool object or a provider-format dict."""
    if isinstance(tool, Mapping):
        function = tool.get("function")
        if isinstance(function, Mapping) and isinstance(function.get("name"), str):
            return function["name"]
        name = tool.get("name")
        return name if isinstance(name, str) else None
    name = getattr(tool, "name", None)
    return name if isinstance(name, str) else None


def _tool_part(name: str | None, layout: PromptLayout) -> str:
    if name in SUBAGENT_TOOLS:
        return "subagents"
    if name in MEMORY_TOOLS:
        return "memory"
    if name in SKILL_TOOLS:
        return "skills"
    if name and name in layout.mcp_tools:
        return "mcp"
    return "tools"


def _message_part(message: BaseMessage) -> str | None:
    """The part a conversation message belongs to (``None`` for a system message)."""
    if isinstance(message, SystemMessage):
        return None
    if isinstance(message, AIMessage):
        return "replies"
    if isinstance(message, ToolMessage):
        return "subagents" if message.name in SUBAGENT_TOOLS else "tool_results"
    if isinstance(message, HumanMessage):
        kwargs = message.additional_kwargs or {}
        if kwargs.get("lc_source") == "summarization":
            return "summary"
        if kwargs.get("deepagents_notification") or kwargs.get("lc_source"):
            return "subagents"  # a background task reporting back
    return "messages"


def measure(messages: Sequence[Any], tools: Iterable[Any] | None, layout: PromptLayout | None) -> dict[str, float]:
    """Approximate tokens per part of one call's payload (unscaled)."""
    layout = layout or PromptLayout()
    out: dict[str, float] = dict.fromkeys(PARTS, 0.0)
    for message in messages:
        if not isinstance(message, BaseMessage):
            continue
        if isinstance(message, SystemMessage):
            _system_parts(message, layout, out)
            continue
        part = _message_part(message)
        if part is not None:
            out[part] += count_tokens_approximately([message])
    for tool in tools or ():
        out[_tool_part(tool_name(tool), layout)] += count_tokens_approximately([], tools=[tool])
    return out


def scale(raw: Mapping[str, float], total: int) -> list[dict[str, Any]]:
    """Split the provider's exact ``total`` in the proportions of ``raw``.

    Returns ``[{"part", "tokens"}]`` for the non-empty parts, in ``PARTS``
    order, summing exactly to ``total`` (the rounding remainder goes to the
    largest part). Empty when nothing was measured.
    """
    weight = sum(max(v, 0.0) for v in raw.values())
    if weight <= 0 or total <= 0:
        return []
    shares = {part: int(total * max(raw.get(part, 0.0), 0.0) / weight) for part in PARTS}
    remainder = total - sum(shares.values())
    if remainder:
        largest = max(PARTS, key=lambda part: raw.get(part, 0.0))
        shares[largest] += remainder
    return [{"part": part, "tokens": shares[part]} for part in PARTS if shares[part] > 0]


def breakdown(
    messages: Sequence[Any], tools: Iterable[Any] | None, layout: PromptLayout | None, total: int
) -> list[dict[str, Any]]:
    """The call's context by part, adding up to ``total`` (the provider's prompt count).

    Never raises: a payload it cannot read gives no breakdown, never a failed call.
    """
    try:
        return scale(measure(messages, tools, layout), total)
    except (AttributeError, TypeError, ValueError) as exc:
        logger.warning("context_breakdown_skipped", "Could not break a model call's context down",
                       error_type=type(exc).__name__)
        return []
