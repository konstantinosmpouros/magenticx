"""Custom model servers, the data side (plan 47 §3.12): rows, ids, model facts, the wire shape.

A user's own OpenAI-compatible server is provider ``endpoint:custom-<16 hex>``
of that user alone. This module knows its table (``user_model_servers``) and
nothing of the lifecycle (``engine.account.providers`` owns that, and the
create / edit / remove flows are ``engine.account.custom_servers``), so both
can import it without a cycle.

**Model facts.** A server's ``models`` column is ``{model id: facts}`` from
the last test, as the agents service merged them (the server's own
``max_model_len`` → ``context_source = "server"``, else a models.dev match by
model id → ``"models.dev"``), plus ``user_context_window`` when the user typed
the window for a model nothing describes. The effective window is the
server's or models.dev's, else the user's. A model is **offered** to the chat
pickers when its kind is ``chat``, its window is known and it is not known to
lack tool calling; an embedding model (kind ``embedding``, only ever from a
models.dev match) is offered to the embedding-model options.

**The wire shape** (:func:`endpoint_wire`) is what the agents service gets in
``X-Provider-Endpoints`` (or in the background credentials answer): the base
URL, ``egress: true`` and the facts of the models the call needs — resolved
from the owner's row at send time, never from client input, never logged.
"""
from __future__ import annotations

import re
import secrets
from typing import Any, Iterable

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import UserModelServerTable

#: ``custom-<16 hex>``: a server's id; its provider id is ``endpoint:<server id>``.
SERVER_ID_PREFIX = "custom-"
CUSTOM_PROVIDER_PREFIX = f"endpoint:{SERVER_ID_PREFIX}"
SERVER_ID_RE = re.compile(r"^custom-[0-9a-f]{16}$")
_PROVIDER_ID_RE = re.compile(r"^endpoint:custom-[0-9a-f]{16}$")

#: The most models of one server that are stored (and so offered).
MAX_SERVER_MODELS = 200
#: Bounds on a context window, the user's or a source's.
MIN_CONTEXT_WINDOW = 1024
MAX_CONTEXT_WINDOW = 10_000_000

#: The facts the agents service's ``LlmEndpointModel`` accepts, and their allowed values.
_EFFORT_LEVELS = frozenset({"none", "minimal", "low", "medium", "high", "xhigh", "max"})
_INPUTS = frozenset({"text", "image", "pdf"})
_KINDS = frozenset({"chat", "embedding", "other"})
_SOURCES = frozenset({"server", "models.dev"})
_MAX_FACT_INT = 100_000_000
_MAX_DIMENSIONS = 16_000


def new_server_id() -> str:
    """A fresh, unguessable server id (``custom-`` + 64 random bits)."""
    return f"{SERVER_ID_PREFIX}{secrets.token_hex(8)}"


def is_custom_provider_id(provider_id: str | None) -> bool:
    """Whether ``provider_id`` names a user's custom server (``endpoint:custom-<16 hex>``)."""
    return isinstance(provider_id, str) and bool(_PROVIDER_ID_RE.match(provider_id))


def server_id_of(provider_id: str) -> str:
    """``endpoint:custom-…`` → ``custom-…``."""
    return provider_id.removeprefix("endpoint:")


def provider_id_of(server_id: str) -> str:
    """``custom-…`` → ``endpoint:custom-…``."""
    return f"endpoint:{server_id}"


async def user_servers(db: AsyncSession, user_id: str) -> list[UserModelServerTable]:
    """The user's servers, oldest first (at most ``CUSTOM_MODEL_SERVERS_MAX``)."""
    rows = await db.execute(
        select(UserModelServerTable)
        .where(UserModelServerTable.user_id == user_id)
        .order_by(UserModelServerTable.created_at, UserModelServerTable.id)
    )
    return list(rows.scalars())


async def server_row(db: AsyncSession, user_id: str, server_id: str) -> UserModelServerTable | None:
    """One server of this user (``None`` for another user's, or none): ownership is in the query."""
    if not SERVER_ID_RE.match(server_id or ""):
        return None
    return (
        await db.execute(
            select(UserModelServerTable).where(
                UserModelServerTable.id == server_id, UserModelServerTable.user_id == user_id
            )
        )
    ).scalar_one_or_none()


# ---------------------------------------------------------------------------
# Model facts
# ---------------------------------------------------------------------------
def _bounded_int(value: Any, high: int = _MAX_FACT_INT) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and 0 < value <= high else None


def clean_facts(raw: Any) -> dict[str, Any]:
    """One model's facts from the agents service, kept to the known fields and bounds."""
    if not isinstance(raw, dict):
        return {}
    facts: dict[str, Any] = {}
    window = _bounded_int(raw.get("context_window"))
    if window is not None:
        facts["context_window"] = window
        if raw.get("context_source") in _SOURCES:
            facts["context_source"] = raw["context_source"]
    max_output = _bounded_int(raw.get("max_output"))
    if max_output is not None:
        facts["max_output"] = max_output
    for key in ("reasoning", "tool_calling"):
        if isinstance(raw.get(key), bool):
            facts[key] = raw[key]
    levels = raw.get("effort_levels")
    if isinstance(levels, list):
        facts["effort_levels"] = [level for level in dict.fromkeys(levels) if level in _EFFORT_LEVELS]
    inputs = raw.get("inputs")
    if isinstance(inputs, list):
        kept = [item for item in dict.fromkeys(inputs) if item in _INPUTS]
        if kept:
            facts["inputs"] = kept
    if raw.get("kind") in _KINDS:
        facts["kind"] = raw["kind"]
    dimensions = _bounded_int(raw.get("dimensions"), _MAX_DIMENSIONS)
    if dimensions is not None:
        facts["dimensions"] = dimensions
    if isinstance(raw.get("name"), str) and raw["name"].strip():
        facts["name"] = raw["name"].strip()[:200]
    return facts


