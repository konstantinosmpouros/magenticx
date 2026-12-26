"""Which models a user may pick, and whether an agent can run for them (plan 47 §3.3–3.5).

**The picker rule** (§3.3): a model is offered when one of the user's
**active** providers listed it for their key (``user_providers.models``) and
the agents service's catalogue (``GET /catalog/models``, cached here for
``MODEL_CATALOG_CACHE_SECONDS``) marks it an ``offered`` chat model (``kind``
``chat``, known context window, tool calling, not hidden; embedding models are
for the bridge's embedding-model choice, ``engine.account.embedding_model``). A user's own
custom server (plan 47 §3.12) has no catalogue rows: its models are described
by its ``user_model_servers`` row (:func:`user_catalog`), offered when a
context window is known (the server's, a models.dev match, or the one the
user typed) and grouped under the server's name. The same rule backs every picker
(:func:`picker`, the builder's ``/catalog/models`` list) and every save
(:func:`check_specs_offered` → ``422 model_provider_inactive``).

**Model slots** (§3.5): ``GET /agents/{user_id}/{slug}/model-slots`` on the
agents service lists every slot of an agent tree with its default spec; the
user's ``user_agent_model_overrides`` replace a slot's default for them alone.

**Claude by default**: while the user's Anthropic key is active, every slot of
a platform agent defaults to :data:`PREFERRED_DEFAULT_MODEL`, and so does
whatever starts from the user's default model (:func:`default_chat_model`: new
agents, the agent and workflow templates, new LLM steps). Without Anthropic the
agent's own default stands. A custom agent keeps the models it was saved with.
A Try it draft has no slots upstream yet, so its slots are read from the
draft itself (:func:`definition_slots`).

**Run start** (§3.4, §3.8): :func:`resolve_run_models` names the providers of
every effective slot and refuses — before any run row exists — unless all of
them are active (``409 provider_inactive`` / ``provider_key_invalid``, ``428
provider_key_missing``). Nothing ever substitutes another model or provider.
"""
from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Iterable

import httpx
from fastapi import HTTPException, status
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import UserAgentModelOverrideTable
from core.error_handling import upstream_error_handler
from core.logging import get_context, get_logger, hash_identifier
from core.security.internal_trust import internal_service_headers
from core.http.peers import peer_client
from core.settings import settings
from engine.account.providers import access as provider_access
from engine.account.providers import offering as provider_offering
from engine.account.providers import records as provider_records
from engine.agents.catalog import get_usable_agent
from engine.agents.service_urls import AGENTS_SERVICE_URL
from engine.agents.tools import fetch_agent_model
from engine.inference.effort import EFFORT_LEVELS
from schema import (
    AgentModelChoiceOut,
    AgentModelChoiceWrite,
    ModelSlotOut,
    PickerModel,
    PickerProvider,
    PickerResponse,
)

logger = get_logger(__name__)

_CATALOG_URL = f"{AGENTS_SERVICE_URL.rstrip('/')}/catalog/models"
CODE_MODEL_INACTIVE = "model_provider_inactive"
#: The provider the platform's agents and templates run on by default when the
#: user has it active, and the model picked there. A key that does not offer
#: that model takes the newest one Anthropic lists for it.
PREFERRED_DEFAULT_PROVIDER = "anthropic"
PREFERRED_DEFAULT_MODEL = f"{PREFERRED_DEFAULT_PROVIDER}:claude-haiku-5-5"
#: Most slots an agent tree can have (main, summarizer, sub-agents at depth ≤ 3).
_MAX_SLOTS = 64


# ---------------------------------------------------------------------------
# The catalogue (agents service), cached briefly
# ---------------------------------------------------------------------------
class _CatalogCache:
    """The last good catalogue for ``MODEL_CATALOG_CACHE_SECONDS``; one fetch at a time."""

    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] | None = None
        self.fetched_at = 0.0
        self._lock = asyncio.Lock()

    def clear(self) -> None:
        self.rows = None
        self.fetched_at = 0.0

    async def get(self) -> list[dict[str, Any]]:
        ttl = settings.providers.catalog_cache_seconds
        if self.rows is not None and time.monotonic() - self.fetched_at < ttl:
            return self.rows
        async with self._lock:
            if self.rows is not None and time.monotonic() - self.fetched_at < ttl:
                return self.rows
            rows = await _fetch_catalog()
            self.rows, self.fetched_at = rows, time.monotonic()
            return rows


