from __future__ import annotations

import base64
import json
import os
import shutil
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
import pytest
import pytest_asyncio
from fastapi_pagination import add_pagination
from httpx import ASGITransport, AsyncClient
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from sqlalchemy import create_engine, event
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

# The conftest's own folder is on sys.path (no package here), like its other helpers.
from agents_contract import contract_violation


def _sqlite_encode(data: bytes, encoding: str) -> str:
    if encoding == "base64":
        return base64.b64encode(data).decode("ascii").replace("\n", "")
    raise ValueError(f"Unsupported encoding: {encoding}")


ROOT = Path(__file__).resolve().parents[2]
SERVICE_ROOT = ROOT / "magenticx" / "dialogue_bridge"

if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

os.environ.setdefault("APP_ENV", "test")
# Session tokens are signed by the real code path's file backend with a real RSA
# key — no fake signer — so mint + verify run exactly as they do in the bridge.
# Generated fresh per test session into the temp dir; `core.settings` reads it
# at import, so this must run before anything imports the app.
_SIGNING_KEY_PATH = Path(tempfile.mkdtemp(prefix="bridge-signing-")) / "session_signing_key.pem"
_SIGNING_KEY_PATH.write_bytes(
    rsa.generate_private_key(public_exponent=65537, key_size=2048).private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
)
os.environ.setdefault("SESSION_SIGNING_BACKEND", "file")
os.environ.setdefault("SESSION_SIGNING_PRIVATE_KEY_FILE", str(_SIGNING_KEY_PATH))
# Microsoft Entra is the only way in, and settings refuse to boot without it.
# Never contacted: the `sso_login` fixture stubs Microsoft's half of the flow.
os.environ.setdefault("ENTRA_TENANT_ID", "00000000-0000-0000-0000-00000000e0e0")
os.environ.setdefault("ENTRA_CLIENT_ID", "00000000-0000-0000-0000-00000000c1c1")
os.environ.setdefault("ENTRA_CLIENT_SECRET", "test-entra-client-secret")
# A placeholder so `core.settings` can load at import time — never connected to.
# Every test gets its own engine from the `db_engine` fixture below. Kept in the
# temp dir because sqlalchemy/aiosqlite touches the file into existence, and the
# repo root is not a scratch space (it was landing there untracked and un-ignored).
os.environ.setdefault(
    "DATABASE_URL",
    f"sqlite+aiosqlite:///{(Path(tempfile.gettempdir()) / 'pytest-bootstrap-dialogue-bridge.db').as_posix()}",
)
os.environ.setdefault("SESSION_TOKEN_SECRET", "test-session-token-secret")
# Plan 48: key operations run for real on the file backend (AES-GCM under a dev
# key, same AAD as OCI KMS) — no OCI call is ever made from the suite. Parking a
# session needs a KMS key id; the file backend accepts and ignores it.
os.environ.setdefault("KMS_BACKEND", "file")
os.environ.setdefault("KMS_DEV_KEY", base64.b64encode(os.urandom(32)).decode("ascii"))
os.environ.setdefault("PARKED_TOKEN_KMS_KEY_ID", "ocid1.key.test.parked")
# Plan 46: the per-user secrets store seals on the same file backend.
os.environ.setdefault("USER_SECRETS_KMS_KEY_ID", "ocid1.key.test.user_secrets")
os.environ.setdefault("SESSION_COOKIE_SECURE", "false")
os.environ.setdefault("TRUSTED_PROXY_SECRET", "test-trusted-proxy-secret")
os.environ.setdefault("INTERNAL_SERVICE_SECRET", "test-internal-service-secret")
os.environ.setdefault("AGENTS_SERVICE_URL", "http://agents.test")
# The upstream-retry pause (0.2 s in production) would otherwise be waited out
# by every test of an unreachable agents service; the retry itself still runs.
os.environ.setdefault("UPSTREAM_RETRY_DELAY_SECONDS", "0")
# Rate limits run FOR REAL against the fakeredis pool seeded below — every
# suite request shares one identity bucket, so the ceilings must be generous
# or a full run would trip 429s mid-suite. 429 semantics themselves are
# verified against the live stack, not here.
os.environ.setdefault("USER_RATE_LIMIT_MAX_CALLS", "1000000")
os.environ.setdefault("AUTH_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("INFERENCE_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("SPEECH_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("VOICE_SESSION_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("EXPORT_PDF_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("SHARE_CREATE_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("SKILL_UPLOAD_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("AGENT_IMPORT_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("AGENT_TRIAL_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("MESSAGE_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("SUGGESTIONS_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("USAGE_ANALYTICS_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("FILES_LIST_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("COMPACTION_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("REFRESH_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("STREAM_CONNECT_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("WORKFLOW_READ_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("WORKFLOW_MUTATE_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("WORKFLOW_BUILDER_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("WORKFLOW_RUN_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("TASK_READ_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("TASK_MUTATE_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("DOCUMENT_READ_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("DOCUMENT_COMMENT_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("DOCUMENT_EXPORT_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("OFFICE_PREVIEW_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
os.environ.setdefault("THUMBNAIL_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
for _mcp_limit in ("READ", "ADD", "UPDATE", "REMOVE", "TEST", "TEST_HOURLY", "PREVIEW", "APPLY",
                   "OAUTH_START", "OAUTH_CALLBACK", "CLIENT_METADATA"):
    os.environ.setdefault(f"MCP_{_mcp_limit}_RATE_LIMIT_MAX_ATTEMPTS", "1000000")
from main import app as bridge_app

# The fastapi-redis-sdk pool is normally created by the app lifespan, which
# these tests never run (they drive the ASGI app directly). Seed the SDK's
# pool state with an in-process fakeredis client so the global rate-limit
# middleware and per-route rate_limit dependencies execute their real code
# path — get_async_client demands both the pool and a client bound to it.
from fakeredis import aioredis as _fake_aioredis
from redis_fastapi.deps import _PoolState

_sdk_fake_redis = _fake_aioredis.FakeRedis(decode_responses=True)
_sdk_pool_state = _PoolState()
_sdk_pool_state.async_pool = _sdk_fake_redis.connection_pool
_sdk_pool_state._async_client = _sdk_fake_redis
bridge_app.state._redis = _sdk_pool_state
import core.auth.oidc as oidc_module
from core.auth.parked import parked_sessions
from core.auth.session import OIDC_BINDING_COOKIE_NAME, logout_denylist, refresh_guard, session_revocation
from engine.conversations.compaction_lock import compaction_locks
from engine.inference.event_log import event_log as run_event_log
from engine.agents.trial_drafts import trial_drafts
from engine.automation.workflow_runs.state import workflow_event_log
from engine.inference.channel import conversation_channel
from engine.inference.steering import steer_doorbell
from engine.agents.approval_modes import live_policy
from engine.inference.tasks.streams import task_streams
from engine.conversations.favicons import favicon_cache
from engine.account.step_up import step_up_store
from engine.account.user_secrets import open_limiter as secrets_open_limiter
from engine.agents.mcp_oauth import state_store as mcp_oauth_state_store
from engine.agents.command_agents import build_limiter
from engine.account.providers import daily_check as provider_daily_check
from engine.account.providers import delivery as provider_delivery
from engine.account.providers import lifecycle as provider_lifecycle
from engine.account.providers import access as provider_access
from engine.account.providers import offering as provider_offering
import engine.account.user_secrets as user_secrets_engine
import engine.agents.model_availability as model_availability_engine
from engine.automation.workflow_runs import upstream as run_upstream

# Every raw-Redis singleton the app holds. Left alone, each would dial the real
# (absent) server on first use: the logout denylist and revocation checks run
# on every authenticated request, and on Windows each refused connection takes
# ~2 s — most of the suite's wall-clock time. Tests that need a specific client
# still swap their own in (test_event_log, test_multi_account).
_REDIS_HOLDERS = (
    logout_denylist, session_revocation, refresh_guard, parked_sessions, compaction_locks, run_event_log, trial_drafts,
    workflow_event_log, conversation_channel, task_streams, favicon_cache, steer_doorbell, live_policy,
    step_up_store, secrets_open_limiter, mcp_oauth_state_store, build_limiter,
)
# Holders with a second pool for blocking stream reads.
_REDIS_READERS = (run_event_log, workflow_event_log, conversation_channel, task_streams)
import router.account.auth as auth_router_module
from core.auth.oidc import CompletedLogin, ReauthPurpose
from core.vendors.identity.base import AuthIdentity

#: The issuer every test sign-in comes from (an Entra tenant).
TEST_ISSUER = "https://login.microsoftonline.com/test-tenant/v2.0"
from core.auth.session import require_csrf_protection
from core.database import (
    AgentTable,
    Base,
    ConversationReportTable,
    ConversationTable,
    MessageTable,
    UserProviderTable,
    UserTable,
    get_db,
)
from utils.validators import validate_userId, validate_userId_even_if_pending


_app_redis = _fake_aioredis.FakeRedis(decode_responses=True)


@pytest_asyncio.fixture(autouse=True)
async def _in_process_redis():
    """Point every Redis singleton at the in-process server, emptied first.

    Emptied before each test, so a logout or revocation written by one test can
    never reject another test's session. One client for the run: fakeredis
    builds it with arguments redis-py has deprecated, one warning per instance.
    """
    await _app_redis.flushall()
    for holder in _REDIS_HOLDERS:
        holder._client = _app_redis
    # The event logs' second pools, for their blocking live-tail reads.
    for holder in _REDIS_READERS:
        holder._reader = _app_redis
    oidc_module._redis = _app_redis
    yield
    # The event log's second pool, for its blocking live-tail reads.
    run_event_log._reader = _app_redis
    for holder in _REDIS_HOLDERS:
        holder._client = None
    for holder in _REDIS_READERS:
        holder._reader = None
    oidc_module._redis = None

    run_event_log._reader = None

#: The key the open-providers stand-in hands out (``_providers_open``).
STUB_PROVIDER_KEY = "sk-test-provider-key"
#: The main model the stubbed side calls (titles, suggestions) run on.
STUB_MAIN_MODEL = "openai:gpt-test"


@pytest.fixture
def real_providers():
    """Request this fixture to run plan 47's provider checks and key delivery for real.

    Without it, ``_providers_open`` (autouse) stands in for them, so the many
    tests that start runs, generate titles or save agents keep testing what
    they test without configuring a provider first.
    """
    model_availability_engine.catalog_cache.clear()
    yield
    model_availability_engine.catalog_cache.clear()


@pytest.fixture
def providers_on(real_providers, monkeypatch, session_factory):
    """The real provider engine and plan 46's store on the test database.

    Returns ``activate(user_id, provider_id, key, models=..., **row)``: a
    provider row with its key sealed in the store — active unless the row
    fields say otherwise (``enabled=False``, ``validation="failed_auth"``…).
    """
    monkeypatch.setattr(user_secrets_engine, "SessionLocal", session_factory)
    for provider_module in (provider_delivery, provider_lifecycle, provider_daily_check):
        monkeypatch.setattr(provider_module, "SessionLocal", session_factory)

    async def activate(user_id, provider_id="openai", key="sk-test-openai-0123456789", models=None, **row):
        async with session_factory() as db:
            meta = await user_secrets_engine.put(
                db, user_id=user_id, purpose=f"llm_provider:{provider_id}:api_key", value=key
            )
            db.add(UserProviderTable(
                user_id=user_id, provider_id=provider_id, secret_id=meta.id,
                **{"enabled": True, "validation": "passed", "models": models or [], **row},
            ))
            await db.commit()

    return activate


@pytest.fixture(autouse=True)
def _providers_open(request, monkeypatch):
    """Plan 47 stand-in: every provider a call needs counts as active with a test key.

    Replaces the choke points — the run-start check, the side calls' main
    model, the save-time and workflow checks, run/side-call key delivery, the
    internal endpoint's keys and a workflow leg's headers — at the module
    objects every caller reaches them through. Tests that pin the real
    behaviour request ``real_providers`` and get none of this.
    """
    if "real_providers" in request.fixturenames:
        yield
        return

    async def resolve_run_models(db, user_id, agent, *, definition=None):
        return model_availability_engine.RunModels(providers=("openai",), effective={"main": STUB_MAIN_MODEL})

    async def main_model_spec(db, user_id, agent):
        return STUB_MAIN_MODEL

    async def side_call_model(db, user_id, agent):
        return STUB_MAIN_MODEL if agent is not None else None

    async def no_check(*_args, **_kwargs):
        return None

    async def credentials_for(user_id, provider_ids, *, run_id=None, kind="run", specs=None):
        return provider_delivery.ProviderKeys({p: STUB_PROVIDER_KEY for p in provider_ids})

    async def side_call_credentials(user_id, spec, *, kind):
        provider_id = provider_offering.provider_of_spec(spec)
        return provider_delivery.ProviderKeys({provider_id: STUB_PROVIDER_KEY}) if provider_id else None

    async def all_active_credentials(user_id, *, run_id, needed=None):
        return provider_delivery.ProviderKeys()

    async def leg_provider_headers(user_id, workflow_id, version_no, run_id, *, snapshot_id=None):
        return {}

    async def leg_inputs(user_id, workflow_id, version_no, run_id, *, snapshot_id=None):
        return run_upstream.LegInputs()

    monkeypatch.setattr(model_availability_engine, "resolve_run_models", resolve_run_models)
    monkeypatch.setattr(model_availability_engine, "main_model_spec", main_model_spec)
    monkeypatch.setattr(model_availability_engine, "side_call_model", side_call_model)
    monkeypatch.setattr(model_availability_engine, "check_specs_offered", no_check)
    monkeypatch.setattr(provider_access, "require_active", no_check)
    monkeypatch.setattr(provider_delivery, "credentials_for", credentials_for)
    monkeypatch.setattr(provider_delivery, "side_call_credentials", side_call_credentials)
    monkeypatch.setattr(provider_delivery, "all_active_credentials", all_active_credentials)
    monkeypatch.setattr(run_upstream, "leg_provider_headers", leg_provider_headers)
    monkeypatch.setattr(run_upstream, "leg_inputs", leg_inputs)
    yield


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


@pytest.fixture(scope="session")
def _schema_template(tmp_path_factory) -> Path:
    """The bridge schema, built once per run into a template SQLite file.

    ``create_all`` over every table, index and trigger was the single largest
    cost of the suite when each test ran it afresh. Each test now copies this
    file instead (see ``db_engine``), so it still starts from an empty database
    of its own — the same schema, no rows shared with any other test.
    """
    path = tmp_path_factory.mktemp("bridge-schema") / "template.db"
    engine = create_engine(f"sqlite:///{path.as_posix()}")
    try:
        Base.metadata.create_all(engine)
    finally:
        engine.dispose()
    return path


@pytest_asyncio.fixture
async def db_engine(tmp_path, _schema_template):
    """A fresh, empty bridge database per test: a copy of the schema template."""
    db_path = tmp_path / "dialogue_bridge_test.db"
    shutil.copyfile(_schema_template, db_path)
    engine = create_async_engine(f"sqlite+aiosqlite:///{db_path.as_posix()}", future=True)

    @event.listens_for(engine.sync_engine, "connect")
    def register_sqlite_functions(dbapi_connection, _connection_record):
        dbapi_connection.create_function("encode", 2, _sqlite_encode)
        # A throwaway database needs no crash durability: skip the fsync and
        # the on-disk rollback journal every commit would otherwise pay for
        # (slow on Windows). Transactions and rollbacks behave the same.
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA synchronous=OFF")
        cursor.execute("PRAGMA journal_mode=MEMORY")
        cursor.close()

    try:
        yield engine
    finally:
        await engine.dispose()


@pytest.fixture
def session_factory(db_engine):
    return async_sessionmaker(bind=db_engine, class_=AsyncSession, expire_on_commit=False)


@pytest_asyncio.fixture
async def seeded_user(session_factory):
    async with session_factory() as session:
        user = UserTable(
            username="dialogue-test-user",
            oidc_subject="oid-dialogue-test-user",
            is_active=True,
        )
        session.add(user)
        await session.commit()
        await session.refresh(user)
        return user


@pytest_asyncio.fixture
async def seeded_agent(session_factory):
    async with session_factory() as session:
        agent = AgentTable(
            slug="test-agent",
            name="Test Agent",
            description="Agent used for dialogue bridge API tests",
            icon="bot",
            is_active=True,
        )
        session.add(agent)
        await session.commit()
        await session.refresh(agent)
        return agent


@pytest.fixture
def app(session_factory, seeded_user):
    add_pagination(bridge_app)

    async def override_get_db():
        async with session_factory() as session:
            yield session

    async def override_validate_user_id(user_id: str):
        return seeded_user

    async def override_csrf_protection():
        return None

    bridge_app.dependency_overrides[get_db] = override_get_db
    bridge_app.dependency_overrides[validate_userId] = override_validate_user_id
    bridge_app.dependency_overrides[validate_userId_even_if_pending] = override_validate_user_id
    bridge_app.dependency_overrides[require_csrf_protection] = override_csrf_protection

    try:
        yield bridge_app
    finally:
        bridge_app.dependency_overrides.clear()


@pytest_asyncio.fixture
async def client(app):
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as async_client:
        yield async_client


@pytest.fixture
def bind_sign_in(client):
    """Bind a sign-in state to the test client the way ``/oidc/login`` does:
    the binding's hash stored against ``state``, the binding in the client's
    cookie. The callback then passes the login-CSRF check for real."""

    async def bind(state: str, binding: str = "b" * 43) -> str:
        await _app_redis.set(
            f"{oidc_module._BIND_KEY_PREFIX}{state}",
            oidc_module._binding_digest(binding),
            ex=oidc_module.OIDC_FLOW_TTL_SECONDS,
        )
        client.cookies.set(OIDC_BINDING_COOKIE_NAME, binding)
        return binding

    return bind


@pytest.fixture
def sso_login(client, monkeypatch, bind_sign_in):
    """Sign the test client in the only way production can: the IdP callback.

    Only the identity provider's half is stubbed — ``complete_login`` returns a fixed
    identity instead of redeeming a code — so everything the bridge owns runs for
    real: resolve-by-(issuer, subject), the active/conflict checks, ``finalize_login``, the
    session cookies, the device cookie and the refresh guard. ``park=True`` is
    "add another account", which production carries across the redirect via
    ``consume_park_intent``.

    Returns the callback response: a 302 to ``/`` on success (to
    ``/login?welcome=1`` when the sign-in created the account), or to
    ``/login?sso=<reason>`` when the sign-in is refused.
    """

    async def login(
        username: str,
        *,
        subject: str | None = None,
        email: str | None = None,
        park: bool = False,
        reauth_for: str | None = None,
        reauth_purpose: ReauthPurpose | None = None,
    ):
        identity = AuthIdentity(
            subject=subject or f"oid::{username}",
            username=username,
            provider="entra",
            issuer=TEST_ISSUER,
            email=email,
            claims={"name": username.title()},
        )

        async def complete_login(_auth_response):
            return CompletedLogin(identity=identity, provider="entra")

        async def consume_park_intent(_state):
            return park

        async def consume_reauth_intent(_state):
            # A re-authentication (plan 32) started for this user id.
            return reauth_for

        monkeypatch.setattr(auth_router_module, "complete_login", complete_login)
        monkeypatch.setattr(auth_router_module, "consume_park_intent", consume_park_intent)
        async def consume_reauth_purpose(_state):
            # What the re-authentication was for (plan 46: the secrets window).
            return reauth_purpose

        monkeypatch.setattr(auth_router_module, "consume_reauth_intent", consume_reauth_intent)
        monkeypatch.setattr(auth_router_module, "consume_reauth_purpose", consume_reauth_purpose)
        await bind_sign_in("test-state")
        return await client.get("/v1/auth/oidc/callback", params={"state": "test-state", "code": "test-code"})

    return login


@pytest.fixture
def conversation_factory(session_factory, seeded_user, seeded_agent):
    async def create_conversation(
        *,
        title: str,
        is_archived: bool = False,
        is_reported: bool = False,
        messages: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        async with session_factory() as session:
            conversation = ConversationTable(
                user_id=seeded_user.id,
                agent_id=seeded_agent.id,
                agent_name=seeded_agent.name,
                title=title,
                is_private=False,
                is_archived=is_archived,
                archived_at=utcnow() if is_archived else None,
                is_reported=is_reported,
                reported_at=utcnow() if is_reported else None,
                last_message_preview=(messages[-1]["content"] if messages else ""),
            )
            session.add(conversation)
            await session.flush()

            created_messages: list[MessageTable] = []
            for payload in messages or []:
                message = MessageTable(
                    conversation_id=conversation.id,
                    sender=payload.get("sender", "user"),
                    content=payload.get("content"),
                    parent_message_id=payload.get("parent_message_id"),
                )
                session.add(message)
                created_messages.append(message)

            await session.commit()

            return {
                "conversation_id": conversation.id,
                "message_ids": [message.id for message in created_messages],
            }

    return create_conversation


@pytest.fixture
def db_session_factory(session_factory):
    return session_factory


class FakeAgentsService:
    """The agents service as an ``httpx.MockTransport``: answers by (method, path)
    and records every call, so a test can assert what was — and was not — sent.

    ``on(method, path, reply)`` registers a ``httpx.Response`` or a callable
    taking the request. An unregistered call fails the test rather than
    returning something plausible, and so does a JSON body that breaks the
    agents service's contract (``agents_contract.py``, plan 52).
    """

    def __init__(self) -> None:
        self.routes: dict[tuple[str, str], Any] = {}
        self.calls: list[httpx.Request] = []

    def on(self, method: str, path: str, reply: Any) -> None:
        self.routes[(method.upper(), path)] = reply

    def called(self, method: str, path: str) -> list[httpx.Request]:
        return [r for r in self.calls if r.method == method.upper() and r.url.path == path]

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        if request.content and request.headers.get("content-type", "").startswith("application/json"):
            violation = contract_violation(request.method, request.url.path, json.loads(request.content))
            if violation:
                raise AssertionError(f"breaks the agents-service contract: {violation}")
        reply = self.routes.get((request.method, request.url.path))
        if reply is None:
            raise AssertionError(f"unexpected agents-service call: {request.method} {request.url.path}")
        return reply(request) if callable(reply) else reply


@pytest.fixture
def agents_service(client, monkeypatch):
    """Route every bridge → agents-service call to a :class:`FakeAgentsService`.

    Depends on ``client`` so the test client is built before ``httpx.AsyncClient``
    is swapped (the swap is module-global, as in the other upstream tests).
    """
    fake = FakeAgentsService()
    real = httpx.AsyncClient
    transport = httpx.MockTransport(fake.handle)
    monkeypatch.setattr(
        httpx, "AsyncClient", lambda *a, **k: real(transport=transport, timeout=k.get("timeout"))
    )
    return fake


__all__ = [
    "ConversationReportTable",
]
