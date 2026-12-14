"""The Workflow builder agent (plan 50 R10): ``/workflow`` turns a description into a draft.

Imports only. The class is in ``agent``, its model slot in ``models``, its
tools and build session in ``tools``, the owner's MCP tool listing in
``mcp_listing`` and its prompt in ``system_prompts``.
"""
from deep_agents.workflow_builder.agent import WorkflowBuilderAgent

__all__ = ["WorkflowBuilderAgent"]
