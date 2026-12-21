"""Deep Research's four report formats (plan 06 §3.3): one prompt module each.

Imports only. Each module holds the instructions for one format, appended to
the system prompt once the user chose it (``ResearchFormatMiddleware``).
They are part of the agent, not user content, so they are not skills.
"""
from deep_agents.deep_research.templates.annotated_bibliography import ANNOTATED_BIBLIOGRAPHY
from deep_agents.deep_research.templates.comparison_matrix import COMPARISON_MATRIX
from deep_agents.deep_research.templates.decision_memo import DECISION_MEMO
from deep_agents.deep_research.templates.executive_summary import EXECUTIVE_SUMMARY

__all__ = ["ANNOTATED_BIBLIOGRAPHY", "COMPARISON_MATRIX", "DECISION_MEMO", "EXECUTIVE_SUMMARY"]