catalog_cache = _CatalogCache()


async def _fetch_catalog() -> list[dict[str, Any]]:
    headers = internal_service_headers(get_context().get("request_id"))
    try:
        async with peer_client(settings.http.agents_timeout) as client:
            response = await upstream_error_handler.run_with_retries(
                logger, lambda: client.get(_CATALOG_URL, headers=headers),
                upstream_service="agents", operation="model_catalog_fetch",
            )
            response.raise_for_status()
            body = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("model_catalog_unavailable", "Could not read the model catalogue from the agents service",
                       error_type=type(exc).__name__)
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail="The model list is temporarily unavailable. Please try again shortly.") from exc
    if not isinstance(body, list):
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY,
                            detail="The model list returned an unexpected response. Please try again.")
    return [row for row in body if isinstance(row, dict) and isinstance(row.get("spec"), str)]


async def catalog_by_spec() -> dict[str, dict[str, Any]]:
    """The catalogue keyed by spec."""
    return {row["spec"]: row for row in await catalog_cache.get()}


async def user_catalog(db: AsyncSession, user_id: str) -> dict[str, dict[str, Any]]:
    """The catalogue as this user sees it: the platform's rows plus their own custom servers' models."""
    return {**await catalog_by_spec(), **await provider_records.custom_catalog_rows(db, user_id)}


# ---------------------------------------------------------------------------
# The picker
# ---------------------------------------------------------------------------
def positive_int(value: Any) -> int | None:
    """A catalogue number (a window, a length) when it is a positive ``int``, else None."""
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def model_name(row: dict[str, Any]) -> str:
    """A catalogue row's display name: its name, else its model id, else its spec."""
    return str(row.get("name") or row.get("model") or row["spec"])


def release_date(row: dict[str, Any]) -> str | None:
    """A catalogue row's release date as text, or None when it has none."""
    release = row.get("release_date")
    return str(release) if release else None


def _picker_model(row: dict[str, Any]) -> PickerModel:
    efforts = [e for e in row.get("effort_levels") or [] if isinstance(e, str)]
    default = row.get("default_effort") if row.get("default_effort") in efforts else None
    return PickerModel(
        spec=row["spec"],
        name=model_name(row),
        contextWindow=positive_int(row.get("context_window")),
        maxOutput=positive_int(row.get("max_output")),
        reasoning=bool(row.get("reasoning")),
        effortLevels=efforts,
        defaultEffort=default,
        inputs=[i for i in row.get("inputs") or [] if isinstance(i, str)],
        releaseDate=release_date(row),
    )


def newest_first(model: Any) -> tuple:
    """Sort key for picker entries (anything with ``releaseDate`` and ``name``): newest first,
    undated models after the dated ones, then by name."""
    return (model.releaseDate is None, "" if model.releaseDate is None else _invert(model.releaseDate), model.name)


def _invert(text: str) -> str:
    """A string that sorts in the reverse order of ``text`` (for ISO dates)."""
    return "".join(chr(0x10FFFF - ord(c)) for c in text)


def is_offered_kind(row: dict[str, Any], kind: str) -> bool:
    """Whether a catalogue row is offered in ``kind``'s picker (a row without a kind is a chat row)."""
    return row.get("offered") is True and (row.get("kind") or "chat") == kind


def offered_rows(catalog: dict[str, dict[str, Any]], provider_id: str, listed: Iterable[str],
                 kind: str) -> list[dict[str, Any]]:
    """The catalogue rows of the models ``provider_id``'s key listed that ``kind``'s picker offers, each once."""
    return [
        catalog[spec] for spec in (f"{provider_id}:{model}" for model in dict.fromkeys(listed))
        if spec in catalog and is_offered_kind(catalog[spec], kind)
    ]


def unavailable_reason(state: str | None, spec: str | None, offered: set[str]) -> str | None:
    """Why a chosen model cannot run now, or None: its provider's ``state``, then whether it is still offered."""
    if state == "broken":
        return "provider_broken"
    if state != "active":
        return "provider_inactive"
    if spec not in offered:
        return "model_unavailable"
    return None


