"""The committed contracts match what the agents service's models export (plan 52, Phase 2).

``contracts/agents.openapi.json`` and ``contracts/agui-events.schema.json`` are
generated from the agents service's Pydantic models by
``scripts/export_contracts.py``. The bridge's tests validate the bodies it sends
against the OpenAPI file, so a stale file would let a real drift through: this
test fails as soon as a model changes without the files being regenerated.
"""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

_REPO_ROOT = Path(__file__).resolve().parents[2]
_SCRIPT = _REPO_ROOT / "scripts" / "export_contracts.py"
_FIX = "run scripts/export_contracts.py (see its docstring) and commit the result"


@pytest.fixture(scope="module")
def contracts():
    """The export script, loaded as a module (``scripts/`` is not a package)."""
    spec = importlib.util.spec_from_file_location("export_contracts", _SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_committed_contracts_match_the_models(contracts):
    for path, document in contracts.exports().items():
        assert path.is_file(), f"{path.name} is missing: {_FIX}"
        committed = json.loads(path.read_text(encoding="utf-8"))
        assert committed == document, f"{path.name} is stale: {_FIX}"


def test_the_contract_covers_the_inference_hops(contracts):
    """The two calls every run makes are in the contract, with their bodies."""
    paths = contracts.export_openapi()["paths"]
    for path in ("/agents/{agent_slug}/stream", "/agents/{agent_slug}/resume"):
        body = paths[path]["post"]["requestBody"]["content"]["application/json"]["schema"]
        assert body["$ref"].startswith("#/components/schemas/")


def test_the_event_schema_names_every_card_event(contracts):
    defs = contracts.export_agui_events()["$defs"]
    for name in ("TokenUsageEvent", "HITLInterruptEvent", "WorkflowBuildEvent", "WorkflowDraftEvent",
                 "ResearchProgressEvent", "ResearchReportEvent"):
        assert name in defs
    # The context breakdown rides TOKEN_USAGE (the context panel reads it).
    assert "context_breakdown" in defs["TokenUsageEvent"]["properties"]
