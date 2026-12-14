"""Slash-command catalog DTOs (plan 35): what the composer's ``/`` menu lists."""
from typing import List, Literal, Optional

from pydantic import BaseModel


class CommandOut(BaseModel):
    """One command for one agent. ``available`` false keeps it listed, with the reason.

    An ``agent`` command (plan 50 §3.8) names the platform agent that answers
    its turn: ``agent`` (its slug) and ``agentName`` (its label, for the menu).
    """

    name: str
    kind: Literal["action", "prompt", "agent"]
    description: str
    argumentHint: str = ""
    readOnly: bool = False
    source: str = "builtin"
    available: bool = True
    unavailableReason: Optional[str] = None
    agent: Optional[str] = None
    agentName: Optional[str] = None


class CommandListResponse(BaseModel):
    """Bridge ← agents: the commands for one (user, agent)."""

    agentSlug: str
    commands: List[CommandOut]