async def picker(db: AsyncSession, user_id: str) -> PickerResponse:
    """The picker list: per active provider, the offered models its key listed, newest first."""
    active = await provider_records.active_provider_models(db, user_id)
    if not active:
        return PickerResponse(providers=[])
    catalog = await user_catalog(db, user_id)
    names = await provider_records.provider_names(db, user_id)
    groups: list[PickerProvider] = []
    for provider_id, listed in active.items():
        rows = offered_rows(catalog, provider_id, listed, "chat")
        models = sorted((_picker_model(row) for row in rows), key=newest_first)
        groups.append(PickerProvider(id=provider_id, name=names.get(provider_id, provider_id), models=models))
    _mark_default(groups)
    return PickerResponse(providers=groups)


def _mark_default(groups: list[PickerProvider]) -> None:
    """Mark the one model everything new starts on: the preferred Claude model, else the newest
    Claude the key lists, else the first model of the first active provider."""
    claude = [m for group in groups if group.id == PREFERRED_DEFAULT_PROVIDER for m in group.models]
    candidates = claude or [m for group in groups for m in group.models]
    default = next((m for m in candidates if m.spec == PREFERRED_DEFAULT_MODEL), candidates[0] if candidates else None)
    if default is not None:
        default.default = True


async def offered_specs(db: AsyncSession, user_id: str) -> set[str]:
    """Every spec the picker offers this user right now."""
    return {m.spec for group in (await picker(db, user_id)).providers for m in group.models}


async def check_specs_offered(db: AsyncSession, user_id: str, specs: Iterable[str]) -> None:
    """Refuse a save (``422 model_provider_inactive``) naming a model outside the offered set."""
    wanted = [s for s in dict.fromkeys(specs) if s]
    if not wanted:
        return
    offered = await offered_specs(db, user_id)
    missing = [s for s in wanted if s not in offered]
    if missing:
        logger.info("model_provider_inactive", "A save named a model outside the user's offered set",
                    count=len(missing), user_ref=hash_identifier(user_id))
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "code": CODE_MODEL_INACTIVE,
                "specs": missing,
                "providers": sorted({p for s in missing if (p := provider_offering.provider_of_spec(s))},
                                    key=provider_offering.provider_order),
                "message": "Pick a model from one of your active providers.",
            },
        )


async def check_definition_models(db: AsyncSession, user_id: str, definition: dict[str, Any] | None) -> None:
    """Save-time check of a custom agent: every model it names must be offered (422 otherwise)."""
    await check_specs_offered(db, user_id, definition_specs(definition))


async def check_workflow_models(db: AsyncSession, user_id: str, spec: dict[str, Any] | None) -> None:
    """Save-time check of a workflow: every LLM node's model must be offered (422 otherwise)."""
    await check_specs_offered(db, user_id, workflow_specs(spec))


# ---------------------------------------------------------------------------
# Models named by a definition or a workflow
# ---------------------------------------------------------------------------
def _spec_of(definition: dict[str, Any] | None) -> dict[str, Any]:
    """The agent spec inside a builder definition (``{spec, files}``) or the spec itself."""
    if not isinstance(definition, dict):
        return {}
    inner = definition.get("spec")
    return inner if isinstance(inner, dict) else definition


def definition_slots(definition: dict[str, Any] | None) -> list[dict[str, Any]]:
    """The model slots of a draft (``main`` and each sub-agent path), as agents lists them.

    A sub-agent's model is its own, else ``model.subagents[<name>]``, else the
    main model — the agent spec's fallback. Paths join names with ``/``.
    """
    spec = _spec_of(definition)
    model = spec.get("model") if isinstance(spec.get("model"), dict) else {}
    main = model.get("main") if isinstance(model.get("main"), str) else None
    by_name = {k: v for k, v in (model.get("subagents") or {}).items() if isinstance(v, str)} \
        if isinstance(model.get("subagents"), dict) else {}
    slots = [{"slot": "main", "label": "Main agent", "default_spec": main}]

    def walk(subagents: Any, above: tuple[str, ...]) -> None:
        for sub in subagents if isinstance(subagents, list) else []:
            if not isinstance(sub, dict) or not isinstance(sub.get("name"), str):
                continue
            path = (*above, sub["name"])
            own = sub.get("model") if isinstance(sub.get("model"), str) else None
            slots.append({"slot": "/".join(path), "label": sub["name"],
                          "default_spec": own or by_name.get(sub["name"]) or main})
            walk(sub.get("subagents"), path)

    walk(spec.get("subagents"), ())
    return slots[:_MAX_SLOTS]


