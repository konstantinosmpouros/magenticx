"""The model catalogue: which models exist and what each can do (plan 47 §3.10).

Collected, never hand-written. Per model spec it holds up to four layers,
merged strongest first:

1. **override** — the admin's ``MODEL_OVERRIDES`` (any fact, or ``hidden``)
   and the facts an admin endpoint declares in ``LLM_ENDPOINTS``;
2. **provider** — what the provider's own list said when a user's key was
   validated (Anthropic and Google describe their models; a vLLM gives its
   window; OpenAI and xAI give ids only);
3. **models.dev** — ``https://models.dev/api.json``, fetched once a day;
4. **langchain** — the installed LangChain package's bundled profile, the
   offline fallback (possibly stale).

A dated snapshot (``gpt-5-2025-08-07``) takes, after its own override /
provider / models.dev facts, its base model's (``gpt-5``), and only then the
LangChain profiles. ``offered`` = a known context window + tool calling + not
hidden (``ModelFacts.offered``). Embedding models are collected too, as
``kind = embedding`` (models.dev's ``type``; Google's list says which models
only embed), with their ``dimensions`` when a source states them: they feed the
bridge's embedding-model choice only.

**Storage.** One row per spec in ``agent_runtime.model_catalog`` with the
provider and models.dev layers as fetched, the merged facts, each fact's
source and ``fetched_at``. Rows are loaded into memory at boot (the harness
reads facts synchronously, on every build and model call); every write goes
to the table and the memory copy together.

**Refresh.** One task in the lifespan, daily, like the skill sync. One ``GET``
that sends no key, no cookie and no user data; the response is size-capped,
each entry schema-validated (a bad entry is skipped, never the whole
refresh) and stored as data, never executed. A failed refresh writes nothing,
so the last good rows stay; it logs ``model_catalog_refresh_failed`` and the
next day tries again. Prices are estimates for the Usage tab only.

**Custom model servers** (plan 47 §3.12) are one user's own, so nothing about
them is ever stored here or cached: a ``endpoint:custom-<hex>`` spec's facts
are merged per read from the facts the call's credentials carry for it (the
bridge's: the server's own list, a models.dev match, or the user's entry),
then a models.dev match on the model id (:meth:`ModelCatalog.dev_match`).
A key check of a custom server never writes its list to the table either.
"""
from __future__ import annotations

import asyncio
import json
import random
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx
import psycopg
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, ValidationError

from core.logging import get_logger
from core.settings import settings
from harness.models.credentials import ProviderCredentials, current_credentials
from harness.models.errors import UnknownProvider
from harness.models.facts import FactSource, ModelFacts, clean_layer, merge_layers
from harness.models.providers import KeyCheck, all_adapters, provider_adapter
from harness.models.spec import (
    BUILTIN_PROVIDERS,
    InvalidModelSpec,
    ModelSpec,
    base_model,
    is_custom_provider_id,
    is_model_id,
    parse_spec,
)

logger = get_logger(__name__)

#: models.dev provider id -> ours. Only the providers this service can build.
_DEV_PROVIDERS: dict[str, str] = {provider: provider for provider in BUILTIN_PROVIDERS}

#: The most model ids one provider list may add to the catalogue.
MAX_LISTED_MODELS = 2000

_DDL = """
CREATE TABLE IF NOT EXISTS model_catalog (
    spec TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    dev_facts JSONB,
    provider_facts JSONB,
    facts JSONB NOT NULL,
    sources JSONB NOT NULL,
    fetched_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS model_catalog_provider_idx ON model_catalog (provider);
"""

_COMMENTS = (
    "COMMENT ON TABLE model_catalog IS 'Plan 47: the model catalogue - one row per provider:model spec, "
    "collected from models.dev and the providers'' own lists, merged with admin overrides'",
    "COMMENT ON COLUMN model_catalog.dev_facts IS 'What models.dev said, as validated (last good)'",
    "COMMENT ON COLUMN model_catalog.provider_facts IS 'What the provider''s own model list said'",
    "COMMENT ON COLUMN model_catalog.facts IS 'The merged facts the services read'",
    "COMMENT ON COLUMN model_catalog.sources IS 'fact -> override | provider | models.dev | langchain'",
)


class CatalogFetchFailed(Exception):
    """models.dev could not be fetched or read; nothing is written."""


@dataclass(frozen=True)
class RefreshResult:
    """``POST /catalog/models/refresh``'s answer (plan 47 §5)."""

    updated: int
    skipped: int
    failed: bool


