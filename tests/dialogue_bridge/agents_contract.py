"""Check a bridge → agents-service request against the agents' contract (plan 52, Phase 2).

``contracts/agents.openapi.json`` is exported from the agents service's
Pydantic models (``scripts/export_contracts.py``; ``tests/agents/test_contracts.py``
keeps it current). ``FakeAgentsService`` runs every JSON body the bridge sends
through :func:`contract_violation`, so any bridge test that talks to the agents
service is also a contract test: a body the agents service would reject, or one
carrying a field it does not know (a rename on one side only), fails the test.

The check is stricter than the agents service on one point on purpose: its
models ignore unknown fields, so a field renamed on one side only would be
dropped there without an error. Here an object that lists its properties
accepts no others, unless the model itself allows extras.
"""
from __future__ import annotations

import copy
import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

import jsonschema

CONTRACT_FILE = Path(__file__).resolve().parents[2] / "contracts" / "agents.openapi.json"


def _closed(schema: Any) -> Any:
    """The schema with every object that lists its properties closed to others."""
    if isinstance(schema, dict):
        out = {key: _closed(value) for key, value in schema.items()}
        if "properties" in out and "additionalProperties" not in out:
            out["additionalProperties"] = False
        return out
    if isinstance(schema, list):
        return [_closed(item) for item in schema]
    return schema


@lru_cache(maxsize=1)
def _contract() -> tuple[list[tuple[str, re.Pattern[str], dict[str, Any]]], dict[str, Any]]:
    """The contract's JSON request bodies by (method, path pattern), and its components."""
    spec = json.loads(CONTRACT_FILE.read_text(encoding="utf-8"))
    routes = []
    for path, operations in spec["paths"].items():
        pattern = re.compile("^" + re.sub(r"\\\{[^/]+?\\\}", "[^/]+", re.escape(path)) + "$")
        for method, operation in operations.items():
            body = (operation.get("requestBody") or {}).get("content", {}).get("application/json")
            if body and "schema" in body:
                routes.append((method.upper(), pattern, body["schema"]))
    return routes, _closed(copy.deepcopy(spec["components"]))


def contract_violation(method: str, path: str, body: Any) -> str | None:
    """Why ``body`` breaks the contract of ``method path``, or None when it holds.

    A call the contract has no JSON body for (a GET, an upload) is not checked.
    """
    routes, components = _contract()
    for route_method, pattern, schema in routes:
        if route_method == method.upper() and pattern.match(path):
            document = {**_closed(copy.deepcopy(schema)), "components": components}
            errors = sorted(
                jsonschema.Draft202012Validator(document).iter_errors(body),
                key=lambda error: list(error.absolute_path),
            )
            if not errors:
                return None
            where = "/".join(str(part) for part in errors[0].absolute_path) or "(body)"
            return f"{method} {path}: {where}: {errors[0].message}"
    return None
