"""Omni's sub-agent tree: the general-purpose helper, the researcher and the
writer, each able to hand work two levels further down (helper, sub-helper).

The agent class only asks for this tree (``register_subagents``); the specs,
their models and their prompts are declared here.
"""
from collections.abc import Sequence
from typing import Any

from deepagents import SubAgent
from deepagents.middleware.subagents import GENERAL_PURPOSE_SUBAGENT

from core.settings import settings
from deep_agents.omni_agent.system_prompts import RESEARCHER_SYSTEM_PROMPT, WRITER_SYSTEM_PROMPT
from harness.abstractions.subagent_tree import SUBAGENTS_KEY, subagent


def _helpers() -> list[dict[str, Any]]:
    """The general-purpose helpers each Omni sub-agent can delegate to.

    Every sub-agent may hand a self-contained piece of its work to a ``helper``
    (two levels below Omni), which may hand one more piece to a
    ``sub-helper`` (three levels below — the most nesting allows, so it does
    the work itself). Distinct names per level: a name may not repeat down a
    branch. Models and tools are inherited from the agent above; every
    hand-off still goes through the ``start_async_task`` approval gate.
    """
    prompt = GENERAL_PURPOSE_SUBAGENT["system_prompt"]
    return [
        subagent(
            "helper",
            (
                "A general-purpose helper for one self-contained piece of your task "
                "(looking something up, drafting a section, checking a result). Give it "
                "everything it needs in the description; it returns its result to you. "
                "It can split its own work once more."
            ),
            prompt,
            subagents=[
                subagent(
                    "sub-helper",
                    (
                        "A general-purpose helper for one small, self-contained piece of your "
                        "task. Give it everything it needs; it does the work itself and returns "
                        "the result."
                    ),
                    prompt,
                ),
            ],
        ),
    ]


def omni_subagents(skills_paths: Sequence[str]) -> list[SubAgent]:
    """Omni's three sub-agents, each with its helpers below it.

    ``skills_paths`` are the skills assigned to Omni; the general-purpose
    sub-agent gets them too, so a hand-off can use the same skills.
    """
    omni = settings.deep_agents.omni
    # deepagents' general-purpose sub-agent, declared here (same description
    # and prompt) so it too can delegate; the build adds it otherwise.
    general_purpose: dict[str, Any] = {
        **GENERAL_PURPOSE_SUBAGENT,
        "model": omni.main_model,
        SUBAGENTS_KEY: _helpers(),
    }
    if skills_paths:
        general_purpose["skills"] = list(skills_paths)
    return [
        general_purpose,
        # No `tools` key: the researcher inherits the tools Omni's run has
        # (its search and MCP tools among them). An explicit `tools=[]`
        # meant "no tools", so the sub-agent described as the one that looks
        # things up had nothing to look them up with.
        SubAgent(
            model=omni.researcher_model,
            name="researcher",
            description=(
                "Finds and checks facts across several sources and returns "
                "the findings with their sources and what is still open."
            ),
            system_prompt=RESEARCHER_SYSTEM_PROMPT,
            **{SUBAGENTS_KEY: _helpers()},
        ),
        # The writer works from the brief and the shared files alone, so it
        # keeps the file tools every node gets and nothing else.
        SubAgent(
            model=omni.writer_model,
            name="writer",
            description=(
                "Turns a brief and findings into a finished document in "
                "/conversation/output/ and returns its path."
            ),
            system_prompt=WRITER_SYSTEM_PROMPT,
            tools=[],
            **{SUBAGENTS_KEY: _helpers()},
        ),
    ]