# ---------------------------------------------------------------------------
# models.dev
# ---------------------------------------------------------------------------
class _DevModel(BaseModel):
    """One models.dev model entry; only what the catalogue reads, bounded by ``clean_layer``."""

    model_config = ConfigDict(extra="ignore")

    id: str
    type: str | None = None
    name: str | None = None
    reasoning: bool | None = None
    tool_call: bool | None = None
    temperature: bool | None = None
    release_date: str | None = None
    limit: dict[str, Any] | None = None
    modalities: dict[str, Any] | None = None
    reasoning_options: list[dict[str, Any]] | None = None
    cost: dict[str, Any] | None = None


#: models.dev ``type`` → our kind. No type (most entries) or ``chat`` is a chat
#: model; image, speech, transcription, realtime, reranking, video are neither picker's.
_DEV_KINDS: dict[str | None, str] = {None: "chat", "chat": "chat", "embedding": "embedding"}


def dev_layer(entry: _DevModel) -> dict[str, Any]:
    """The catalogue layer one models.dev entry describes.

    The window is the input limit when models.dev states one (``gpt-6-luna``:
    922 000 of a 1 050 000 context shared with the output), else the context.
    Effort levels: those of a ``type: effort`` option; a model whose options
    have none (a toggle, a token budget) takes none. An embedding model's
    ``limit.output`` is its vector length (OpenAI's 1536 / 3072); a value of 1
    (models.dev's placeholder for Gemini) is unknown.
    """
    limit = entry.limit or {}
    kind = _DEV_KINDS.get(entry.type, "other")
    output = limit.get("output")
    dimensions = output if kind == "embedding" and isinstance(output, int) and output > 1 else None
    levels: list[str] | None = None
    if entry.reasoning_options is not None:
        levels = []
        for option in entry.reasoning_options:
            if isinstance(option, Mapping) and option.get("type") == "effort" and isinstance(option.get("values"), list):
                levels.extend(str(value) for value in option["values"])
    elif entry.reasoning is False:
        levels = []
    cost = entry.cost or {}
    price = {"input": cost.get("input"), "output": cost.get("output")} if "input" in cost and "output" in cost else None
    inputs = (entry.modalities or {}).get("input")
    return clean_layer({
        "name": entry.name,
        "context_window": limit.get("input") or limit.get("context"),
        "max_output": output if kind != "embedding" else None,
        "reasoning": entry.reasoning,
        "effort_levels": levels,
        "tool_calling": entry.tool_call,
        "inputs": inputs,
        "release_date": entry.release_date,
        "price": price,
        "temperature": entry.temperature,
        "kind": kind,
        "dimensions": dimensions,
    })


def parse_models_dev(payload: Any) -> tuple[dict[str, dict[str, Any]], int]:
    """Our providers' models from a decoded ``api.json``: ``({spec: layer}, skipped)``.

    Raises :class:`CatalogFetchFailed` when the document is not the expected
    shape at all; a single bad entry is only counted as skipped.
    """
    if not isinstance(payload, Mapping):
        raise CatalogFetchFailed("models.dev payload is not an object")
    layers: dict[str, dict[str, Any]] = {}
    skipped = 0
    for dev_id, provider in _DEV_PROVIDERS.items():
        block = payload.get(dev_id)
        models = block.get("models") if isinstance(block, Mapping) else None
        if not isinstance(models, Mapping):
            continue
        for key, raw in models.items():
            try:
                entry = _DevModel.model_validate(raw)
            except ValidationError:
                skipped += 1
                continue
            if entry.id != key or not is_model_id(entry.id):
                skipped += 1
                continue
            layer = dev_layer(entry)
            if not layer:
                skipped += 1
                continue
            layers[f"{provider}:{entry.id}"] = layer
    if not layers:
        raise CatalogFetchFailed("models.dev listed none of our providers' models")
    return layers, skipped


async def fetch_models_dev() -> Any:
    """GET the models.dev document: no key, no cookies, no user data; bounded in time and size."""
    cfg = settings.model_catalog
    timeout = httpx.Timeout(cfg.timeout_seconds)
    try:
        async with httpx.AsyncClient(
            timeout=timeout, follow_redirects=True, max_redirects=3,
            headers={"User-Agent": "magenticx-model-catalog", "Accept": "application/json"},
        ) as client:
            async with client.stream("GET", cfg.source_url) as response:
                if response.status_code != 200:
                    raise CatalogFetchFailed(f"status {response.status_code}")
                if response.url.scheme != "https":
                    raise CatalogFetchFailed("models.dev answered over plain HTTP")
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) > cfg.max_bytes:
                        raise CatalogFetchFailed("models.dev response is over the size cap")
    except httpx.HTTPError as exc:
        raise CatalogFetchFailed(type(exc).__name__) from None
    try:
        return json.loads(bytes(body))
    except ValueError:
        raise CatalogFetchFailed("models.dev response is not JSON") from None