def definition_specs(definition: dict[str, Any] | None) -> list[str]:
    """Every model a draft names (for the save-time check)."""
    spec = _spec_of(definition)
    model = spec.get("model") if isinstance(spec.get("model"), dict) else {}
    named = [s["default_spec"] for s in definition_slots(definition) if s.get("default_spec")]
    # A per-name model for a sub-agent the tree no longer has is still saved.
    if isinstance(model.get("subagents"), dict):
        named.extend(v for v in model["subagents"].values() if isinstance(v, str))
    return list(dict.fromkeys(named))


def workflow_specs(spec: dict[str, Any] | None) -> list[str]:
    """Every model a workflow's ``llm`` nodes name."""
    nodes = spec.get("nodes") if isinstance(spec, dict) else None
    if not isinstance(nodes, list):
        return []
    found = [
        node["config"]["model"]
        for node in nodes
        if isinstance(node, dict) and node.get("kind") == "llm" and isinstance(node.get("config"), dict)
        and isinstance(node["config"].get("model"), str) and node["config"]["model"]
    ]
    return list(dict.fromkeys(found))


def specs_providers(specs: Iterable[str | None]) -> list[str]:
    """The providers of some specs, in side-call order, each once."""
    found = {p for s in specs if (p := provider_offering.provider_of_spec(s))}
    return sorted(found, key=provider_offering.provider_order)


# ---------------------------------------------------------------------------
# Slots of a saved agent, and the user's overrides
# ---------------------------------------------------------------------------
async def fetch_model_slots(user_id: str, slug: str) -> list[dict[str, Any]]:
    """``GET /agents/{user_id}/{slug}/model-slots``: every slot before any override.

    Fails closed: without the slots the bridge cannot know which providers a
    run needs, so the run is refused (503), never started on a guess.
    """
    url = f"{AGENTS_SERVICE_URL.rstrip('/')}/agents/{user_id}/{slug}/model-slots"
    headers = internal_service_headers(get_context().get("request_id"))
    try:
        async with peer_client(settings.http.agents_timeout) as client:
            response = await upstream_error_handler.run_with_retries(
                logger, lambda: client.get(url, headers=headers),
                upstream_service="agents", operation="model_slots_fetch",
            )
            response.raise_for_status()
            body = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("model_slots_unavailable", "Could not read an agent's model slots",
                       agent_slug=slug, error_type=type(exc).__name__)
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail="The agent's models could not be checked. Please try again shortly.") from exc
    if not isinstance(body, list):
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY,
                            detail="The agent's models could not be checked. Please try again shortly.")
    slots = [
        {"slot": row["slot"], "label": str(row.get("label") or row["slot"]),
         "default_spec": row.get("default_spec") if isinstance(row.get("default_spec"), str) else None}
        for row in body if isinstance(row, dict) and isinstance(row.get("slot"), str) and row["slot"]
    ]
    return slots[:_MAX_SLOTS]


async def user_overrides(db: AsyncSession, user_id: str, slug: str) -> dict[str, str]:
    """The user's model per slot for this agent (``{}`` = every default)."""
    rows = await db.execute(
        select(UserAgentModelOverrideTable.slot, UserAgentModelOverrideTable.model_spec).where(
            UserAgentModelOverrideTable.user_id == user_id, UserAgentModelOverrideTable.agent_slug == slug
        )
    )
    return {slot: spec for slot, spec in rows.all()}


async def _raw_slots(db: AsyncSession, user_id: str, slug: str) -> tuple[list[dict[str, Any]], dict[str, str]]:
    """An agent's slots as it declares them, and the user's overrides of those that still exist."""
    slots = await fetch_model_slots(user_id, slug)
    known = {s["slot"] for s in slots}
    overrides = {k: v for k, v in (await user_overrides(db, user_id, slug)).items() if k in known}
    return slots, overrides


