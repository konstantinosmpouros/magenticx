"""Building a deep agent's system prompt.

The counterpart to ``harness/tools``: that package decides which tools a run
has, this one decides what the run is *told* it has. The two are driven by the
same flags, so the prompt can never advertise a mount or a verb the run lacks.

    from harness.prompt_engineering import PromptContext, compose_system_prompt

    prompt = compose_system_prompt(agent_instructions, PromptContext(...))

Scope is deliberately narrow. Only what is true of *every* deep agent lives
here — how sources rank and the default working method, the workspace layout,
the platform verbs, memory, how to read the ``<context>`` line each new
message carries. Anything that depends on how one agent
is built (its scope, which sub-agent does what, its quality bar) stays in that
agent's own instructions, which this package appends to and never rewrites;
the precedence statement in ``method_prompt`` lets those instructions override
the platform's working habits, never its facts.
"""
from harness.prompt_engineering.composer import (
    compose_system_prompt,
    compose_task_prompt,
    describe_sections,
    platform_sections,
    task_sections,
)
from harness.prompt_engineering.context import PromptContext

__all__ = [
    "PromptContext",
    "compose_system_prompt",
    "compose_task_prompt",
    "describe_sections",
    "platform_sections",
    "task_sections",
]