# ---------------------------------------------------------------------------
# The catalogue in memory
# ---------------------------------------------------------------------------
class ModelCatalog:
    """The catalogue's layers in memory, and the merged facts read from them.

    The provider and models.dev layers mirror the table; the override and
    LangChain layers are read live (settings, installed packages), so a
    redeploy with a new override applies at once.
    """

    def __init__(self) -> None:
        self._dev: dict[str, dict[str, Any]] = {}
        self._provider: dict[str, dict[str, Any]] = {}
        self._fetched: dict[str, datetime] = {}
        self._cache: dict[str, ModelFacts] = {}

    # -- loading -------------------------------------------------------------
    def load_rows(self, rows: Iterable[Mapping[str, Any]]) -> None:
        """Replace the stored layers with ``rows`` (the table, at boot)."""
        self._dev, self._provider, self._fetched = {}, {}, {}
        for row in rows:
            spec = str(row["spec"])
            dev = clean_layer(row.get("dev_facts")) if row.get("dev_facts") is not None else None
            provider = clean_layer(row.get("provider_facts")) if row.get("provider_facts") is not None else None
            if dev is not None:
                self._dev[spec] = dev
            if provider is not None:
                self._provider[spec] = provider
            if isinstance(row.get("fetched_at"), datetime):
                self._fetched[spec] = row["fetched_at"]
        self._cache.clear()

    def _merge(self, target: dict[str, dict[str, Any]], layers: Mapping[str, dict[str, Any]],
               fetched_at: datetime) -> None:
        """Store ``layers`` into one stored layer (``target``), stamped ``fetched_at``; forget the merged facts."""
        for spec, layer in layers.items():
            target[spec] = layer
            self._fetched[spec] = fetched_at
        self._cache.clear()

    def merge_dev(self, layers: Mapping[str, dict[str, Any]], fetched_at: datetime) -> None:
        """Take a refresh's models.dev layers; specs it skipped keep their last good layer."""
        self._merge(self._dev, layers, fetched_at)

    def merge_provider(self, layers: Mapping[str, dict[str, Any]], fetched_at: datetime) -> None:
        """Take what a provider's list said (the ids it listed, with whatever facts it gave)."""
        self._merge(self._provider, layers, fetched_at)

    def invalidate(self) -> None:
        """Forget the merged facts, so the next read merges again (tests: overrides never change in a running service)."""
        self._cache.clear()

    def is_empty(self) -> bool:
        """Whether nothing has been collected yet (a first boot)."""
        return not self._dev and not self._provider

    def stored_specs(self) -> list[str]:
        """The specs with a row: collected from models.dev or a provider list."""
        return sorted(set(self._dev) | set(self._provider))

    def stored_layers(self, spec: str) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
        """``(dev_facts, provider_facts)`` as the table stores them."""
        return self._dev.get(spec), self._provider.get(spec)

    def fetched_at(self, spec: str) -> datetime | None:
        """When ``spec``'s stored layers were last collected."""
        return self._fetched.get(spec)

    def dev_match(self, model_id: str) -> tuple[str, dict[str, Any]] | None:
        """models.dev's description of a model a custom server serves, matched by its id.

        Tries the id itself, then its last ``/`` segment (``openai/gpt-4o`` on a
        gateway → ``gpt-4o``), each as ``<built-in provider>:<id>`` in
        ``BUILTIN_PROVIDERS`` order; the first hit's ``(spec, layer)``, else ``None``.
        """
        candidates = list(dict.fromkeys([model_id, model_id.rsplit("/", 1)[-1]]))
        for candidate in candidates:
            for provider in BUILTIN_PROVIDERS:
                layer = self._dev.get(f"{provider}:{candidate}")
                if layer:
                    return f"{provider}:{candidate}", dict(layer)
        return None

    # -- reading -------------------------------------------------------------
    @staticmethod
    def _override_layer(spec: str) -> tuple[dict[str, Any], bool]:
        """The admin's facts for ``spec`` (an override, or an endpoint's declaration) and ``hidden``."""
        layer: dict[str, Any] = {}
        hidden = False
        parsed = parse_spec(spec)
        try:
            endpoint_layers = provider_adapter(parsed.provider).endpoint_layers()
        except UnknownProvider:
            endpoint_layers = {}
        layer.update(endpoint_layers.get(parsed.model) or {})
        override = settings.model_catalog.overrides.get(spec)
        if override is not None:
            hidden = override.hidden
            layer.update(clean_layer(override.model_dump(mode="json", exclude_none=True, exclude={"hidden"})))
        return layer, hidden

    @staticmethod
    def _langchain_layer(provider: str, model: str) -> dict[str, Any]:
        """What the installed LangChain package knows about ``model`` (``{}`` for an unknown provider)."""
        try:
            return provider_adapter(provider).langchain_layer(model)
        except UnknownProvider:
            return {}

    def _layers(self, parsed: ModelSpec) -> tuple[list[tuple[FactSource, Mapping[str, Any]]], bool]:
        """``parsed``'s layers, strongest first (its own, then its dated snapshot's base), and ``hidden``."""
        def own_layers(spec: str) -> tuple[list[tuple[FactSource, Mapping[str, Any]]], bool]:
            override, hidden = self._override_layer(spec)
            return [
                ("override", override),
                ("provider", self._provider.get(spec) or {}),
                ("models.dev", self._dev.get(spec) or {}),
            ], hidden

        layers, hidden = own_layers(parsed.spec)
        base = base_model(parsed.model)
        if base is not None:
            layers += own_layers(f"{parsed.provider}:{base}")[0]
        layers.append(("langchain", self._langchain_layer(parsed.provider, parsed.model)))
        if base is not None:
            layers.append(("langchain", self._langchain_layer(parsed.provider, base)))
        return layers, hidden

    def _custom_facts(self, parsed: ModelSpec, credentials: ProviderCredentials) -> ModelFacts:
        """A custom server model's facts: the call's own (as an override), then a models.dev match. Never cached."""
        custom = credentials.endpoint(parsed.provider)
        declared = custom.models.get(parsed.model) if custom is not None else None
        own = clean_layer(declared.model_dump(mode="json", exclude_unset=True, exclude_none=True)) if declared else {}
        match = self.dev_match(parsed.model)
        layers: list[tuple[FactSource, Mapping[str, Any]]] = [
            ("override", own),
            ("models.dev", match[1] if match else {}),
            # An OpenAI-compatible chat endpoint calls tools unless a source says otherwise;
            # the bridge offered the model on that assumption (plan 47 §3.12).
            ("override", {"tool_calling": True}),
        ]
        return merge_layers(parsed.spec, parsed.provider, parsed.model, layers)

    def facts(self, spec: str, credentials: ProviderCredentials | None = None) -> ModelFacts | None:
        """The merged facts of ``spec`` (all unknown for a model nothing describes); ``None`` for a bad spec.

        A custom server's spec is merged from ``credentials`` (default: the
        ones bound for this request) on every read, never cached or stored.
        """
        try:
            parsed = parse_spec(spec)
        except InvalidModelSpec:
            return None
        if is_custom_provider_id(parsed.provider):
            return self._custom_facts(parsed, credentials if credentials is not None else current_credentials())
        cached = self._cache.get(spec)
        if cached is not None:
            return cached
        layers, hidden = self._layers(parsed)
        merged = merge_layers(spec, parsed.provider, parsed.model, layers, hidden=hidden,
                              fetched_at=self._fetched.get(spec))
        self._cache[spec] = merged
        return merged

    def all(self) -> list[ModelFacts]:
        """Every catalogue row: the collected specs, the overridden ones, the endpoints' models."""
        specs = set(self.stored_specs()) | set(settings.model_catalog.overrides)
        for adapter in all_adapters():
            specs.update(f"{adapter.id}:{model}" for model in adapter.endpoint_layers())
        rows = (self.facts(spec) for spec in sorted(specs))
        return [row for row in rows if row is not None]