def _parent_choice(slot: str, overrides: dict[str, str]) -> str | None:
    """The user's choice for the nearest sub-agent above ``slot`` (``researcher`` for ``researcher/helper``)."""
    while "/" in slot:
        slot = slot.rpartition("/")[0]
        if slot in overrides:
            return overrides[slot]
    return None


async def _with_user_defaults(
    db: AsyncSession, user_id: str, agent: Any, slots: list[dict[str, Any]], overrides: dict[str, str]
) -> list[dict[str, Any]]:
    """The slots with the user's own default model where it stands in for the agent's.

    That is every slot of a platform agent when the default is a Claude model,
    and always a slot that declares none (the Workflow builder's, plan 50 D4).
    A helper follows the sub-agent above it when the user chose that one's model.
    A slot changed here is marked ``filled``: the agents service does not know
    its model, so a run must send it (:func:`run_overrides`).
    """
    claude = (
        getattr(agent, "owner_user_id", None) is None
        and PREFERRED_DEFAULT_PROVIDER in await provider_records.active_provider_models(db, user_id)
    )
    if not claude and all(s.get("default_spec") != "" for s in slots):
        return slots  # nothing to stand in for: no need of the catalogue
    default = await default_chat_model(db, user_id)
    if default is None:
        return slots
    # Active, but its key lists no model we offer: the agent's own defaults stand.
    claude = claude and provider_offering.provider_of_spec(default) == PREFERRED_DEFAULT_PROVIDER
    return [
        {**s, "default_spec": _parent_choice(s["slot"], overrides) or default, "filled": True}
        if claude or s.get("default_spec") == "" else s
        for s in slots
    ]


async def slots_with_overrides(
    db: AsyncSession, user_id: str, agent: Any
) -> tuple[list[dict[str, Any]], dict[str, str]]:
    """An agent's slots with this user's defaults (:func:`_with_user_defaults`), and the overrides they chose."""
    slots, overrides = await _raw_slots(db, user_id, getattr(agent, "slug", None) or "")
    if any(s["slot"] not in overrides for s in slots):
        slots = await _with_user_defaults(db, user_id, agent, slots, overrides)
    return slots, overrides


def run_overrides(slots: list[dict[str, Any]], overrides: dict[str, str]) -> dict[str, str]:
    """The ``model_overrides`` a run sends: the user's choices, and every slot filled with their default."""
    return {**{s["slot"]: s["default_spec"] for s in slots if s.get("filled")}, **overrides}


def effective_specs(slots: list[dict[str, Any]], overrides: dict[str, str]) -> dict[str, str | None]:
    """Each slot's model for the user: their override, else the slot's default."""
    return {s["slot"]: overrides.get(s["slot"]) or s.get("default_spec") for s in slots}


async def default_chat_model(db: AsyncSession, user_id: str) -> str | None:
    """The user's default chat model: the one the picker marks (:func:`_mark_default`), or ``None``
    when they have none."""
    models = (m for group in (await picker(db, user_id)).providers for m in group.models)
    return next((m.spec for m in models if m.default), None)


@dataclass(frozen=True)
class RunModels:
    """The models a run uses: the providers it needs and the overrides it sends (never keys)."""

    providers: tuple[str, ...] = ()
    overrides: dict[str, str] = field(default_factory=dict)
    effective: dict[str, str | None] = field(default_factory=dict)


async def resolve_run_models(
    db: AsyncSession, user_id: str, agent: Any, *, definition: dict[str, Any] | None = None
) -> RunModels:
    """Every effective slot's provider, checked active; raises ``ProviderAccessError`` otherwise.

    ``definition`` is a Try it draft: its own slots, no overrides (the draft is
    what is being tried). Otherwise the agent's slots come from the agents
    service, with the user's default model where it stands in, and the user's
    overrides apply — only to slots that still exist.
    """
    if definition is not None:
        slots, overrides = definition_slots(definition), {}
    else:
        slots, overrides = await slots_with_overrides(db, user_id, agent)
    effective = effective_specs(slots, overrides)
    if "" in effective.values():
        # A slot with no default of its own and no model to stand in for it: the
        # usual "set up a provider" refusal.
        exc = provider_access.ProviderAccessError(provider_access.CODE_MISSING, agent_id=getattr(agent, "id", None))
        logger.info("provider_run_blocked", "A run was blocked: no default model to run on",
                    code=exc.code, user_ref=hash_identifier(user_id))
        raise exc
    needed = specs_providers(effective.values())
    try:
        provider_access.check_states(needed, await provider_records.provider_states(db, user_id),
                               await provider_records.provider_names(db, user_id))
    except provider_access.ProviderAccessError as exc:
        exc.agent_id = getattr(agent, "id", None)
        logger.info("provider_run_blocked", "A run was blocked: a provider it needs is not active",
                    code=exc.code, providers=exc.providers, user_ref=hash_identifier(user_id))
        raise
    return RunModels(providers=tuple(needed), overrides=run_overrides(slots, overrides), effective=effective)