def merge_tested_models(
    previous: dict[str, Any] | None, listed: Iterable[str], facts: dict[str, Any] | None
) -> dict[str, dict[str, Any]]:
    """The ``models`` column after a passed test: the listed ids, their new facts, the user's windows kept."""
    previous = previous if isinstance(previous, dict) else {}
    out: dict[str, dict[str, Any]] = {}
    for model in list(dict.fromkeys(listed))[:MAX_SERVER_MODELS]:
        entry = clean_facts((facts or {}).get(model))
        old = previous.get(model)
        user_window = _bounded_int(old.get("user_context_window"), MAX_CONTEXT_WINDOW) if isinstance(old, dict) else None
        if user_window is not None:
            entry["user_context_window"] = user_window
        out[model] = entry
    return out


def effective_window(entry: dict[str, Any]) -> tuple[int | None, str | None]:
    """A model's context window and where it came from: the server's or models.dev's, else the user's."""
    window = _bounded_int(entry.get("context_window"))
    if window is not None:
        source = entry.get("context_source")
        return window, source if source in _SOURCES else "server"
    user_window = _bounded_int(entry.get("user_context_window"), MAX_CONTEXT_WINDOW)
    return (user_window, "user") if user_window is not None else (None, None)


def _kind(entry: dict[str, Any]) -> str:
    return entry.get("kind") if entry.get("kind") in _KINDS else "chat"


def model_offered(entry: dict[str, Any], kind: str = "chat") -> bool:
    """Whether a server's model is offered in ``kind``'s picker (see the module doc)."""
    if _kind(entry) != kind:
        return False
    if kind == "embedding":
        return True
    return effective_window(entry)[0] is not None and entry.get("tool_calling") is not False


def server_models(row: UserModelServerTable) -> dict[str, dict[str, Any]]:
    """The row's ``{model id: facts}`` (empty before a passed test)."""
    return {k: v for k, v in (row.models or {}).items() if isinstance(k, str) and isinstance(v, dict)}


def catalog_rows(row: UserModelServerTable) -> dict[str, dict[str, Any]]:
    """The server's models as catalogue-shaped rows (``spec`` → row), like the agents service's ``/catalog/models``.

    So the picker, the save-time and run-start checks and the effort lookup
    read a custom server's models exactly like a built-in provider's.
    """
    provider_id = provider_id_of(row.id)
    rows: dict[str, dict[str, Any]] = {}
    for model, entry in server_models(row).items():
        window, _source = effective_window(entry)
        kind = _kind(entry)
        spec = f"{provider_id}:{model}"
        rows[spec] = {
            "spec": spec,
            "provider": provider_id,
            "model": model,
            # The user's own server: its own id is the clearest name.
            "name": model,
            "context_window": window,
            "max_output": entry.get("max_output"),
            "reasoning": entry.get("reasoning"),
            "effort_levels": list(entry.get("effort_levels") or []),
            "default_effort": None,
            "tool_calling": entry.get("tool_calling"),
            "inputs": list(entry.get("inputs") or ["text"]),
            "release_date": None,
            "kind": kind,
            "dimensions": entry.get("dimensions"),
            "offered": model_offered(entry, kind) if kind in ("chat", "embedding") else False,
        }
    return rows


def endpoint_wire(row: UserModelServerTable, models: Iterable[str] | None = None) -> dict[str, Any]:
    """The server as ``X-Provider-Endpoints`` carries it: base URL, ``egress: true``, model facts.

    ``models`` limits the facts to the model ids the call needs (``None``:
    every offered model of the server); a model that is not offered is never
    sent, so the agents service builds nothing the pickers would refuse.
    """
    wanted = None if models is None else set(models)
    wire_models: dict[str, dict[str, Any]] = {}
    for model, entry in server_models(row).items():
        if wanted is not None and model not in wanted:
            continue
        kind = _kind(entry)
        if kind not in ("chat", "embedding") or not model_offered(entry, kind):
            continue
        window, _source = effective_window(entry)
        facts: dict[str, Any] = {"kind": kind}
        if window is not None:
            facts["context_window"] = window
        for key in ("max_output", "reasoning", "tool_calling", "dimensions"):
            if entry.get(key) is not None:
                facts[key] = entry[key]
        for key in ("effort_levels", "inputs"):
            if entry.get(key):
                facts[key] = list(entry[key])
        wire_models[model] = facts
    return {"base_url": row.base_url, "egress": True, "models": wire_models}


__all__ = [
    "CUSTOM_PROVIDER_PREFIX",
    "MAX_CONTEXT_WINDOW",
    "MAX_SERVER_MODELS",
    "MIN_CONTEXT_WINDOW",
    "SERVER_ID_PREFIX",
    "SERVER_ID_RE",
    "catalog_rows",
    "clean_facts",
    "effective_window",
    "endpoint_wire",
    "is_custom_provider_id",
    "merge_tested_models",
    "model_offered",
    "new_server_id",
    "provider_id_of",
    "server_id_of",
    "server_models",
    "server_row",
    "user_servers",
]
