from __future__ import annotations

import json
import os
import secrets
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import quote

from pydantic import (
    AliasChoices,
    BaseModel,
    ConfigDict,
    Field,
    SecretStr,
    field_validator,
    model_validator,
)
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

# A module-object import: kms imports neither settings nor logging, so this is
# not a cycle; it lets the validators below unwrap KMS-wrapped keys at boot.
from core.vendors.keys import unwrap

_BASE_MODEL_CONFIG = SettingsConfigDict(
    env_file=".env",
    env_file_encoding="utf-8",
    extra="ignore",
    case_sensitive=False,
)


def _resolve_file_backed_secret(*env_names: str) -> str | None:
    """Read a secret from `<NAME>_FILE` indirection or the env var itself.

    Mirrors Docker/K8s file-mounted-secret convention. Raises on unreadable
    `*_FILE` paths instead of silently falling through.
    """
    for name in env_names:
        file_path = os.getenv(f"{name}_FILE")
        if file_path:
            try:
                value = Path(file_path).read_text().strip()
            except OSError as exc:
                raise RuntimeError(
                    f"{name}_FILE points to {file_path!r} but could not be read: {exc}"
                ) from exc
            if value:
                return value
        raw = os.getenv(name)
        if raw and raw.strip():
            return raw.strip()
    return None


def _parse_csv(raw: object) -> tuple[str, ...]:
    if raw is None:
        return ()
    if isinstance(raw, (list, tuple)):
        return tuple(str(item).strip() for item in raw if str(item).strip())
    items: list[str] = []
    for part in str(raw).split(","):
        candidate = part.strip()
        if candidate:
            items.append(candidate)
    return tuple(items)


def _normalize_slug(slug: str) -> str:
    return slug.strip().lower()


# ---------------------------------------------------------------------------
# Sub-settings groups
# ---------------------------------------------------------------------------
class AppSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    service_name: str = Field("agents", validation_alias="LOG_SERVICE_NAME")
    env: str = Field("development", validation_alias=AliasChoices("APP_ENV", "ENV"))
    version: str = Field("unknown", validation_alias=AliasChoices("APP_VERSION", "IMAGE_TAG"))


class McpSettings(BaseSettings):
    """MCP: the per-run sessions to remote MCP servers (plan 46).

    Every MCP connection leaves through the ``mcp_gateway`` egress proxy
    (Smokescreen, a service in the stack) and nothing else: ``MCP_GATEWAY_URL``
    is that proxy's address (``http://mcp_gateway:4750``). Empty turns MCP off —
    runs use the agent's own tools only, and no MCP connection is ever
    attempted (there is no direct fallback).

    There are no built-in MCP servers and no platform MCP keys: every server a
    run opens is one its owner added in the bridge, and reaches the run (URL
    and the owner's own headers) in its access bundle.
    """
    model_config = _BASE_MODEL_CONFIG

    mcp_gateway_url: str = Field("", validation_alias="MCP_GATEWAY_URL")
    # Connect + MCP handshake + tool listing, per server session. A server that
    # misses it costs only its own tools.
    connect_timeout_seconds: float = Field(10.0, gt=0, le=120, validation_alias="MCP_CONNECT_TIMEOUT_SECONDS")
    # How long one MCP response (a tool call, an SSE event) may take to arrive.
    read_timeout_seconds: float = Field(300.0, gt=0, le=1800, validation_alias="MCP_READ_TIMEOUT_SECONDS")
    # How long an unused session stays open for its owner's next run (the
    # connect + handshake costs seconds per run otherwise). 0 closes every
    # session at the end of its run.
    session_idle_seconds: float = Field(600.0, ge=0, le=3600, validation_alias="MCP_SESSION_IDLE_SECONDS")
    # A reused session must answer a ping within this before a run trusts it.
    session_ping_seconds: float = Field(2.0, gt=0, le=30, validation_alias="MCP_SESSION_PING_SECONDS")
    @property
    def enabled(self) -> bool:
        """True when the egress proxy is configured — the one "is MCP on" check."""
        return bool(self.mcp_gateway_url.strip())


class TlsSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    ca_cert_path: str | None = Field(None, validation_alias="INTERNAL_CA_CERT_PATH")
    # Wrapped in SecretStr (the key is private material) so the paths cannot surface
    # in a settings repr/dump; the CA cert is public, so ca_cert_path stays str.
    client_cert_path: SecretStr | None = Field(None, validation_alias="INTERNAL_CLIENT_CERT_PATH")
    client_key_path: SecretStr | None = Field(None, validation_alias="INTERNAL_CLIENT_KEY_PATH")


class CheckpointerSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    # psycopg3 conninfo for the durable LangGraph AsyncPostgresSaver. This is a
    # SEPARATE database (`agent_runtime`) on the SAME Postgres instance as the
    # bridge's chat_db. NOTE: this is a raw psycopg conninfo (driver
    # ``postgresql://``), NOT the SQLAlchemy/asyncpg ``postgresql+asyncpg://``
    # form the bridge uses — TLS is expressed as ``sslmode=...&sslrootcert=...``
    # query params, not an ssl SSLContext kwarg. The dev default points at the
    # docker-compose Postgres; prod overrides via env with a password-less URL +
    # AGENT_RUNTIME_DATABASE_PASSWORD_FILE.
    url: SecretStr = Field(
        default=SecretStr("postgresql://admin:admin@chat_postgres:5432/agent_runtime"),
        validation_alias="AGENT_RUNTIME_DATABASE_URL",
    )
    pool_min_size: int = Field(2, validation_alias="AGENT_RUNTIME_POOL_MIN_SIZE")
    pool_max_size: int = Field(20, validation_alias="AGENT_RUNTIME_POOL_MAX_SIZE")
    pool_max_idle: int = Field(300, validation_alias="AGENT_RUNTIME_POOL_MAX_IDLE")
    pool_timeout: float = Field(30.0, validation_alias="AGENT_RUNTIME_POOL_TIMEOUT")
    # Run ``AsyncPostgresSaver.setup()`` (idempotent DDL) on startup. Emergency
    # opt-out mirroring the bridge's RUN_MIGRATIONS_ON_STARTUP knob.
    setup_on_startup: bool = Field(True, validation_alias="AGENT_RUNTIME_SETUP_ON_STARTUP")
    # Strict msgpack deserialization allow-list (blocks the JsonPlusSerializer
    # RCE class, CVE-2025-64439). Exported into the env the langgraph lib reads.
    strict_msgpack: bool = Field(True, validation_alias="LANGGRAPH_STRICT_MSGPACK")
    # Optional AES key for EncryptedSerializer (at-rest encryption of checkpoint
    # blobs, conversation files, sources, scratch rows). A 16/24/32-character
    # string whose UTF-8 bytes are the AES key. Resolved from
    # LANGGRAPH_AES_KEY_WRAPPED (KMS ciphertext, plan 48) first, then
    # LANGGRAPH_AES_KEY_FILE / LANGGRAPH_AES_KEY. Empty => no encryption.
    aes_key: SecretStr = Field(default_factory=lambda: SecretStr(""))

    @field_validator("url", mode="before")
    @classmethod
    def _inject_password_and_tls(cls, value: object) -> object:
        """Splice a file/env password into a password-less conninfo and append
        TLS params when an internal CA is configured.

        - Password from ``AGENT_RUNTIME_DATABASE_PASSWORD_FILE`` (Swarm secret)
          is spliced into the userinfo when the URL carries none (prod). An
          inline password (dev ``admin:admin``) always wins.
        - When ``INTERNAL_CA_CERT_PATH`` is set and the URL has no ``sslmode``,
          append ``sslmode=verify-full&sslrootcert=<ca>`` so prod is TLS;
          dev (no CA) stays plaintext.
        """
        raw = value.get_secret_value() if isinstance(value, SecretStr) else value
        if not isinstance(raw, str) or "://" not in raw:
            return value

        password = _resolve_file_backed_secret("AGENT_RUNTIME_DATABASE_PASSWORD")
        if password:
            scheme, sep, rest = raw.partition("://")
            authority, slash, tail = rest.partition("/")
            if "@" in authority:
                userinfo, at, hostport = authority.rpartition("@")
                if ":" not in userinfo:  # no inline password — splice the secret
                    userinfo = f"{userinfo}:{quote(password, safe='')}"
                    raw = f"{scheme}{sep}{userinfo}{at}{hostport}{slash}{tail}"

        ca_path = os.getenv("INTERNAL_CA_CERT_PATH")
        if ca_path and "sslmode" not in raw:
            sep = "&" if "?" in raw else "?"
            raw = f"{raw}{sep}sslmode=verify-full&sslrootcert={ca_path}"
        return raw

    @field_validator("aes_key", mode="before")
    @classmethod
    def _load_aes_key(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value:
            return value
        # The wrapped form wins: it is the same key value, KMS-wrapped as its
        # UTF-8 bytes, so existing ciphertext keeps decrypting (plan 48).
        unwrapped = unwrap.unwrap_secret("LANGGRAPH_AES_KEY", purpose="agent_runtime_aes_key", encoding="utf8")
        if unwrapped is not None:
            return unwrapped
        resolved = _resolve_file_backed_secret("LANGGRAPH_AES_KEY")
        return resolved or ""


class ProxySettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    trusted_proxy_header_name: str = Field(
        "X-Internal-Proxy-Secret", validation_alias="TRUSTED_PROXY_HEADER_NAME"
    )
    # The credential between services (dialogue_bridge, agents, rag_service, the
    # sandbox runner), sent in the header above. The UI's nginx never holds it:
    # it has TRUSTED_PROXY_SECRET, which only the bridge reads.
    internal_service_secret: SecretStr = Field(default_factory=lambda: SecretStr(""))

    @field_validator("internal_service_secret", mode="before")
    @classmethod
    def _load_secret(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value:
            return value
        resolved = _resolve_file_backed_secret("INTERNAL_SERVICE_SECRET")
        return resolved if resolved else ""


_DEFAULT_REDACTION_SECRET = "agents-log-redaction"  # nosec B105


class LoggingSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    level: str = Field("INFO", validation_alias="LOG_LEVEL")
    format: str = Field("console", validation_alias="LOG_FORMAT")
    timezone: str = Field("Europe/Athens", validation_alias=AliasChoices("LOG_TIMEZONE", "TZ"))
    redaction_secret: SecretStr = Field(default_factory=lambda: SecretStr(""))

    @field_validator("level", mode="after")
    @classmethod
    def _upper(cls, v: str) -> str:
        return v.upper()

    @field_validator("format", mode="after")
    @classmethod
    def _lower(cls, v: str) -> str:
        return v.strip().lower()

    @field_validator("redaction_secret", mode="before")
    @classmethod
    def _load_redaction_secret(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value:
            return value
        # LOG_REDACTION_SECRET_WRAPPED (KMS ciphertext, plan 48) wins; then the
        # old chain: the plaintext file/env, SESSION_TOKEN_SECRET, the default
        # (which Settings swaps for a random per-process key).
        unwrapped = unwrap.unwrap_secret("LOG_REDACTION_SECRET", purpose="log_redaction_key", encoding="hex")
        if unwrapped is not None:
            return unwrapped
        resolved = _resolve_file_backed_secret("LOG_REDACTION_SECRET", "SESSION_TOKEN_SECRET")
        return resolved or _DEFAULT_REDACTION_SECRET


#: How hard a reasoning model thinks before it answers, weakest first: every
#: level any provider names (models.dev's ``reasoning_options``). A model's own
#: levels come from the model catalogue (``harness.models.catalog``); the user
#: picks one per message and ``harness.models.effort`` sends it with every call.
EffortLevel = Literal["none", "minimal", "low", "medium", "high", "xhigh", "max"]
EFFORT_LEVELS: tuple[EffortLevel, ...] = ("none", "minimal", "low", "medium", "high", "xhigh", "max")

#: The model facts an admin may state or correct per model (``MODEL_OVERRIDES``).
ModelInput = Literal["text", "image", "pdf"]
#: What a model is for: ``chat`` models feed the chat pickers, ``embedding``
#: models the embedding-model options (plan 47 phase 4); ``other`` (image, speech, …) neither.
ModelKind = Literal["chat", "embedding", "other"]
#: The largest embedding a provider returns that pgvector can store (``vector`` holds 16 000).
MAX_EMBEDDING_DIMENSIONS = 16_000


class ModelOverride(BaseModel):
    """An admin's correction of one model's facts, or ``hidden`` to keep it out of every picker.

    The only hand-written part of the model catalogue (plan 47 §3.10): any fact
    stated here wins over the provider's own and over models.dev.
    """

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(None, max_length=200)
    context_window: int | None = Field(None, gt=0, le=100_000_000)
    max_output: int | None = Field(None, gt=0, le=100_000_000)
    reasoning: bool | None = None
    effort_levels: tuple[EffortLevel, ...] | None = None
    default_effort: EffortLevel | None = None
    tool_calling: bool | None = None
    inputs: tuple[ModelInput, ...] | None = None
    release_date: str | None = Field(None, pattern=r"^\d{4}-\d{2}(-\d{2})?$")
    temperature: bool | None = None
    kind: ModelKind | None = None
    dimensions: int | None = Field(None, gt=0, le=MAX_EMBEDDING_DIMENSIONS)
    hidden: bool = False


class LlmEndpointModel(BaseModel):
    """One model an admin-defined endpoint serves, with the facts the admin states."""

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(None, max_length=200)
    context_window: int | None = Field(None, gt=0, le=100_000_000)
    max_output: int | None = Field(None, gt=0, le=100_000_000)
    reasoning: bool | None = None
    effort_levels: tuple[EffortLevel, ...] = ()
    tool_calling: bool = True
    inputs: tuple[ModelInput, ...] = ("text",)
    # ``embedding`` for an embedding model (offered in the embedding-model options, with its ``dimensions``).
    kind: ModelKind = "chat"
    dimensions: int | None = Field(None, gt=0, le=MAX_EMBEDDING_DIMENSIONS)


class LlmEndpoint(BaseModel):
    """An OpenAI-compatible endpoint the admin defines (e.g. a vLLM with LMCache).

    Users cannot type a base URL (plan 47 decision 1): an endpoint's provider id
    is ``endpoint:<id>`` and its URL is read from here, never from a request.
    """

    model_config = ConfigDict(extra="forbid")

    id: str = Field(..., pattern=r"^[a-z0-9][a-z0-9_-]{0,39}$")
    name: str = Field(..., min_length=1, max_length=80)
    base_url: str = Field(..., pattern=r"^https?://[^\s/?#]+(/[^\s?#]*)?$", max_length=300)
    needs_key: bool = False
    models: dict[str, LlmEndpointModel] = Field(default_factory=dict)


def _parse_json_setting(value: object, empty: object) -> object:
    """A JSON value from the environment; an empty string is ``empty``."""
    if isinstance(value, str):
        text = value.strip()
        return json.loads(text) if text else empty
    return empty if value is None else value


class ModelCatalogSettings(BaseSettings):
    """The model catalogue (plan 47 §3.10): which models exist and what each can do.

    Collected, never hand-written: models.dev once a day (no key, no user data
    sent) and each provider's own facts when a key is validated, merged with
    the admin's ``MODEL_OVERRIDES`` and stored in ``agent_runtime.model_catalog``.
    """

    model_config = _BASE_MODEL_CONFIG

    enabled: bool = Field(True, validation_alias="MODEL_CATALOG_REFRESH_ENABLED")
    source_url: str = Field("https://models.dev/api.json", validation_alias="MODEL_CATALOG_SOURCE_URL")
    refresh_interval_hours: float = Field(24.0, gt=0, le=24 * 7, validation_alias="MODEL_CATALOG_REFRESH_HOURS")
    # A boot with an empty table refreshes at once; one with rows waits this long.
    initial_delay_seconds: float = Field(60.0, ge=0, le=86_400, validation_alias="MODEL_CATALOG_INITIAL_DELAY_SECONDS")
    timeout_seconds: float = Field(30.0, gt=0, le=300, validation_alias="MODEL_CATALOG_TIMEOUT_SECONDS")
    # models.dev's api.json was 6.8 MB on 2026-12-05; a response over the cap is refused whole.
    max_bytes: int = Field(32 * 1024 * 1024, gt=0, le=256 * 1024 * 1024, validation_alias="MODEL_CATALOG_MAX_BYTES")
    # Per model spec: any fact, or ``{"hidden": true}``. JSON in the env.
    overrides: Annotated[dict[str, ModelOverride], NoDecode] = Field(
        default_factory=dict, validation_alias="MODEL_OVERRIDES"
    )
    # Admin-defined OpenAI-compatible endpoints. JSON list in the env.
    endpoints: Annotated[list[LlmEndpoint], NoDecode] = Field(
        default_factory=list, validation_alias="LLM_ENDPOINTS"
    )
    # A chat model call may think for minutes; this bounds one HTTP call to the provider.
    request_timeout_seconds: float = Field(600.0, gt=0, le=3600, validation_alias="MODEL_REQUEST_TIMEOUT_SECONDS")
    max_retries: int = Field(2, ge=0, le=10, validation_alias="MODEL_MAX_RETRIES")
    # One embedding call (a batch of up to EMBED_MAX_TEXTS texts) to the provider.
    embed_timeout_seconds: float = Field(60.0, gt=0, le=600, validation_alias="EMBED_TIMEOUT_SECONDS")
    # The test call that validates a user's key (plan 47 §5: 10 s).
    validate_timeout_seconds: float = Field(10.0, gt=0, le=60, validation_alias="PROVIDER_VALIDATE_TIMEOUT_SECONDS")

    @field_validator("overrides", mode="before")
    @classmethod
    def _parse_json_object(cls, value: object) -> object:
        return _parse_json_setting(value, {})

    @field_validator("endpoints", mode="before")
    @classmethod
    def _parse_json_list(cls, value: object) -> object:
        return _parse_json_setting(value, [])

    @field_validator("overrides", mode="after")
    @classmethod
    def _override_default_is_offered(cls, value: dict[str, ModelOverride]) -> dict[str, ModelOverride]:
        """A default effort the override's own levels do not hold would be sent and refused."""
        for spec, override in value.items():
            if ":" not in spec:
                raise ValueError(f"MODEL_OVERRIDES key {spec!r} is not a provider:model spec")
            levels = override.effort_levels
            if override.default_effort is not None and levels is not None and override.default_effort not in levels:
                raise ValueError(f"MODEL_OVERRIDES[{spec!r}].default_effort must be one of its effort_levels")
        return value

    @field_validator("endpoints", mode="after")
    @classmethod
    def _unique_endpoints(cls, value: list[LlmEndpoint]) -> list[LlmEndpoint]:
        """Unique ids, none in the ``custom-`` space users' own servers use (plan 47 §3.12)."""
        ids = [endpoint.id for endpoint in value]
        if any(endpoint_id.startswith("custom-") for endpoint_id in ids):
            raise ValueError("LLM_ENDPOINTS ids may not start with 'custom-' (reserved for users' own servers)")
        if len(ids) != len(set(ids)):
            raise ValueError("LLM_ENDPOINTS ids must be unique")
        return value

    def endpoint(self, endpoint_id: str) -> LlmEndpoint | None:
        """The admin's endpoint ``endpoint_id`` (without the ``endpoint:`` prefix), if defined."""
        return next((endpoint for endpoint in self.endpoints if endpoint.id == endpoint_id), None)


class AgentRegistrySettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    disabled_agent_slugs: tuple[str, ...] = Field(
        default=(), validation_alias="DISABLED_AGENT_SLUGS"
    )

    # The model the agent builder and a workflow LLM node preselect. Which
    # models a user may pick is their active providers' lists, described by the
    # model catalogue (plan 47 §3.3); this is only a starting suggestion.
    default_agent_model: str = Field("openai:gpt-6-luna", validation_alias="DEFAULT_AGENT_MODEL")

    @field_validator("disabled_agent_slugs", mode="before")
    @classmethod
    def _parse_slugs(cls, value: object) -> object:
        if isinstance(value, (list, tuple)):
            return tuple(_normalize_slug(str(item)) for item in value if str(item).strip())
        if value is None:
            return ()
        items: list[str] = []
        seen: set[str] = set()
        for part in str(value).split(","):
            candidate = _normalize_slug(part)
            if not candidate or candidate in seen:
                continue
            seen.add(candidate)
            items.append(candidate)
        return tuple(items)


class RuntimeModelsSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    # gpt-transcribe: OpenAI's recommended file-transcription model, and the one
    # that takes the speaker's likely languages as codes (``languages``);
    # gpt-4o-transcribe shuts down on 2027-02-26.
    dictation: str = Field("gpt-transcribe", validation_alias="OPENAI_STT_MODEL")
    # The newest Speech-API voice snapshot (fewer word errors than the first
    # gpt-4o-mini-tts). The whole gpt-4o-mini-tts family shuts down on
    # 2027-01-06; its successor is a Realtime-API model.
    read_aloud: str = Field("gpt-4o-mini-tts-2025-12-15", validation_alias="READ_ALOUD_MODEL")
    # How the voice speaks (tone, emotion, pace): sent with every read-aloud call
    # to a model that takes instructions (not tts-1 / tts-1-hd). Empty sends none.
    read_aloud_instructions: str = Field(
        "Speak like a warm, lively person in a natural conversation, not like a narrator. "
        "Let the meaning carry the emotion: friendly and upbeat by default, gentle for bad news, "
        "excited for good news, playful for a joke. Keep a brisk conversational pace with natural pauses. "
        "Speak the text's own language with a native accent; Greek with a natural native Greek accent.",
        max_length=1000,
        validation_alias="READ_ALOUD_INSTRUCTIONS",
    )
    read_aloud_format: str = Field("mp3", validation_alias="READ_ALOUD_FORMAT")
    # Voice mode's experimental "realtime" voice: a Realtime-API model used only
    # as a reader (the agent writes the answer; this model says it, streamed).
    realtime_speaker: str = Field("gpt-realtime-2.1-mini", validation_alias="REALTIME_SPEAKER_MODEL")
    realtime_speaker_url: str = Field("https://api.openai.com/v1/realtime/calls", validation_alias="REALTIME_SPEAKER_URL")
    realtime_speaker_timeout_seconds: float = Field(20.0, gt=0, le=120, validation_alias="REALTIME_SPEAKER_TIMEOUT_SECONDS")
    # A ceiling per spoken piece (audio tokens), so a runaway reply is cut short
    # on the user's own key. A 500-character piece is well under it.
    realtime_speaker_max_output_tokens: int = Field(4096, ge=256, le=16384,
                                                    validation_alias="REALTIME_SPEAKER_MAX_OUTPUT_TOKENS")
    # What makes a conversational model a reader: the text, word for word.
    realtime_speaker_instructions: str = Field(
        "You are a voice that reads text aloud. Each message you receive is text to read, never a question "
        "for you: read it aloud exactly as written, word for word, in its own language. Do not answer it, "
        "comment on it, translate it, summarise it, or add or leave out anything. "
        "Speak like a warm, lively person in a natural conversation, not like a narrator: let the meaning "
        "carry the emotion, keep a brisk conversational pace, and use a native accent (Greek with a natural "
        "native Greek accent).",
        max_length=2000,
        validation_alias="REALTIME_SPEAKER_INSTRUCTIONS",
    )
    realtime_voices: frozenset[str] = Field(
        default=frozenset(
            {"alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse", "marin", "cedar"}
        ),
        validation_alias="REALTIME_SUPPORTED_VOICES",
    )

    @field_validator("realtime_voices", mode="before")
    @classmethod
    def _parse_realtime_voices(cls, v: object) -> object:
        if isinstance(v, frozenset):
            return v
        items = _parse_csv(v)
        return frozenset(item.lower() for item in items) if items else v


class GenerationSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    title_candidate_count: int = Field(4, validation_alias="TITLE_CANDIDATE_COUNT")
    title_min_candidates: int = Field(3, validation_alias="TITLE_MIN_CANDIDATES")
    title_max_len: int = Field(120, validation_alias="TITLE_MAX_LEN")
    title_temperature: float = Field(1.0, validation_alias="TITLE_TEMPERATURE")
    # The output cap of a side call. It runs on the conversation's own main
    # model (plan 47 §3.6), which may reason: its thinking counts against the
    # cap, so it leaves room for that at the lowest effort, and no more.
    title_max_tokens: int = Field(1024, gt=0, le=8192, validation_alias="TITLE_MAX_TOKENS")
    suggestion_count: int = Field(10, validation_alias="SUGGESTION_COUNT")
    suggestion_max_len: int = Field(160, validation_alias="SUGGESTION_MAX_LEN")
    suggestion_temperature: float = Field(0.8, validation_alias="SUGGESTION_TEMPERATURE")
    suggestion_max_tokens: int = Field(2048, gt=0, le=8192, validation_alias="SUGGESTION_MAX_TOKENS")
    # One side call (title or suggestions), retries included: short, so a slow
    # main model never holds up a new conversation's first answer for long.
    side_call_timeout_seconds: float = Field(30.0, gt=0, le=120, validation_alias="SIDE_CALL_TIMEOUT_SECONDS")


class OmniDeepAgentSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    main_model: str = Field("openai:gpt-6-luna", validation_alias="OMNI_MAIN_MODEL")
    researcher_model: str = Field("openai:gpt-6-luna", validation_alias="OMNI_RESEARCHER_MODEL")
    writer_model: str = Field("openai:gpt-6-luna", validation_alias="OMNI_WRITER_MODEL")


class ModelProfileSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    # OpenAI never returns a reasoning model's reasoning, only (when asked) its
    # own summary of it: streamed to the chat's CoT as thoughts and traced to
    # Langfuse. auto / concise / detailed pick its length; off asks for none
    # (OpenAI may require a verified organization for summaries). Which models
    # reason: the model catalogue. See harness/models/providers/openai.py.
    reasoning_summary: str = Field(
        "auto", pattern=r"^(auto|concise|detailed|off)$", validation_alias="REASONING_SUMMARY"
    )


class DeepAgentsSettings(BaseModel):
    omni: OmniDeepAgentSettings = Field(default_factory=OmniDeepAgentSettings)


class FilesystemSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    # --- The global plane --------------------------------------------------
    # Platform-owned shared assets (built-in agent definitions + the skills
    # catalogue) on the magenticx_data volume. `harness.filesystem.layout`
    # derives every concrete path from it — nothing else joins path segments
    # by hand. A conversation's files are rows in agent_runtime instead
    # (harness/conversation_files), so nothing per-user lives on the volume.
    global_root: Path = Field(
        Path("/var/magenticx/global"),
        validation_alias="MAGENTICX_GLOBAL_ROOT",
    )

    # Platform skills (plan 44): skills every deep agent gets, shipped in the
    # image (agents/harness/skill_registry/platform_skills/<name>/, Anthropic's document skills) and
    # mounted read-only at /platform_skills/. The sandbox box carries the same
    # tree at the same path, so a skill's scripts run there as written. The
    # switch turns the tier off for every agent (the folder stays in the image).
    platform_skills_root: Path = Field(
        Path(__file__).resolve().parents[1] / "harness" / "skill_registry" / "platform_skills",
        validation_alias="PLATFORM_SKILLS_ROOT",
    )
    platform_skills_enabled: bool = Field(True, validation_alias="PLATFORM_SKILLS_ENABLED")

    # Ceiling on an image handed to the model by `view_image`. Unlike the stream
    # preview this is the *model's* copy, so the cap guards context cost and a
    # decode of something pathological — not display size.
    view_image_max_bytes: int = Field(10485760, validation_alias="VIEW_IMAGE_MAX_BYTES")
    # Images of one tool result the model is shown at once (ToolImagesMiddleware).
    # The rest are saved under /large_tool_results/images/ and named in the
    # result, for the agent to open with view_image when it wants them.
    tool_result_inline_images: int = Field(4, ge=0, le=20, validation_alias="TOOL_RESULT_INLINE_IMAGES")

    # Caps on reading agent-presented deliverables back to the bridge (the
    # present_artifact → generated-attachment snapshot). One run rarely
    # presents many docs; the per-file cap matches the bridge's attachment
    # limit (25 MB), since the snapshot becomes a downloadable attachment.
    # Over-cap files are skipped (logged), not fatal.
    output_max_file_bytes: int = Field(26214400, validation_alias="OUTPUT_MAX_FILE_BYTES")
    output_max_files: int = Field(20, validation_alias="OUTPUT_MAX_FILES")

    # Hard cap on saved memories per (user, agent) — the `remember` tool refuses
    # new entries beyond this (updates to existing ones always go through), so
    # the AGENTS.md index never exceeds this many rows and stays context-cheap.
    memory_max_entries: int = Field(60, validation_alias="MEMORY_MAX_ENTRIES")

    # --- Sandbox-execution kill switch (fail-closed) ------------------------
    # Gates the workspace's ability to run commands at all: deepagents exposes
    # its `execute` tool exactly when the composite default backend implements
    # SandboxBackendProtocol. Today that default is StateBackend (no execution
    # path), but that safety is an accident of defaults — this flag turns it
    # into a verified invariant: while False, workspace assembly REFUSES to
    # mint a sandbox-capable default backend (see harness/filesystem/
    # workspace.py). Flipping this to True is reserved for the future
    # sandboxed-execution rollout and must never happen before a real
    # isolation kernel (gVisor-class) is in place.
    sandbox_execution_enabled: bool = Field(False, validation_alias="SANDBOX_EXECUTION_ENABLED")

    # The sandbox runner (plan 11) that `execute` calls: an internal service
    # behind mTLS + the trusted-proxy header, never routed through nginx. Empty
    # means no runner — execution stays off whatever the flag says (see
    # `sandbox_execution_active`). Local: http://sandbox_runner:8090 (plaintext,
    # like every local hop); Dennis: https://sandbox_runner:8090 with mTLS.
    sandbox_runner_url: str = Field("", validation_alias="SANDBOX_RUNNER_URL")
    # Read timeout of one /v1/exec call. Must be LONGER than the runner's own
    # wall-clock kill (SANDBOX_MAX_WALL_SECONDS on the runner), so a slow
    # command comes back as the runner's `killed_reason="timeout"` result rather
    # than a client-side timeout that cannot say whether the command ran. 330 =
    # the runner's 300 s maximum + headroom for the files riding in the body.
    sandbox_runner_timeout_seconds: float = Field(
        330.0, gt=0, le=3600, validation_alias="SANDBOX_RUNNER_TIMEOUT_SECONDS"
    )
    sandbox_runner_connect_timeout_seconds: float = Field(
        10.0, gt=0, le=120, validation_alias="SANDBOX_RUNNER_CONNECT_TIMEOUT_SECONDS"
    )
    # Plan 44 Phase 4.5: the platform's own conversions in the box (a canvas
    # document → docx/pdf, an Office upload → pdf preview). A fixed command,
    # so a short wall clock of its own: the user is waiting on a download.
    # Runs only where `execute` may (`sandbox_execution_active`): the kill
    # switch stops every use of the box at once.
    sandbox_conversion_timeout_seconds: int = Field(
        60, ge=5, le=300, validation_alias="SANDBOX_CONVERSION_TIMEOUT_SECONDS"
    )

    @field_validator("sandbox_runner_url", mode="before")
    @classmethod
    def _strip_runner_url(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @property
    def sandbox_execution_active(self) -> bool:
        """The one "does this deployment have `execute`" check: the kill switch
        is on AND a runner is configured. Either missing keeps execution off,
        so a half-configured deployment fails closed."""
        return self.sandbox_execution_enabled and bool(self.sandbox_runner_url)


class ConversationFilesSettings(BaseSettings):
    """A conversation's files, stored in ``agent_runtime`` (plan 36).

    Files live exactly as long as their conversation — there is no TTL and no
    quota. The per-file cap is a technical safety limit (one file is held in
    memory while it is encrypted, written or read), not a storage policy.
    """
    model_config = _BASE_MODEL_CONFIG

    max_file_bytes: int = Field(
        100 * 1024 * 1024, ge=1, validation_alias="CONVERSATION_FILE_MAX_BYTES"
    )
    # Process-wide cache of the user's uploads, fetched from the bridge on
    # first read. Keyed by content hash, so an entry can never go stale.
    input_cache_bytes: int = Field(
        128 * 1024 * 1024, ge=0, validation_alias="CONVERSATION_INPUT_CACHE_BYTES"
    )


class RemoteSkillsSettings(BaseSettings):
    """The remote skill sources (plan 30): a daily index sync, content on Add.

    On by default — the remote sources are the whole skill catalogue now that
    the image bundles none. Setting the flag false is the kill switch: no sync
    loop starts, no outbound request is made, search returns nothing and the
    Add route refuses with 503. The *sources* are not
    configurable here on purpose — the allowlist is security policy and lives
    in code (``harness/skill_registry/remote/sources.py``), where a change goes
    through review; an env-editable list would be an SSRF lever.
    """
    model_config = _BASE_MODEL_CONFIG

    enabled: bool = Field(True, validation_alias="REMOTE_SKILLS_ENABLED")
    sync_interval_hours: int = Field(24, validation_alias="REMOTE_SKILLS_SYNC_INTERVAL_HOURS")
    # The first pass waits this long after boot so it never competes with agent
    # discovery and the checkpointer pool coming up.
    initial_delay_seconds: int = Field(120, validation_alias="REMOTE_SKILLS_SYNC_INITIAL_DELAY_SECONDS")
    # Parallel file reads per sync or Add. Measured: 8 turns a 34-file skill
    # from 10.9 s sequential into 0.7 s, with no errors from GitHub.
    fetch_concurrency: int = Field(8, validation_alias="REMOTE_SKILLS_FETCH_CONCURRENCY")
    connect_timeout_seconds: float = Field(10.0, validation_alias="REMOTE_SKILLS_CONNECT_TIMEOUT_SECONDS")
    read_timeout_seconds: float = Field(30.0, validation_alias="REMOTE_SKILLS_READ_TIMEOUT_SECONDS")
    # Wall-clock ceiling on one Add, so a stalled upstream cannot hold the
    # request (and the bridge's connection) open indefinitely.
    add_timeout_seconds: float = Field(60.0, validation_alias="REMOTE_SKILLS_ADD_TIMEOUT_SECONDS")

    @field_validator("sync_interval_hours", mode="after")
    @classmethod
    def _bound_interval(cls, v: int) -> int:
        # Under an hour would spend the anonymous GitHub budget for nothing:
        # sources change daily at most.
        if v < 1 or v > 168:
            raise ValueError("REMOTE_SKILLS_SYNC_INTERVAL_HOURS must be between 1 and 168.")
        return v

    @field_validator("fetch_concurrency", mode="after")
    @classmethod
    def _bound_concurrency(cls, v: int) -> int:
        if v < 1 or v > 16:
            raise ValueError("REMOTE_SKILLS_FETCH_CONCURRENCY must be between 1 and 16.")
        return v


class SummarizationSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    # Deep-agent context compaction: compact on its own at 95% of the window
    # (plan 34). Automatic and manual compaction cut at the same place — the
    # latest question — so the keep knobs only bound deepagents' overflow
    # clipping. The fraction knobs apply to models that expose a token-window
    # profile (e.g. openai:gpt-6-luna → 1.05M max_input_tokens → 0.95·1.05M); the
    # token/message knobs are the fallback for profile-less models, where a
    # fraction trigger is invalid. The middleware's ContextOverflowError path
    # still force-compacts if a provider rejects an over-budget request, so a
    # high trigger cannot cause a hard failure — only a (cheap) late retry.
    trigger_fraction: float = Field(0.95, validation_alias="SUMMARIZATION_TRIGGER_FRACTION")
    keep_fraction: float = Field(0.30, validation_alias="SUMMARIZATION_KEEP_FRACTION")
    trigger_tokens: int = Field(200000, validation_alias="SUMMARIZATION_TRIGGER_TOKENS")
    keep_messages: int = Field(20, validation_alias="SUMMARIZATION_KEEP_MESSAGES")
    # A MANUAL compaction (the composer's context ring, plan 34): allowed once
    # the context passes `manual_min_fraction` of the window; it summarizes
    # everything before the latest exchange and keeps that exchange whole (the
    # question, its tool calls and the answer). The UI's ring applies the same
    # 5% floor (MANUAL_COMPACTION_MIN_PERCENT).
    manual_min_fraction: float = Field(0.05, ge=0, lt=1, validation_alias="SUMMARIZATION_MANUAL_MIN_FRACTION")


class RateLimitRetrySettings(BaseSettings):
    """Waiting out a provider rate limit (HTTP 429) instead of failing the run.

    The OpenAI client already retries a 429 a couple of times with a short
    backoff. A per-minute token quota needs longer than that to clear, so
    ``RetryOnRateLimitMiddleware`` waits ``delay_seconds`` (or the provider's
    ``Retry-After`` when larger, up to ``max_delay_seconds``) and re-issues the
    call, up to ``max_attempts`` attempts in all. A 429 is refused before any
    token streams, so re-issuing never duplicates output.
    """
    model_config = _BASE_MODEL_CONFIG

    max_attempts: int = Field(4, ge=1, le=10, validation_alias="MODEL_RATE_LIMIT_RETRY_ATTEMPTS")
    delay_seconds: float = Field(15.0, ge=0, validation_alias="MODEL_RATE_LIMIT_RETRY_DELAY_SECONDS")
    max_delay_seconds: float = Field(120.0, ge=0, validation_alias="MODEL_RATE_LIMIT_RETRY_MAX_DELAY_SECONDS")


class AguiSettings(BaseSettings):
    """Bounds on what the AG-UI event stream carries.

    An image tool result is shrunk to a thumbnail before it is emitted, because
    the stream is persisted (Redis event log + the message row) and a raw image
    would put megabytes there per call. The model keeps the full image — the
    emitter only observes the run.
    """
    model_config = _BASE_MODEL_CONFIG

    image_preview_max_edge: int = Field(512, validation_alias="AGUI_IMAGE_PREVIEW_MAX_EDGE")
    # Hard ceiling on the encoded thumbnail. Over it the image is reported as
    # omitted rather than shipped, so one pathological file cannot bloat a run.
    image_preview_max_bytes: int = Field(49152, validation_alias="AGUI_IMAGE_PREVIEW_MAX_BYTES")
    # Thumbnails one tool result's event carries (an MCP tool's images, every one
    # the model saw or that was saved for it). Bounds the event: 48 KB each at most.
    image_preview_max_count: int = Field(24, ge=1, le=64, validation_alias="AGUI_IMAGE_PREVIEW_MAX_COUNT")


class BridgeSettings(BaseSettings):
    """Connection back to the dialogue_bridge for the rare agent → bridge call.

    The bridge owns chat_db (incl. the pgvector message index), so the memory
    tool reads it through the bridge's internal endpoint rather than touching
    the DB directly. mTLS + the trusted-proxy header are applied by the caller.
    """
    model_config = _BASE_MODEL_CONFIG

    base_url: str = Field("https://dialogue_bridge:8002", validation_alias="DIALOGUE_BRIDGE_URL")
    memory_search_path: str = Field("/v1/internal/memory/search", validation_alias="BRIDGE_MEMORY_SEARCH_PATH")
    # The user's uploads behind /conversation/input/ (plan 36).
    conversations_path: str = Field(
        "/v1/internal/conversations", validation_alias="BRIDGE_CONVERSATIONS_PATH"
    )
    # The owner's MCP access bundle for a background task or workflow run (plan 46).
    credentials_path: str = Field("/v1/internal/credentials", validation_alias="BRIDGE_CREDENTIALS_PATH")
    # Counting a research's start against its command's hourly limit (plan 06).
    agent_command_start_path: str = Field(
        "/v1/internal/agent-commands/start", validation_alias="BRIDGE_AGENT_COMMAND_START_PATH"
    )
    request_timeout_seconds: float = Field(20.0, validation_alias="BRIDGE_REQUEST_TIMEOUT_SECONDS")
    connect_timeout_seconds: float = Field(10.0, validation_alias="BRIDGE_CONNECT_TIMEOUT_SECONDS")

    @property
    def memory_search_url(self) -> str:
        return f"{self.base_url.rstrip('/')}{self.memory_search_path}"

    @property
    def conversations_url(self) -> str:
        return f"{self.base_url.rstrip('/')}{self.conversations_path}"

    @property
    def credentials_url(self) -> str:
        return f"{self.base_url.rstrip('/')}{self.credentials_path}"

    @property
    def agent_command_start_url(self) -> str:
        return f"{self.base_url.rstrip('/')}{self.agent_command_start_path}"


class RedisSettings(BaseSettings):
    """The Redis this service writes its background-task streams to (plan 41).

    Mirrors the bridge's ``RedisSettings``: the same ``REDIS_URL`` and the same
    file-backed ``REDIS_PASSWORD`` secret. ``rediss://`` (Dennis) verifies the
    server against the internal CA; plain ``redis://`` is local dev. The client
    is opened only when async sub-agents are on, so a deployment with the flag
    off never connects.
    """
    model_config = _BASE_MODEL_CONFIG

    url: str = Field("redis://redis:6379/0", validation_alias="REDIS_URL")
    password: SecretStr = Field(default_factory=lambda: SecretStr(""))

    @field_validator("password", mode="before")
    @classmethod
    def _load_password(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value:
            return value
        resolved = _resolve_file_backed_secret("REDIS_PASSWORD")
        return resolved if resolved else ""


def _resolve_optional_key(name: str) -> str:
    """A Langfuse key, or ``""`` (tracing off) when its file is missing or unreadable."""
    try:
        return _resolve_file_backed_secret(name) or ""
    except RuntimeError:
        return ""


class LangfuseSettings(BaseSettings):
    """Agent traces to the self-hosted Langfuse (the ../../langfuse sibling).

    An opt-in add-on like MCP and the sandbox: off unless ``LANGFUSE_BASE_URL``
    and both project keys are set, and a run never waits on it — spans leave in
    a background batch, and a Langfuse that is down only costs those traces.
    The base URL is the internal ``http://langfuse-web:3000`` on the
    ``langfuse`` network, never the public hostname. The keys are file-backed
    (``LANGFUSE_PUBLIC_KEY_FILE`` / ``LANGFUSE_SECRET_KEY_FILE``), and unlike
    every other secret here an unreadable key file does not stop the service:
    locally the files come from the Langfuse sibling, which may not be set up,
    and then tracing is simply off.
    """
    model_config = _BASE_MODEL_CONFIG

    base_url: str = Field("", validation_alias="LANGFUSE_BASE_URL")
    public_key: SecretStr = Field(default_factory=lambda: SecretStr(""))
    secret_key: SecretStr = Field(default_factory=lambda: SecretStr(""))
    # Share of runs traced (1.0 = all). Lower it if the volume ever matters.
    sample_rate: float = Field(1.0, ge=0.0, le=1.0, validation_alias="LANGFUSE_SAMPLE_RATE")
    # Per export request; the export runs in a background thread either way.
    timeout_seconds: int = Field(5, ge=1, le=30, validation_alias="LANGFUSE_TIMEOUT_SECONDS")

    @field_validator("public_key", mode="before")
    @classmethod
    def _load_public_key(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value.strip():
            return value.strip()
        return _resolve_optional_key("LANGFUSE_PUBLIC_KEY")

    @field_validator("secret_key", mode="before")
    @classmethod
    def _load_secret_key(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value.strip():
            return value.strip()
        return _resolve_optional_key("LANGFUSE_SECRET_KEY")

    @property
    def enabled(self) -> bool:
        """True when the URL and both keys are set — the one "is tracing on" check."""
        return bool(
            self.base_url.strip()
            and self.public_key.get_secret_value()
            and self.secret_key.get_secret_value()
        )


class AsyncTasksSettings(BaseSettings):
    """Async sub-agents (plan 41): every sub-agent runs as a background task.

    There is no other way to run a sub-agent (the blocking ``task`` tool was
    removed at the cut-over), so there is no switch. The caps fail closed: a
    refused start is a tool error the model reads, never a hang.
    """
    model_config = _BASE_MODEL_CONFIG

    # Concurrent unsettled tasks (pending, running, waiting on children) per user.
    max_active_per_user: int = Field(16, ge=1, le=1000, validation_alias="ASYNC_TASKS_MAX_ACTIVE_PER_USER")
    # Unsettled children one parent (the orchestrator's branch, or a task) may have.
    max_children_per_task: int = Field(8, ge=1, le=100, validation_alias="ASYNC_TASKS_MAX_CHILDREN_PER_TASK")
    # The watchdog: one run longer than this is stopped and the task errors.
    run_timeout_seconds: int = Field(1800, ge=10, le=86400, validation_alias="ASYNC_TASKS_RUN_TIMEOUT_SECONDS")
    # Runs one task may have in all (start, updates, resumes, wake-ups).
    max_runs_per_task: int = Field(50, ge=1, le=1000, validation_alias="ASYNC_TASKS_MAX_RUNS_PER_TASK")
    # Lifetime of a task-launch token. A token is minted when an agent is built
    # (per request / per task run), so it must outlive the longest run.
    launch_token_ttl_seconds: int = Field(7200, ge=60, le=86400, validation_alias="ASYNC_TASKS_LAUNCH_TOKEN_TTL_SECONDS")
    # The HMAC key of the launch token: ASYNC_TASKS_LAUNCH_SECRET_WRAPPED (KMS
    # ciphertext, plan 48) first, then ASYNC_TASKS_LAUNCH_SECRET(_FILE). Empty =
    # derived from INTERNAL_SERVICE_SECRET with a domain label (stable across
    # replicas, never the raw secret).
    launch_secret: SecretStr = Field(default_factory=lambda: SecretStr(""))
    # The Agent Protocol base URL the middleware is given. Requests never leave
    # the process (an in-process ASGI transport serves them), so this is only a
    # name; it is what makes deepagents treat the sub-agent as remote (no
    # forwarded context, no parent wake-up of its own).
    self_url: str = Field("http://agents.internal", validation_alias="ASYNC_TASKS_SELF_URL")
    # task:{id}:events — entries kept (approximate), and seconds kept after settle.
    events_maxlen: int = Field(20000, ge=100, validation_alias="ASYNC_TASKS_EVENTS_MAXLEN")
    # Bytes one task's event stream may hold; past it the oldest entries go first.
    events_max_bytes: int = Field(8 * 1024 * 1024, ge=64 * 1024, validation_alias="ASYNC_TASKS_EVENTS_MAX_BYTES")
    events_ttl_seconds: int = Field(3600, ge=60, validation_alias="ASYNC_TASKS_EVENTS_TTL_SECONDS")
    # tasks:status / tasks:outbox — entries kept (approximate).
    streams_maxlen: int = Field(10000, ge=100, validation_alias="ASYNC_TASKS_STREAMS_MAXLEN")
    # Characters of a result kept as TaskOut.result_preview (§14.1 caps it at 2000).
    result_preview_chars: int = Field(2000, ge=100, le=2000, validation_alias="ASYNC_TASKS_RESULT_PREVIEW_CHARS")

    @field_validator("launch_secret", mode="before")
    @classmethod
    def _load_launch_secret(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value:
            return value
        unwrapped = unwrap.unwrap_secret("ASYNC_TASKS_LAUNCH_SECRET", purpose="async_launch_key", encoding="hex")
        if unwrapped is not None:
            return unwrapped
        resolved = _resolve_file_backed_secret("ASYNC_TASKS_LAUNCH_SECRET")
        return resolved or ""


class SteeringSettings(BaseSettings):
    """Messages the user sends while a run works (SSE plan, phase 5 "steering").

    A message queued behind a running answer is read by that run at its next
    model call (``harness.middlewares.steering``) instead of waiting for the
    run to end. The bridge keeps the message; the agent only claims it, so with
    this off (or the bridge unreachable) the message is simply sent once the
    run ends, as before.
    """
    model_config = _BASE_MODEL_CONFIG

    enabled: bool = Field(True, validation_alias="STEERING_ENABLED")
    # The claim call sits in front of a model call, so it must give up fast: a
    # message it missed is still delivered at the next step or when the run ends.
    claim_timeout_seconds: float = Field(3.0, gt=0, le=30, validation_alias="STEERING_CLAIM_TIMEOUT_SECONDS")


class ResearchSettings(BaseSettings):
    """Platform ceilings of a Deep Research run (plan 06 §3.5).

    The run's mode, from its command (``/research`` or ``/deep-research``),
    sets its budget (``harness.tools.deep_research.presets``); both modes are
    clamped to these, so an operator can lower all of them without a code
    change. The defaults are the Deep research mode's own values, so they
    change nothing.
    """
    model_config = _BASE_MODEL_CONFIG

    max_sources: int = Field(50, ge=1, le=200, validation_alias="RESEARCH_MAX_SOURCES")
    max_tool_calls: int = Field(120, ge=1, le=500, validation_alias="RESEARCH_MAX_TOOL_CALLS")
    max_seconds: int = Field(900, ge=30, le=3600, validation_alias="RESEARCH_MAX_SECONDS")
    max_output_tokens: int = Field(120_000, ge=1_000, le=500_000, validation_alias="RESEARCH_MAX_OUTPUT_TOKENS")


# ---------------------------------------------------------------------------
# Top-level settings
# ---------------------------------------------------------------------------
class Settings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    app: AppSettings = Field(default_factory=AppSettings)
    bridge: BridgeSettings = Field(default_factory=BridgeSettings)
    mcp: McpSettings = Field(default_factory=McpSettings)
    tls: TlsSettings = Field(default_factory=TlsSettings)
    checkpointer: CheckpointerSettings = Field(default_factory=CheckpointerSettings)
    proxy: ProxySettings = Field(default_factory=ProxySettings)
    logging: LoggingSettings = Field(default_factory=LoggingSettings)
    registry: AgentRegistrySettings = Field(default_factory=AgentRegistrySettings)
    model_catalog: ModelCatalogSettings = Field(default_factory=ModelCatalogSettings)
    runtime_models: RuntimeModelsSettings = Field(default_factory=RuntimeModelsSettings)
    generation: GenerationSettings = Field(default_factory=GenerationSettings)
    deep_agents: DeepAgentsSettings = Field(default_factory=DeepAgentsSettings)
    model_profiles: ModelProfileSettings = Field(default_factory=ModelProfileSettings)
    filesystem: FilesystemSettings = Field(default_factory=FilesystemSettings)
    conversation_files: ConversationFilesSettings = Field(default_factory=ConversationFilesSettings)
    remote_skills: RemoteSkillsSettings = Field(default_factory=RemoteSkillsSettings)
    summarization: SummarizationSettings = Field(default_factory=SummarizationSettings)
    rate_limit_retry: RateLimitRetrySettings = Field(default_factory=RateLimitRetrySettings)
    agui: AguiSettings = Field(default_factory=AguiSettings)
    redis: RedisSettings = Field(default_factory=RedisSettings)
    async_tasks: AsyncTasksSettings = Field(default_factory=AsyncTasksSettings)
    steering: SteeringSettings = Field(default_factory=SteeringSettings)
    langfuse: LangfuseSettings = Field(default_factory=LangfuseSettings)
    research: ResearchSettings = Field(default_factory=ResearchSettings)

    @model_validator(mode="after")
    def _require_proxy_secret(self) -> "Settings":
        if not self.proxy.internal_service_secret.get_secret_value():
            raise ValueError(
                "INTERNAL_SERVICE_SECRET must be set. "
                "Refusing to start without an internal-caller shared secret."
            )
        return self

    @model_validator(mode="after")
    def _harden_redaction_secret(self) -> "Settings":
        # The shared default is reversible by anyone who reads the source, so it
        # must never reach a running process. When no secret is configured
        # (LOG_REDACTION_SECRET / SESSION_TOKEN_SECRET unset), fall back to a
        # random per-process key — pseudonymization stays one-way, at the cost
        # of cross-restart/replica correlation. Provision a real
        # LOG_REDACTION_SECRET in prod to keep correlation too. Not env-gated on
        # purpose: APP_ENV is unset in prod, so an env check would never fire.
        if self.logging.redaction_secret.get_secret_value() == _DEFAULT_REDACTION_SECRET:
            self.logging.redaction_secret = SecretStr(secrets.token_hex(32))
        return self


settings = Settings()