async def require_run_models(
    db: AsyncSession, user_id: str, agent: Any, *, definition: dict[str, Any] | None = None
) -> RunModels:
    """:func:`resolve_run_models` for a request: a provider that is not active is its HTTP refusal.

    Refuses a run (or a compaction) before anything is written: ``409
    provider_inactive`` / ``provider_key_invalid``, ``428 provider_key_missing``.
    ``definition`` is a Try it draft, checked on its own models. Never a
    fallback: the user turns the provider on or picks another model.
    """
    try:
        return await resolve_run_models(db, user_id, agent, definition=definition)
    except provider_access.ProviderAccessError as exc:
        raise exc.to_http(agent_id=getattr(agent, "id", None)) from exc


async def main_model_spec(db: AsyncSession, user_id: str, agent: Any) -> str | None:
    """The agent's effective main model for this user: their ``main`` override, else the slot's default.

    What a conversation's side calls (its title, ``/rename`` with no text,
    starter suggestions) run on (plan 47 §3.6). ``None`` when the agent has no
    main slot or no model there. Raises ``HTTPException(503)`` when the agents
    service cannot list the slots (:func:`fetch_model_slots`).
    """
    return effective_specs(*await slots_with_overrides(db, user_id, agent)).get("main")


async def side_call_model(db: AsyncSession, user_id: str, agent: Any | None) -> str | None:
    """:func:`main_model_spec` for a side call that is skipped, never failed: ``None`` on any miss.

    No agent, slots the agents service cannot list, or no main model → the
    automatic title falls back and the suggestions are empty.
    """
    if agent is None:
        return None
    try:
        return await main_model_spec(db, user_id, agent)
    except HTTPException as exc:
        logger.info("side_call_model_unavailable", "The agent's main model could not be resolved for a side call",
                    agent_slug=getattr(agent, "slug", None), status_code=exc.status_code)
        return None


# ---------------------------------------------------------------------------
# GET / PUT /v1/agents/{user_id}/{agent_id}/model
# ---------------------------------------------------------------------------
async def _choice(db: AsyncSession, user_id: str, agent: Any) -> AgentModelChoiceOut:
    """The route's answer: each slot with its default, the user's choice and whether it can run,
    plus the composer's effort fields for the effective main model."""
    slots, overrides = await _raw_slots(db, user_id, agent.slug)
    try:
        slots = await _with_user_defaults(db, user_id, agent, slots, overrides)
    except HTTPException:
        # The catalogue is down: show the agent's own defaults rather than nothing.
        pass
    slots = [{**s, "default_spec": s.get("default_spec") or None} for s in slots]
    states = await provider_records.provider_states(db, user_id)
    try:
        offered: set[str] | None = await offered_specs(db, user_id)
    except HTTPException:
        # Without the catalogue a model cannot be confirmed offered; the
        # provider check alone still decides whether the slot can run.
        offered = None
    out: list[ModelSlotOut] = []
    for slot in slots:
        override = overrides.get(slot["slot"])
        effective = override or slot.get("default_spec")
        reason = unavailable_reason(states.get(provider_offering.provider_of_spec(effective) or ""), effective,
                                    offered if offered is not None else {effective})
        out.append(ModelSlotOut(
            slot=slot["slot"], label=slot["label"], defaultSpec=slot.get("default_spec"), spec=override,
            effectiveSpec=effective, provider=provider_offering.provider_of_spec(effective),
            available=reason is None, reason=reason,  # type: ignore[arg-type]
        ))
    base = await fetch_agent_model(db, user_id, agent.id)
    main = next((s for s in out if s.slot == "main"), None)
    model, efforts, default_effort = base.model, list(base.efforts), base.defaultEffort
    filled = any(s["slot"] == "main" and s.get("filled") for s in slots)
    if main is not None and (main.spec or filled) and main.effectiveSpec != base.model:
        # The main agent runs on another model for this user: describe that one.
        try:
            row = (await user_catalog(db, user_id)).get(main.effectiveSpec or "", {})
        except HTTPException:
            row = {}
        efforts = [e for e in row.get("effort_levels") or [] if e in EFFORT_LEVELS]
        default_effort = row.get("default_effort") if row.get("default_effort") in efforts else None
        model = main.effectiveSpec
    return AgentModelChoiceOut(
        agentSlug=agent.slug, model=model, efforts=efforts, defaultEffort=default_effort,
        slots=out, runnable=bool(out) and all(s.available for s in out),
    )


