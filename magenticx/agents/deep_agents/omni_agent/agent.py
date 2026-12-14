"""Omni's agent class: identity, its gates and sub-agents, and how it is built.

Its prompts live in ``system_prompts``, its approval gates in ``gates`` and its
sub-agent tree in ``subagents``; the package's ``__init__`` only imports it.
"""
from typing import Any

from deepagents import SubAgent

from core.settings import settings
from deep_agents.omni_agent.gates import HITL_GATED_TOOLS
from deep_agents.omni_agent.subagents import omni_subagents
from deep_agents.omni_agent.system_prompts import OMNI_INSTRUCTIONS
from harness.abstractions import DeepAgent


class OmniAgent(DeepAgent):
    """
    General-purpose autonomous agent with research, writing, and file-management
    capabilities.

    Demonstrates the full ``DeepAgent`` lifecycle:
    - ``instructions``         — static system prompt (class attribute); the base
                                 appends the memory block when ``use_memory`` is on
    - ``/memories/AGENTS.md``  — per-(user, agent) memory index + ``entries/``,
                                 mounted only when ``use_memory`` is on
    - ``/skills/``             — per-(user, agent) assigned skills, populated from
                                 the user's pool via the Skills tab Manage view
    - ``register_subagents()`` — declares researcher + writer sub-agents
    - ``register_agent()``     — calls ``build_deep_agent()`` (base assembler)
    """

    name = "omni-agent-v1"
    agent_id = "Omni-Agent v1"
    label = "Omni"
    version = "1.0.0"
    description = "General-purpose agent for research, writing, and file management"
    icon = "BrainCircuit"

    # Static system prompt, loaded via create_deep_agent(system_prompt=...). The
    # base appends memory-usage instructions when use_memory is on — this prompt
    # itself stays memory-free so a memory-off run never advertises /memories/.
    instructions = OMNI_INSTRUCTIONS

    # Declared, not passed at register_agent() time: the Agents tab reports the
    # always-gated tools from the class, which it can read without building the
    # agent. Passing these as an argument made them invisible to that listing,
    # so the UI showed four of them as ungated and user-toggleable when every
    # call was in fact pausing for approval.
    hitl_gates = HITL_GATED_TOOLS

    # ------------------------------------------------------------------
    # Sub-agents
    # ------------------------------------------------------------------
    def register_subagents(self) -> list[SubAgent]:
        return omni_subagents(self.skills_paths)

    # ------------------------------------------------------------------
    # Main agent
    # ------------------------------------------------------------------
    @classmethod
    def main_model_spec(cls) -> str:
        """The configured main model (``OMNI_MAIN_MODEL``)."""
        return settings.deep_agents.omni.main_model

    def register_agent(self) -> Any:
        omni = settings.deep_agents.omni
        return self.build_deep_agent(
            model=omni.main_model,
            system_prompt=self.instructions,
            subagents=self.sub_agents,
        )
