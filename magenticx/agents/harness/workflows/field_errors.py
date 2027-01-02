"""What a wrong field in a workflow is told: which fields exist there, and where this one belongs.

Pydantic says "Extra inputs are not permitted". An agent that reads that takes the
thing for impossible ("a tool step cannot have arguments") instead of looking for
the right place. So an unknown or misplaced field is answered with the real names,
taken from the models themselves.
"""
from __future__ import annotations

import difflib
from collections.abc import Mapping, Sequence
from typing import Any, get_args

from pydantic import BaseModel


def _models_in(annotation: Any) -> list[type[BaseModel]]:
    """Every model an annotation can hold: itself, in a list, in a union."""
    if isinstance(annotation, type) and issubclass(annotation, BaseModel):
        return [annotation]
    return [model for part in get_args(annotation) for model in _models_in(part)]


def _model_at(model: type[BaseModel], loc: Sequence[Any]) -> type[BaseModel] | None:
    """The model ``loc`` leads to, or None where it is not one known model (a union, a plain object)."""
    for part in loc:
        if isinstance(part, int):
            continue
        field = model.model_fields.get(part)
        found = _models_in(field.annotation) if field is not None else []
        if len(found) != 1:
            return None
        model = found[0]
    return model


def _elsewhere(name: str, root: type[BaseModel], here: type[BaseModel], places: Mapping[str, str]) -> str | None:
    """Where ``name`` does exist: beside ``here``, inside one of its neighbours, or in one of ``places``."""
    if here is not root and name in root.model_fields:
        return f"one level up, beside {', '.join(key for key in root.model_fields if key != name)}"
    for key, field in root.model_fields.items():
        if any(name in model.model_fields and model is not here for model in _models_in(field.annotation)):
            return f"inside '{key}'"
    return places.get(name)


def message_of(error: Mapping[str, Any], root: type[BaseModel], places: Mapping[str, str] | None = None) -> str:
    """The message of one Pydantic error of ``root``, in words that say how to put it right.

    ``places`` names fields that belong outside ``root``, and where.
    """
    message, loc, kind = str(error.get("msg") or "Invalid value."), tuple(error.get("loc") or ()), error.get("type")
    if kind == "extra_forbidden" and loc:
        name, here = str(loc[-1]), _model_at(root, loc[:-1])
        if here is None:
            return message
        fields = list(here.model_fields)
        said = f"'{name}' is not a field here. The fields here: {', '.join(fields) or 'none'}."
        place = _elsewhere(name, root, here, places or {})
        if place is not None:
            return f"{said} It belongs {place}."
        near = difflib.get_close_matches(name, fields, n=1, cutoff=0.5)
        return f"{said} Did you mean '{near[0]}'?" if near else said
    if kind in ("model_type", "model_attributes_type") and (here := _model_at(root, loc)) is not None:
        return f"This must be an object with the fields: {', '.join(here.model_fields)}."
    return message


__all__ = ["message_of"]
