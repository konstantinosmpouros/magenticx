"""Model slots: every place in an agent's tree a model runs, and the user's per-slot choice (plan 47 §3.5).

A slot is ``main`` (the agent itself) or a sub-agent's path in the tree
(``researcher``, ``general-purpose/researcher``). Its default is the model the
agent declares there; a sub-agent that declares none runs on the model of the
node above it. The user's overrides arrive in the run context as
``model_overrides`` (``{"<slot>": "<spec>"}``, bridge → agents, already checked
against the user's offered models) and are applied when the tree is built:
an overridden node runs on the override, and a node below it that declares
no model of its own follows it, exactly as it follows a default.
"""
from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from core.logging import get_logger
from harness.models.spec import InvalidModelSpec, parse_spec

logger = get_logger(__name__)

MAIN_SLOT = "main"
#: A slot name: ``main`` or a ``/``-joined sub-agent path (names are free text,
#: so a segment is anything but a slash or a control character). It is only
#: ever compared with the tree's own paths, never used as a file path.
_SLOT = re.compile(r"^[^/\x00-\x1f]{1,128}(/[^/\x00-\x1f]{1,128}){0,9}$")
MAX_OVERRIDES = 64


@dataclass(frozen=True)
class ModelSlot:
    """One model slot of an agent tree, before any user override."""

    slot: str
    label: str
    default_spec: str

    def to_wire(self) -> dict[str, str]:
        """The ``GET /agents/{user_id}/{slug}/model-slots`` row."""
        return {"slot": self.slot, "label": self.label, "default_spec": self.default_spec}


def parse_model_overrides(raw: Any) -> dict[str, str]:
    """The run context's ``model_overrides``, validated; a malformed entry is dropped (and logged)."""
    if not isinstance(raw, Mapping):
        return {}
    overrides: dict[str, str] = {}
    dropped = 0
    for slot, spec in list(raw.items())[:MAX_OVERRIDES]:
        if not isinstance(slot, str) or not _SLOT.match(slot) or not isinstance(spec, str):
            dropped += 1
            continue
        try:
            overrides[slot] = parse_spec(spec).spec
        except InvalidModelSpec:
            dropped += 1
    if dropped:
        logger.warning("model_overrides_dropped", "Dropped malformed model overrides from the run context",
                       dropped=dropped)
    return overrides


__all__ = ["MAIN_SLOT", "ModelSlot", "parse_model_overrides"]
