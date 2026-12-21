"""Deep Research's tools and research session (plan 06).

``session.py`` holds the run (budget, plan, source ledger, card events),
``tool.py`` the four card tools, ``presets.py`` the depth budgets and report
templates, ``labels.py`` the session's fixed questions in seven languages,
``policy.py`` the user's source rules and ``trust.py`` hostnames and trust
tiers. The middlewares around them live in ``harness.middlewares.research``.
"""
from harness.tools.deep_research.policy import POLICY_CONTEXT_KEY, ResearchPolicy, parse_policy
from harness.tools.deep_research.presets import (
    DEFAULT_DEPTH,
    DEFAULT_TEMPLATE,
    DEPTHS,
    TEMPLATES,
    research_budget,
)
from harness.tools.deep_research.session import (
    CARD_TOOL_NAMES,
    CLARIFY_TOOL_NAME,
    FILE_TOOL_NAMES,
    FINISH_TOOL_NAME,
    NOTE_TOOL_NAME,
    PLAN_TOOL_NAME,
    ResearchSession,
    forget_research_session,
    research_session_for,
)
from harness.tools.deep_research.tool import build_research_tools
from harness.tools.deep_research.trust import normalise_host, tier_of

__all__ = [
    "CARD_TOOL_NAMES",
    "CLARIFY_TOOL_NAME",
    "DEFAULT_DEPTH",
    "DEFAULT_TEMPLATE",
    "DEPTHS",
    "FILE_TOOL_NAMES",
    "FINISH_TOOL_NAME",
    "NOTE_TOOL_NAME",
    "PLAN_TOOL_NAME",
    "POLICY_CONTEXT_KEY",
    "TEMPLATES",
    "ResearchPolicy",
    "ResearchSession",
    "build_research_tools",
    "forget_research_session",
    "normalise_host",
    "parse_policy",
    "research_budget",
    "research_session_for",
    "tier_of",
]