#: The process's catalogue (model facts are platform data, the same for every user).
CATALOG = ModelCatalog()


def model_facts(spec: str | None, credentials: ProviderCredentials | None = None) -> ModelFacts | None:
    """The catalogue's facts for ``spec`` (``None`` for no spec or a malformed one).

    ``credentials`` matters only for a custom server's spec (default: this request's).
    """
    return CATALOG.facts(spec, credentials) if spec else None


#: The facts a custom server's key check reports per model (plan 47 §3.12), bounded.
MAX_CUSTOM_FACT_MODELS = 200
_CUSTOM_FACT_KEYS = ("name", "max_output", "reasoning", "effort_levels", "tool_calling", "inputs", "kind", "dimensions")


def custom_validation_facts(check: KeyCheck) -> dict[str, dict[str, Any]]:
    """Per model a custom server listed: its context window and where it came from, and what else is known.

    The server's own window (vLLM's ``max_model_len``) wins, ``context_source =
    "server"``; else a models.dev match on the model id (:meth:`ModelCatalog.dev_match`),
    which also gives its other facts, ``"models.dev"``; else the window is
    unknown (``null``) and the user may enter it in Settings. Nothing is stored.
    """
    facts: dict[str, dict[str, Any]] = {}
    for model in sorted(check.models)[:MAX_CUSTOM_FACT_MODELS]:
        server = clean_layer(check.facts.get(model))
        match = CATALOG.dev_match(model)
        dev = match[1] if match else {}
        entry: dict[str, Any] = {key: dev[key] for key in _CUSTOM_FACT_KEYS if dev.get(key) not in (None, [], ())}
        if server.get("context_window") is not None:
            entry.update(context_window=server["context_window"], context_source="server")
        elif dev.get("context_window") is not None:
            entry.update(context_window=dev["context_window"], context_source="models.dev")
        else:
            entry.update(context_window=None, context_source=None)
        facts[model] = entry
    return facts


