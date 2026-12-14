"""The Workflow builder's model slot (plan 50 D4).

One slot, ``main`` ("Workflow builder"), with no default of its own: the bridge
fills it with the user's default chat model unless they chose one for this
agent in Settings (a per-slot override, as for every agent).
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from harness.models.slots import ModelSlot

#: The agent's only model slot; the bridge fills it (plan 50 D4).
MAIN_SLOT = ModelSlot(slot="main", label="Workflow builder", default_spec="")


def main_spec(model_overrides: Mapping[str, Any]) -> str | None:
    """The model spec the bridge put in the ``main`` slot, or None when it is empty."""
    spec = model_overrides.get(MAIN_SLOT.slot)
    return spec if isinstance(spec, str) and spec else None


__all__ = ["MAIN_SLOT", "main_spec"]
