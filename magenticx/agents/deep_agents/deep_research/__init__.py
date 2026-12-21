"""Deep Research (plan 06): ``/research`` turns a question into a cited report.

Imports only. The class is in ``agent``, its model slot in ``models``, its
prompt in ``system_prompts`` and its report formats in ``templates``.
"""
from deep_agents.deep_research.agent import DeepResearchAgent

__all__ = ["DeepResearchAgent"]