async def get_model_choice(db: AsyncSession, user_id: str, agent_id: str) -> AgentModelChoiceOut:
    """An agent's model slots with this user's choices, and whether it can run now."""
    agent = await get_usable_agent(db, user_id, agent_id)
    return await _choice(db, user_id, agent)


async def put_model_choice(
    db: AsyncSession, user_id: str, agent_id: str, body: AgentModelChoiceWrite
) -> AgentModelChoiceOut:
    """Set (or clear, with null) the user's model for some slots, or for every slot.

    A spec outside the user's offered set is refused with ``422
    model_provider_inactive``; an unknown slot with 422 too. One transaction.
    """
    agent = await get_usable_agent(db, user_id, agent_id)
    slots = await fetch_model_slots(user_id, agent.slug)
    known = [s["slot"] for s in slots]
    if "all" in body.model_fields_set:
        changes: dict[str, str | None] = {slot: body.all for slot in known}
    else:
        changes = dict(body.slots or {})
        unknown = [slot for slot in changes if slot not in known]
        if unknown:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                                detail={"code": "model_slot_unknown", "message": "This agent has no such model slot."})
    await check_specs_offered(db, user_id, [spec for spec in changes.values() if spec])
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    for slot, spec in changes.items():
        await db.execute(delete(UserAgentModelOverrideTable).where(
            UserAgentModelOverrideTable.user_id == user_id,
            UserAgentModelOverrideTable.agent_slug == agent.slug,
            UserAgentModelOverrideTable.slot == slot,
        ))
        if spec:
            db.add(UserAgentModelOverrideTable(user_id=user_id, agent_slug=agent.slug, slot=slot,
                                               model_spec=spec, updated_at=now))
    await db.commit()
    logger.info("agent_model_choice_saved", "Saved a user's model choice for an agent", agent_slug=agent.slug,
                slots=len(changes), cleared=sum(1 for v in changes.values() if not v),
                user_ref=hash_identifier(user_id))
    return await _choice(db, user_id, agent)


# ---------------------------------------------------------------------------
# The builder's model list (GET /v1/catalog/models)
# ---------------------------------------------------------------------------
async def builder_model_choices(db: AsyncSession, user_id: str) -> list[dict[str, Any]]:
    """The picker list flattened for ``GET /v1/catalog/models``: ``{id, label, default, provider}``.

    The model the picker marks is the preselected one.
    """
    return [
        {"id": model.spec, "label": model.name, "default": model.default, "provider": group.id}
        for group in (await picker(db, user_id)).providers for model in group.models
    ]


__all__ = [
    "CODE_MODEL_INACTIVE",
    "RunModels",
    "builder_model_choices",
    "catalog_by_spec",
    "catalog_cache",
    "check_definition_models",
    "check_specs_offered",
    "check_workflow_models",
    "default_chat_model",
    "definition_slots",
    "definition_specs",
    "effective_specs",
    "fetch_model_slots",
    "get_model_choice",
    "is_offered_kind",
    "main_model_spec",
    "model_name",
    "newest_first",
    "offered_rows",
    "offered_specs",
    "picker",
    "positive_int",
    "put_model_choice",
    "release_date",
    "require_run_models",
    "resolve_run_models",
    "run_overrides",
    "side_call_model",
    "slots_with_overrides",
    "specs_providers",
    "unavailable_reason",
    "user_catalog",
    "user_overrides",
    "workflow_specs",
]