# ---------------------------------------------------------------------------
# The table
# ---------------------------------------------------------------------------
class CatalogStore:
    """``model_catalog`` over the shared ``agent_runtime`` pool (DDL on boot, parameterised SQL)."""

    def __init__(self, pool: Any) -> None:
        self._pool = pool

    async def setup(self) -> None:
        """Create the table if absent (run once from the lifespan)."""
        async with self._pool.connection() as conn:
            await conn.execute(_DDL)
            for statement in _COMMENTS:
                await conn.execute(statement)

    async def load(self) -> list[dict[str, Any]]:
        """Every row (a few hundred at most)."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT spec, provider, model, dev_facts, provider_facts, fetched_at FROM model_catalog"
            )
            rows = await cur.fetchall()
        return [dict(row) for row in rows]

    async def save(self, catalog: ModelCatalog, specs: Iterable[str]) -> int:
        """Write ``specs``' layers and merged facts, in one transaction. Returns the row count."""
        now = datetime.now(UTC)
        params = []
        for spec in specs:
            facts = catalog.facts(spec)
            if facts is None:
                continue
            dev, provider = catalog.stored_layers(spec)
            wire = facts.to_wire()
            params.append((
                spec, facts.provider, facts.model,
                Jsonb(dev) if dev is not None else None,
                Jsonb(provider) if provider is not None else None,
                Jsonb({key: value for key, value in wire.items() if key not in ("sources", "fetched_at")}),
                Jsonb(wire["sources"]),
                catalog.fetched_at(spec) or now,
            ))
        if not params:
            return 0
        async with self._pool.connection() as conn:
            async with conn.transaction():
                async with conn.cursor() as cur:
                    await cur.executemany(
                        "INSERT INTO model_catalog (spec, provider, model, dev_facts, provider_facts, facts, sources, "
                        "fetched_at, updated_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, now()) "
                        "ON CONFLICT (spec) DO UPDATE SET dev_facts = EXCLUDED.dev_facts, "
                        "provider_facts = EXCLUDED.provider_facts, facts = EXCLUDED.facts, "
                        "sources = EXCLUDED.sources, fetched_at = EXCLUDED.fetched_at, updated_at = now()",
                        params,
                    )
        return len(params)


_store: CatalogStore | None = None
#: One writer at a time: the daily refresh and a key validation may overlap.
_write_lock = asyncio.Lock()


def set_catalog_store(store: CatalogStore | None) -> None:
    """Bind the lifespan's store (``None`` at shutdown)."""
    global _store
    _store = store


async def load_catalog() -> int:
    """Read the table into memory (boot). Returns the row count."""
    if _store is None:
        return 0
    rows = await _store.load()
    CATALOG.load_rows(rows)
    logger.info("model_catalog_loaded", "Loaded the model catalogue", rows=len(rows))
    return len(rows)


