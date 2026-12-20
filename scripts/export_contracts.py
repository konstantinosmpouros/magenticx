"""Export the agents service's contracts from its Pydantic models (plan 52, Phase 2).

The bridge and the agents service speak HTTP/JSON; their shared contract is the
agents service's own Pydantic models. This script writes them out as two files
the rest of the repo can check against, so a field changed on one side without
the other fails CI instead of a run in production:

* ``contracts/agents.openapi.json`` — the agents service's OpenAPI document
  (every endpoint, request body and response model), from ``app.openapi()``.
  The bridge's test suite validates every body it sends to the agents service
  against it (``tests/dialogue_bridge/conftest.py``, ``FakeAgentsService``).
* ``contracts/agui-events.schema.json`` — the JSON Schema of the custom AG-UI
  event payloads (``harness/agui/events.py``) the agents service streams.

Both are generated, never hand-edited. ``tests/agents/test_contracts.py`` fails
when either differs from what the code exports now; rewrite them with::

    INTERNAL_SERVICE_SECRET=x MCP_GATEWAY_URL=http://gateway.test:4750 \\
        .venv/agents/bin/python scripts/export_contracts.py          # rewrite
    ... scripts/export_contracts.py --check                          # compare only

(The two variables only satisfy the agents settings' fail-closed boot checks;
nothing is contacted. Run it with the agents service's own virtualenv.)
"""
from __future__ import annotations

import argparse
import inspect
import json
import sys
from pathlib import Path
from typing import Any

_REPO_ROOT = Path(__file__).resolve().parent.parent
_AGENTS_ROOT = _REPO_ROOT / "magenticx" / "agents"
CONTRACTS_DIR = _REPO_ROOT / "contracts"
OPENAPI_FILE = CONTRACTS_DIR / "agents.openapi.json"
AGUI_EVENTS_FILE = CONTRACTS_DIR / "agui-events.schema.json"

# The agents service imports its own packages by top-level name (``main``,
# ``harness``, ``schema``), exactly as its container runs it.
if str(_AGENTS_ROOT) not in sys.path:
    sys.path.insert(0, str(_AGENTS_ROOT))

import pydantic  # noqa: E402
from pydantic.json_schema import models_json_schema  # noqa: E402

import harness.agui.events as agui_events  # noqa: E402
import main as agents_main  # noqa: E402


def export_openapi() -> dict[str, Any]:
    """The agents service's OpenAPI document, as FastAPI builds it from the routes."""
    return agents_main.app.openapi()


def export_agui_events() -> dict[str, Any]:
    """The JSON Schema of every public payload model in ``harness/agui/events.py``.

    Private helpers (a leading ``_``) are left out; the models they hold still
    appear under ``$defs`` through the public ones that use them.
    """
    models = sorted(
        (
            cls
            for name, cls in vars(agui_events).items()
            if inspect.isclass(cls)
            and issubclass(cls, pydantic.BaseModel)
            and cls.__module__ == agui_events.__name__
            and not name.startswith("_")
        ),
        key=lambda cls: cls.__name__,
    )
    _, schema = models_json_schema(
        [(model, "serialization") for model in models],
        title="AG-UI custom event payloads",
    )
    return schema


def render(document: dict[str, Any]) -> str:
    """The file text: stable key order as built, two-space indent, one final newline."""
    return json.dumps(document, indent=2, ensure_ascii=False) + "\n"


def exports() -> dict[Path, dict[str, Any]]:
    """Every contract file and what the code exports for it now."""
    return {OPENAPI_FILE: export_openapi(), AGUI_EVENTS_FILE: export_agui_events()}


def stale_files() -> list[Path]:
    """The contract files that are missing or differ from the export (compared as JSON)."""
    stale = []
    for path, document in exports().items():
        try:
            committed = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            committed = None
        if committed != document:
            stale.append(path)
    return stale


def main() -> int:
    """Rewrite the contract files, or with ``--check`` report the stale ones."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="compare only; exit 1 when a file is stale")
    args = parser.parse_args()
    if args.check:
        stale = stale_files()
        for path in stale:
            print(f"stale: {path.relative_to(_REPO_ROOT)}", file=sys.stderr)
        return 1 if stale else 0
    CONTRACTS_DIR.mkdir(exist_ok=True)
    for path, document in exports().items():
        path.write_text(render(document), encoding="utf-8", newline="\n")
        print(f"wrote {path.relative_to(_REPO_ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
