"""The discovery namespace for LangGraph agents (Python classes built on ``LangGraphAgent``).

``utils.agents._discover_python_agents`` registers every ``LangGraphAgent``
subclass this package exposes, so a new agent lives in ``<agent_name>/`` and is
imported here. None ships today: the HR, Orthodox and Retail agents were
removed by plan 47 (phase 4); the abstraction stays for the agents to come.
"""