async def refresh_catalog() -> RefreshResult:
    """Fetch models.dev now and store what it says; on failure keep every row as it was."""
    try:
        layers, skipped = parse_models_dev(await fetch_models_dev())
    except CatalogFetchFailed as exc:
        logger.warning("model_catalog_refresh_failed", "Model catalogue refresh failed; keeping the last good rows",
                       reason=str(exc))
        return RefreshResult(updated=0, skipped=0, failed=True)
    async with _write_lock:
        CATALOG.merge_dev(layers, datetime.now(UTC))
        # Every row, not only the refreshed ones: a snapshot's merge reads its base's facts.
        written = await _store.save(CATALOG, CATALOG.stored_specs()) if _store is not None else 0
    logger.info("model_catalog_refreshed", "Refreshed the model catalogue from models.dev",
                updated=len(layers), skipped=skipped, rows=written)
    return RefreshResult(updated=len(layers), skipped=skipped, failed=False)


async def record_provider_facts(provider_id: str, check: KeyCheck) -> None:
    """Store what a provider's own list said: every id it listed, and the facts it gave.

    Model ids and capabilities are public data; nothing about the key or the
    user is kept. A store failure is logged and leaves validation unaffected.
    A user's custom server is never recorded: its list is that user's own.
    """
    if is_custom_provider_id(provider_id):
        return
    layers: dict[str, dict[str, Any]] = {}
    for model in check.models[:MAX_LISTED_MODELS]:
        try:
            spec = parse_spec(f"{provider_id}:{model}").spec
        except InvalidModelSpec:
            continue
        layers[spec] = clean_layer(check.facts.get(model))
    if not layers:
        return
    async with _write_lock:
        CATALOG.merge_provider(layers, datetime.now(UTC))
        if _store is None:
            return
        try:
            await _store.save(CATALOG, CATALOG.stored_specs())
        except (psycopg.Error, OSError) as exc:
            logger.warning("model_catalog_provider_facts_unsaved", "Could not store a provider's model facts",
                           provider=provider_id, error_type=type(exc).__name__)


async def record_embedding_dimensions(spec: str, dimensions: int) -> None:
    """Remember an embedding model's vector length, learned from its first answer.

    Only when no source stated it: what models.dev or an admin says wins. A
    store failure is logged; the call that learned it is unaffected.
    """
    try:
        if is_custom_provider_id(parse_spec(spec).provider):
            return  # one user's own server: nothing about it is stored
    except InvalidModelSpec:
        return
    facts = CATALOG.facts(spec)
    if facts is None or facts.kind != "embedding" or facts.dimensions is not None:
        return
    async with _write_lock:
        _dev, provider = CATALOG.stored_layers(spec)
        CATALOG.merge_provider({spec: clean_layer({**(provider or {}), "kind": "embedding",
                                                   "dimensions": dimensions})}, datetime.now(UTC))
        if _store is None:
            return
        try:
            await _store.save(CATALOG, [spec])
        except (psycopg.Error, OSError) as exc:
            logger.warning("model_catalog_dimensions_unsaved", "Could not store an embedding model's dimensions",
                           spec=spec, error_type=type(exc).__name__)


async def run_model_catalog_refresh_loop() -> None:
    """The lifespan task: refresh at once on an empty catalogue, else after a delay; then daily (± 10 %)."""
    cfg = settings.model_catalog
    if not cfg.enabled:
        logger.info("model_catalog_refresh_disabled", "Model catalogue refresh is off (MODEL_CATALOG_REFRESH_ENABLED=false)")
        return
    await asyncio.sleep(0 if CATALOG.is_empty() else cfg.initial_delay_seconds)
    while True:
        try:
            await refresh_catalog()
        except asyncio.CancelledError:
            raise
        except (psycopg.Error, OSError, RuntimeError) as exc:
            # A database or pool failure: the rows in memory and in the table stay as they were.
            logger.error("model_catalog_refresh_failed", "Model catalogue refresh could not be stored; will retry",
                         exc_info=True, error_type=type(exc).__name__)
        await asyncio.sleep(cfg.refresh_interval_hours * 3600 * random.uniform(0.9, 1.1))  # nosec B311


__all__ = [
    "CATALOG",
    "CatalogFetchFailed",
    "CatalogStore",
    "ModelCatalog",
    "MAX_CUSTOM_FACT_MODELS",
    "RefreshResult",
    "custom_validation_facts",
    "dev_layer",
    "fetch_models_dev",
    "load_catalog",
    "model_facts",
    "parse_models_dev",
    "record_embedding_dimensions",
    "record_provider_facts",
    "refresh_catalog",
    "run_model_catalog_refresh_loop",
    "set_catalog_store",
]
