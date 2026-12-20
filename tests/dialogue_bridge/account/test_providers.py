"""Model providers per user (plan 47 §3.2, §4, §5; §10 "Provider lifecycle").

Pinned here:

* every **state** and **transition** of the lifecycle: not_configured →
  configured (provider unreachable) / validated (test passed) → active (turned
  on) → inactive (turned off) → broken (key refused) → active again after a
  replaced key, and removal back to not_configured;
* a **rejected key stores nothing** — not on a first save, not over a key it
  was replacing;
* a key that **passes its test is turned on** at once (one step); a provider's
  own refusal (400 …) is a rejection with its words, not "unreachable";
* **turning on needs a passed test** (``409 provider_not_validated``);
  **turning off is immediate** and needs no fresh sign-in;
* a provider refusing the key **mid-run** (``401 provider_key_invalid``, or a
  run error event) sets ``broken``; so does the daily check;
* the key is **write-only**: sealed in plan 46's store, never in a response;
  the hint and dates only inside the fresh-sign-in window;
* **fresh sign-in** on key writes (save, remove), not on test and on/off;
* **rate limits** on every route, keyed on the path user, after auth;
* the **embedding model** for conversation search: chosen automatically,
  moved on removal, paused when off, and changeable by the user among the
  offered ones (a change re-queues every message; the same one is a no-op);
* the derived-state CHECK, the migrations, the export rows and the purge.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import select, text, update
from sqlalchemy.exc import IntegrityError

from engine.account.data_export import archive as export_archive
from engine.account.data_export import limits as export_limits
from engine.account.data_export import queries as export_queries
from engine.account.data_export import stream as export_stream
from engine.account.providers import access as provider_access
from engine.account.providers import daily_check as provider_daily_check
from engine.account.providers import delivery as provider_delivery
from engine.account.providers import views as provider_views
from engine.account.providers import export as provider_export
from engine.account.providers import lifecycle as provider_lifecycle
from engine.account.providers import records as provider_records
import engine.account.user_secrets as user_secrets
from core.auth.session import AuthContext, require_csrf_protection, require_session
from core.database import (
    ConversationTable,
    MessageEmbeddingTable,
    MessageTable,
    UserProviderTable,
    UserSecretTable,
)
from core.security import rate_limit
from core.settings import ProviderSettings, settings
from engine.account.step_up import grant_secrets_window

KEY = "sk-live-provider-key-0123456789"
NEW_KEY = "sk-live-provider-key-replacement-99"
VERSIONS = (
    Path(__file__).resolve().parents[3] / "magenticx" / "dialogue_bridge" / "core" / "database" / "migrations" / "versions"
)


def _url(user_id: str, *rest: str) -> str:
    return "/".join([f"/v1/providers/{user_id}", *rest])


class Session:
    """The route's session and its fresh-sign-in window."""

    def __init__(self, user_id: str) -> None:
        self.ctx = AuthContext(id="sid-providers", user_id=user_id, is_active=True,
                               expires_at=datetime.now(timezone.utc) + timedelta(hours=1))

    async def window(self) -> None:
        await grant_secrets_window(self.ctx.id)


@pytest.fixture
def session(app, seeded_user, monkeypatch, session_factory, real_providers):
    """A fixed session of the seeded user; the store and the provider engine on the test DB."""
    control = Session(seeded_user.id)

    async def session_override():
        return control.ctx

    app.dependency_overrides[require_session] = session_override
    monkeypatch.setattr(user_secrets, "SessionLocal", session_factory)
    for provider_module in (provider_delivery, provider_lifecycle, provider_daily_check):
        monkeypatch.setattr(provider_module, "SessionLocal", session_factory)
    return control


@pytest.fixture
def validate(agents_service):
    """The agents service's ``POST /providers/{id}/validate``: answers ``reason`` per key."""
    answers: dict[str, dict[str, Any]] = {}
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        provider_id = request.url.path.split("/")[2]
        key = json.loads(request.headers["x-provider-credentials"])[provider_id]
        return httpx.Response(200, json=answers.get(key, {"valid": False, "reason": "auth", "models": []}))

    for provider_id in ("openai", "anthropic", "google", "xai"):
        agents_service.on("POST", f"/providers/{provider_id}/validate", handler)
    # The provider objects count the offered chat models: every listed id is offered here.
    agents_service.on("GET", "/catalog/models", lambda _r: httpx.Response(200, json=[
        {"spec": f"{p}:{m}", "offered": True, "kind": "chat"}
        for p in ("openai", "anthropic", "google", "xai") for m in ("gpt-6", "gpt-6-mini", "gpt-7", "claude-x")
    ]))

    def answer(key: str, reason: str = "ok", models: list[str] | None = None) -> None:
        answers[key] = {"valid": reason == "ok", "reason": reason, "models": models or []}

    answer.seen = seen  # type: ignore[attr-defined]
    return answer


async def _row(session_factory, user_id: str, provider_id: str = "openai") -> UserProviderTable | None:
    async with session_factory() as db:
        return (await db.execute(select(UserProviderTable).where(
            UserProviderTable.user_id == user_id, UserProviderTable.provider_id == provider_id))).scalar_one_or_none()


async def _secrets(session_factory, user_id: str) -> list[str]:
    async with session_factory() as db:
        return list((await db.execute(select(UserSecretTable.purpose).where(
            UserSecretTable.user_id == user_id))).scalars())


def _state(listing: dict, provider_id: str) -> str:
    return next(p["state"] for p in listing["providers"] if p["id"] == provider_id)


# ---------------------------------------------------------------------------
# The list
# ---------------------------------------------------------------------------
async def test_every_offered_provider_starts_not_configured(client, session, seeded_user, monkeypatch):
    monkeypatch.setattr(settings.providers, "endpoints", [{"id": "vllm", "name": "Local vLLM", "needs_key": False}])
    response = await client.get(_url(seeded_user.id))
    assert response.status_code == 200
    listing = response.json()["providers"]
    assert [p["id"] for p in listing] == ["openai", "anthropic", "google", "xai", "endpoint:vllm"]
    assert {p["state"] for p in listing} == {"not_configured"}
    vllm = listing[-1]
    assert (vllm["kind"], vllm["needsKey"], vllm["name"]) == ("endpoint", False, "Local vLLM")
    assert set(listing[0]) == {"id", "name", "kind", "needsKey", "state", "brokenReason", "validatedAt",
                               "lastCheckedAt", "modelCount", "keyHint", "createdAt", "baseUrl", "baseUrlHost",
                               "serverModels", "workspaceId"}
    # Custom-server fields are null on a platform provider.
    assert (listing[0]["baseUrl"], listing[0]["baseUrlHost"], listing[0]["serverModels"]) == (None, None, None)


def test_llm_endpoints_keep_only_the_public_facts(monkeypatch):
    monkeypatch.setenv("LLM_ENDPOINTS", json.dumps([
        {"id": "vllm", "display_name": "Local vLLM", "base_url": "http://vllm:8000/v1", "requires_key": False,
         "models": [{"id": "qwen3"}]},
    ]))
    assert ProviderSettings().endpoints == [{"id": "vllm", "name": "Local vLLM", "needs_key": False}]


def test_a_bad_endpoint_id_is_refused(monkeypatch):
    monkeypatch.setenv("LLM_ENDPOINTS", json.dumps([{"id": "../evil"}]))
    with pytest.raises(ValueError):
        ProviderSettings()


# ---------------------------------------------------------------------------
# Save a key → validated / configured; a rejected key stores nothing
# ---------------------------------------------------------------------------
async def test_saving_a_good_key_seals_it_tests_it_and_never_echoes_it(
    client, session, seeded_user, session_factory, validate,
):
    validate(KEY, models=["gpt-6", "gpt-6-mini"])
    await session.window()
    response = await client.put(_url(seeded_user.id, "openai", "key"), json={"apiKey": KEY})
    assert response.status_code == 200
    body = response.json()
    # One step: a key that passed its test is turned on.
    assert (body["state"], body["modelCount"]) == ("active", 2)
    assert KEY not in response.text
    # Sealed in plan 46's store under the provider's purpose, never in clear.
    assert await _secrets(session_factory, seeded_user.id) == ["llm_provider:openai:api_key"]
    async with session_factory() as db:
        stored = (await db.execute(select(UserSecretTable.value_ciphertext))).scalar_one()
    assert KEY.encode() not in stored
    # The test call carried the key in the one header, for that provider only.
    [call] = validate.seen
    assert json.loads(call.headers["x-provider-credentials"]) == {"openai": KEY}
    assert KEY not in call.content.decode()
    row = await _row(session_factory, seeded_user.id)
    assert (row.validation, row.enabled, row.models) == ("passed", True, ["gpt-6", "gpt-6-mini"])


async def test_a_rejected_key_stores_nothing(client, session, seeded_user, session_factory, validate):
    validate(KEY, reason="auth")
    await session.window()
    response = await client.put(_url(seeded_user.id, "openai", "key"), json={"apiKey": KEY})
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "provider_key_rejected"
    assert await _secrets(session_factory, seeded_user.id) == []
    assert await _row(session_factory, seeded_user.id) is None


async def test_a_rejected_replacement_keeps_the_old_key_and_state(
    client, session, seeded_user, session_factory, validate,
):
    validate(KEY, models=["gpt-6"])
    validate(NEW_KEY, reason="auth")
    await session.window()
    await client.put(_url(seeded_user.id, "openai", "key"), json={"apiKey": KEY})
    await client.patch(_url(seeded_user.id, "openai"), json={"enabled": True})
    refused = await client.put(_url(seeded_user.id, "openai", "key"), json={"apiKey": NEW_KEY})
    assert refused.status_code == 422
    async with session_factory() as db:
        value = await user_secrets.read_for_call(db, user_id=seeded_user.id, purpose="llm_provider:openai:api_key",
                                                 reason="test")
    assert value == KEY
    assert provider_records.provider_state(await _row(session_factory, seeded_user.id)) == "active"


async def test_an_unreachable_provider_leaves_the_key_configured(
    client, session, seeded_user, session_factory, validate,
):
    validate(KEY, reason="unreachable")
    await session.window()
    response = await client.put(_url(seeded_user.id, "anthropic", "key"), json={"apiKey": KEY})
    assert response.status_code == 200 and response.json()["state"] == "configured"
    assert await _secrets(session_factory, seeded_user.id) == ["llm_provider:anthropic:api_key"]
    # Not tested → cannot be turned on.
    refused = await client.patch(_url(seeded_user.id, "anthropic"), json={"enabled": True})
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "provider_not_validated"


async def test_an_agents_service_that_is_down_counts_as_unreachable(
    client, session, seeded_user, agents_service,
):
    agents_service.on("POST", "/providers/openai/validate", httpx.Response(503, json={"detail": "down"}))
    await session.window()
    response = await client.put(_url(seeded_user.id, "openai", "key"), json={"apiKey": KEY})
    assert response.json()["state"] == "configured"


async def test_saving_a_key_needs_the_fresh_sign_in(client, session, seeded_user, session_factory, validate):
    validate(KEY)
    response = await client.put(_url(seeded_user.id, "openai", "key"), json={"apiKey": KEY})
    assert response.status_code == 403 and response.json()["detail"]["code"] == "step_up_required"
    assert await _secrets(session_factory, seeded_user.id) == []
    assert validate.seen == []


async def test_an_unknown_provider_is_refused(client, session, seeded_user):
    await session.window()
    assert (await client.put(_url(seeded_user.id, "evilcorp", "key"), json={"apiKey": KEY})).status_code == 422
    assert (await client.put(_url(seeded_user.id, "endpoint:nope", "key"), json={"apiKey": KEY})).status_code == 404


# ---------------------------------------------------------------------------
# On / off, test, broken, replace, remove
# ---------------------------------------------------------------------------
async def test_the_whole_lifecycle(client, session, seeded_user, session_factory, validate):
    uid = seeded_user.id
    validate(KEY, models=["gpt-6"])
    validate(NEW_KEY, models=["gpt-6", "gpt-7"])
    await session.window()
    states = []

    async def state() -> str:
        states.append(_state((await client.get(_url(uid))).json(), "openai"))
        return states[-1]

    assert await state() == "not_configured"
    await client.put(_url(uid, "openai", "key"), json={"apiKey": KEY})
    assert await state() == "active"  # tested and turned on in one step
    assert (await client.patch(_url(uid, "openai"), json={"enabled": True})).json()["state"] == "active"
    assert (await client.patch(_url(uid, "openai"), json={"enabled": False})).json()["state"] == "inactive"
    assert (await client.patch(_url(uid, "openai"), json={"enabled": True})).json()["state"] == "active"
    # The key is revoked at the provider: the next test says so.
    validate(KEY, reason="auth")
    tested = await client.post(_url(uid, "openai", "test"))
    assert (tested.json()["state"], tested.json()["brokenReason"]) == ("broken", "provider_401")
    # Turning a broken provider on is refused; off still works.
    assert (await client.patch(_url(uid, "openai"), json={"enabled": True})).status_code == 409
    # Replace → tested → back to active (it was on before it broke).
    replaced = await client.put(_url(uid, "openai", "key"), json={"apiKey": NEW_KEY})
    assert (replaced.json()["state"], replaced.json()["modelCount"]) == ("active", 2)
    assert (await client.delete(_url(uid, "openai"))).status_code == 204
    assert await state() == "not_configured"
    assert await _secrets(session_factory, uid) == []


async def test_turning_off_needs_no_fresh_sign_in_and_is_immediate(
    client, session, seeded_user, session_factory, validate, monkeypatch,
):
    validate(KEY, models=["gpt-6"])
    await session.window()
    await client.put(_url(seeded_user.id, "openai", "key"), json={"apiKey": KEY})
    await client.patch(_url(seeded_user.id, "openai"), json={"enabled": True})

    async def closed(_sid):
        return False

    monkeypatch.setattr("engine.account.step_up.has_secrets_window", closed)
    monkeypatch.setattr(provider_views, "has_secrets_window", closed)
    off = await client.patch(_url(seeded_user.id, "openai"), json={"enabled": False})
    assert off.status_code == 200 and off.json()["state"] == "inactive"
    # The next call is refused at once.
    with pytest.raises(provider_access.ProviderAccessError) as blocked:
        await provider_delivery.credentials_for(seeded_user.id, ["openai"])
    assert (blocked.value.code, blocked.value.providers) == ("provider_inactive", ["openai"])


async def test_test_and_toggle_need_no_window_but_remove_does(
    client, session, seeded_user, validate, monkeypatch,
):
    validate(KEY, models=["gpt-6"])
    await session.window()
    await client.put(_url(seeded_user.id, "openai", "key"), json={"apiKey": KEY})

    async def closed(_sid):
        return False

    monkeypatch.setattr("engine.account.step_up.has_secrets_window", closed)
    monkeypatch.setattr(provider_views, "has_secrets_window", closed)
    assert (await client.post(_url(seeded_user.id, "openai", "test"))).status_code == 200
    assert (await client.patch(_url(seeded_user.id, "openai"), json={"enabled": True})).status_code == 200
    removed = await client.delete(_url(seeded_user.id, "openai"))
    assert removed.status_code == 403 and removed.json()["detail"]["code"] == "step_up_required"


async def test_testing_an_unconfigured_provider_is_404(client, session, seeded_user):
    assert (await client.post(_url(seeded_user.id, "google", "test"))).status_code == 404


async def test_hint_and_created_at_only_inside_the_window(client, session, seeded_user, validate, monkeypatch):
    validate(KEY, models=["gpt-6"])
    await session.window()
    await client.put(_url(seeded_user.id, "openai", "key"), json={"apiKey": KEY})
    inside = next(p for p in (await client.get(_url(seeded_user.id))).json()["providers"] if p["id"] == "openai")
    assert inside["keyHint"] == KEY[-4:] and inside["createdAt"]

    async def closed(_sid):
        return False

    monkeypatch.setattr(provider_views, "has_secrets_window", closed)
    outside = next(p for p in (await client.get(_url(seeded_user.id))).json()["providers"] if p["id"] == "openai")
    assert (outside["keyHint"], outside["createdAt"]) == (None, None)
    assert outside["state"] == "active"


async def test_the_check_constraint_refuses_an_untested_provider_turned_on(session_factory, seeded_user):
    async with session_factory() as db:
        db.add(UserProviderTable(user_id=seeded_user.id, provider_id="openai", enabled=True, validation="unchecked"))
        with pytest.raises(IntegrityError):
            await db.commit()


def test_the_state_is_derived():
    def row(**kw):
        return UserProviderTable(**{"enabled": False, "validation": "unchecked", "disabled_at": None, **kw})

    now = datetime(2026, 12, 5)
    assert provider_records.provider_state(None) == "not_configured"
    assert provider_records.provider_state(row()) == "configured"
    assert provider_records.provider_state(row(validation="passed")) == "validated"
    assert provider_records.provider_state(row(validation="passed", enabled=True)) == "active"
    assert provider_records.provider_state(row(validation="passed", disabled_at=now)) == "inactive"
    assert provider_records.provider_state(row(validation="failed_auth", enabled=True)) == "broken"


# ---------------------------------------------------------------------------
# Broken from a call, and the daily check
# ---------------------------------------------------------------------------
async def _active(session_factory, user_id: str, provider_id: str = "openai", key: str = KEY,
                  models: list[str] | None = None, **row: Any) -> None:
    async with session_factory() as db:
        meta = await user_secrets.put(db, user_id=user_id, purpose=f"llm_provider:{provider_id}:api_key", value=key)
        db.add(UserProviderTable(user_id=user_id, provider_id=provider_id, secret_id=meta.id,
                                 **{"enabled": True, "validation": "passed", "models": models or ["gpt-6"], **row}))
        await db.commit()


async def test_a_401_mid_run_marks_the_provider_broken(session, seeded_user, session_factory):
    await _active(session_factory, seeded_user.id)
    response = httpx.Response(401, json={"detail": {"code": "provider_key_invalid", "provider": "openai"}})
    assert await provider_lifecycle.broken_from_response(seeded_user.id, response, source="run") == "openai"
    row = await _row(session_factory, seeded_user.id)
    assert (provider_records.provider_state(row), row.broken_reason, row.enabled) == ("broken", "provider_401", True)
    # Any other 401 is not a provider's verdict.
    other = httpx.Response(401, json={"detail": "nope"})
    assert await provider_lifecycle.broken_from_response(seeded_user.id, other, source="run") is None


async def test_the_daily_check_refreshes_models_and_catches_revoked_keys(
    session, seeded_user, session_factory, validate,
):
    await _active(session_factory, seeded_user.id, "openai", KEY)
    await _active(session_factory, seeded_user.id, "anthropic", NEW_KEY, models=["claude-old"])
    validate(KEY, reason="auth")
    validate(NEW_KEY, models=["claude-new"])
    assert await provider_daily_check.check_due_providers_once() == 2
    assert provider_records.provider_state(await _row(session_factory, seeded_user.id, "openai")) == "broken"
    anthropic = await _row(session_factory, seeded_user.id, "anthropic")
    assert (provider_records.provider_state(anthropic), anthropic.models) == ("active", ["claude-new"])
    # Checked within the interval: not again.
    assert await provider_daily_check.check_due_providers_once() == 0


async def test_an_inactive_provider_is_not_checked(session, seeded_user, session_factory, validate):
    await _active(session_factory, seeded_user.id, enabled=False, disabled_at=datetime(2026, 12, 1))
    assert await provider_daily_check.check_due_providers_once() == 0
    assert validate.seen == []


# ---------------------------------------------------------------------------
# Delivery: only active providers' keys are ever opened
# ---------------------------------------------------------------------------
async def test_credentials_open_only_active_providers(session, seeded_user, session_factory):
    uid = seeded_user.id
    await _active(session_factory, uid, "openai", KEY)
    await _active(session_factory, uid, "anthropic", NEW_KEY, enabled=False, disabled_at=datetime(2026, 12, 1))
    assert await provider_delivery.credentials_for(uid, ["openai"]) == {"openai": KEY}
    with pytest.raises(provider_access.ProviderAccessError) as off:
        await provider_delivery.credentials_for(uid, ["openai", "anthropic"])
    assert (off.value.code, off.value.providers, off.value.status_code) == ("provider_inactive", ["anthropic"], 409)
    assert off.value.message == "Anthropic is off. Turn it on or pick another model."
    # A side call gets its main model's provider alone, and nothing when that one is off.
    assert await provider_delivery.side_call_credentials(uid, "openai:gpt-6", kind="title") == {"openai": KEY}
    assert await provider_delivery.side_call_credentials(uid, "anthropic:claude-opus-5", kind="title") is None
    assert await provider_delivery.side_call_credentials(uid, None, kind="title") is None


# ---------------------------------------------------------------------------
# Rate limits, routes, migrations, export, purge
# ---------------------------------------------------------------------------
def test_every_provider_route_is_rate_limited_per_plan(app):
    expected = {
        ("GET", "/v1/providers/{user_id}"): rate_limit.provider_read_rate_limit,
        ("GET", "/v1/providers/{user_id}/models"): rate_limit.provider_read_rate_limit,
        ("GET", "/v1/providers/{user_id}/embedding-model"): rate_limit.provider_read_rate_limit,
        ("PUT", "/v1/providers/{user_id}/embedding-model"): rate_limit.provider_toggle_rate_limit,
        ("PUT", "/v1/providers/{user_id}/{provider_id}/key"): rate_limit.provider_key_rate_limit,
        ("POST", "/v1/providers/{user_id}/{provider_id}/test"): rate_limit.provider_test_rate_limit,
        ("PATCH", "/v1/providers/{user_id}/{provider_id}"): rate_limit.provider_toggle_rate_limit,
        ("DELETE", "/v1/providers/{user_id}/{provider_id}"): rate_limit.provider_remove_rate_limit,
        ("GET", "/v1/agents/{user_id}/{agent_id}/model"): rate_limit.model_slots_read_rate_limit,
        ("PUT", "/v1/agents/{user_id}/{agent_id}/model"): rate_limit.model_slots_write_rate_limit,
    }
    found = {}
    for route in app.routes:
        for method in getattr(route, "methods", ()) or ():
            if (method, route.path) in expected:
                found[(method, route.path)] = [d.call for d in route.dependant.dependencies]
    assert set(found) == set(expected)
    for key, limiter in expected.items():
        assert limiter in found[key], key
    limits = settings.rate_limit
    assert (limits.provider_read_max_attempts, limits.provider_read_window_seconds) == (60, 60)
    assert (limits.provider_key_max_attempts, limits.provider_key_window_seconds) == (10, 3600)
    assert (limits.provider_test_max_attempts, limits.provider_test_window_seconds) == (20, 3600)
    assert (limits.provider_toggle_max_attempts, limits.provider_toggle_window_seconds) == (60, 3600)
    assert (limits.provider_remove_max_attempts, limits.provider_remove_window_seconds) == (10, 3600)
    assert (limits.model_slots_read_max_attempts, limits.model_slots_read_window_seconds) == (60, 60)
    assert (limits.model_slots_write_max_attempts, limits.model_slots_write_window_seconds) == (20, 60)


def test_the_migrations_chain_after_0064():
    providers_rev = (VERSIONS / "0065_user_providers.py").read_text(encoding="utf-8")
    overrides_rev = (VERSIONS / "0066_user_agent_model_overrides.py").read_text(encoding="utf-8")
    assert 'down_revision: str | None = "0064_user_interests"' in providers_rev
    assert "NOT (enabled AND validation = 'unchecked')" in providers_rev
    assert 'down_revision: str | None = "0065_user_providers"' in overrides_rev
    assert '"user_id", "agent_slug", "slot"' in overrides_rev


async def test_the_export_lists_providers_without_any_key(session, seeded_user, session_factory, monkeypatch):
    await _active(session_factory, seeded_user.id, models=["gpt-6", "gpt-6-mini"])
    for export_module in (export_limits, export_queries, export_archive, export_stream):
        monkeypatch.setattr(export_module, "SessionLocal", session_factory)
    rows = [row async for row in export_queries._provider_rows(seeded_user.id)]
    assert len(rows) == 1
    row = rows[0]
    assert (row["provider_id"], row["state"], row["model_count"]) == ("openai", "active", 2)
    assert "secret_id" not in row and "models" not in row
    assert KEY not in json.dumps(row, default=str)


async def test_the_purge_removes_every_provider_row(session, seeded_user, session_factory):
    await _active(session_factory, seeded_user.id)
    async with session_factory() as db:
        assert await provider_export.purge_user(db, seeded_user.id) == 1
        await db.commit()
    assert await _row(session_factory, seeded_user.id) is None


# ---------------------------------------------------------------------------
# Refusals in the provider's words, Anthropic's workspace id, the offered count,
# the automatic embedding model
# ---------------------------------------------------------------------------
WORKSPACE_ERROR = ("This API key is not scoped to a workspace, so this request must include the "
                   "anthropic-workspace-id header with the ID of the workspace to use.")


async def test_a_provider_refusal_is_a_rejection_in_its_own_words_and_stores_nothing(
    client, session, seeded_user, session_factory, agents_service,
):
    agents_service.on("POST", "/providers/anthropic/validate", httpx.Response(200, json={
        "valid": False, "reason": "refused", "models": [], "facts": {}, "message": WORKSPACE_ERROR}))
    await session.window()
    response = await client.put(_url(seeded_user.id, "anthropic", "key"), json={"apiKey": KEY})
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert (detail["code"], detail["providerMessage"]) == ("provider_key_rejected", WORKSPACE_ERROR)
    assert await _secrets(session_factory, seeded_user.id) == []
    assert await _row(session_factory, seeded_user.id, "anthropic") is None


async def test_the_workspace_id_is_stored_sent_with_the_test_and_with_every_call(
    client, session, seeded_user, session_factory, agents_service,
):
    seen: list[httpx.Request] = []

    def ok(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"valid": True, "reason": "ok", "models": ["claude-x"], "facts": {}})

    agents_service.on("POST", "/providers/anthropic/validate", ok)
    agents_service.on("GET", "/catalog/models", httpx.Response(200, json=[
        {"spec": "anthropic:claude-x", "offered": True, "kind": "chat"}]))
    await session.window()
    saved = await client.put(_url(seeded_user.id, "anthropic", "key"),
                             json={"apiKey": KEY, "workspaceId": "wrkspc_01AbC"})
    assert saved.status_code == 200
    assert (saved.json()["state"], saved.json()["workspaceId"]) == ("active", "wrkspc_01AbC")
    assert json.loads(seen[0].headers["x-provider-options"]) == {"anthropic": {"workspace_id": "wrkspc_01AbC"}}
    keys = await provider_delivery.credentials_for(seeded_user.id, ["anthropic"])
    assert json.loads(provider_delivery.credentials_header(keys)["X-Provider-Options"]) == {
        "anthropic": {"workspace_id": "wrkspc_01AbC"}}
    # Only Anthropic takes one; a malformed one never reaches the store.
    bad = await client.put(_url(seeded_user.id, "openai", "key"), json={"apiKey": KEY, "workspaceId": "wrkspc_1"})
    assert bad.status_code == 422 and bad.json()["detail"]["code"] == "provider_option_unsupported"
    assert (await client.put(_url(seeded_user.id, "anthropic", "key"),
                             json={"apiKey": KEY, "workspaceId": "bad id;"})).status_code == 422


async def test_the_model_count_is_the_offered_chat_models(client, session, seeded_user, agents_service):
    agents_service.on("POST", "/providers/openai/validate", httpx.Response(200, json={
        "valid": True, "reason": "ok", "models": ["gpt-6", "dall-e-9", "text-embedding-3-small"], "facts": {}}))
    agents_service.on("GET", "/catalog/models", httpx.Response(200, json=[
        {"spec": "openai:gpt-6", "offered": True, "kind": "chat"},
        {"spec": "openai:dall-e-9", "offered": False, "kind": "other"},
        {"spec": "openai:text-embedding-3-small", "offered": True, "kind": "embedding"},
    ]))
    await session.window()
    saved = await client.put(_url(seeded_user.id, "openai", "key"), json={"apiKey": KEY})
    assert saved.json()["modelCount"] == 1


async def test_an_embedding_model_is_chosen_when_a_provider_turns_on_and_none_is_set(
    client, session, seeded_user, session_factory, agents_service,
):
    agents_service.on("POST", "/providers/openai/validate", httpx.Response(200, json={
        "valid": True, "reason": "ok", "models": ["gpt-6", "text-embedding-3-small", "text-embedding-3-large"],
        "facts": {}}))
    agents_service.on("GET", "/catalog/models", httpx.Response(200, json=[
        {"spec": "openai:gpt-6", "offered": True, "kind": "chat"},
        {"spec": "openai:text-embedding-3-small", "offered": True, "kind": "embedding", "release_date": "2024-01-25"},
        {"spec": "openai:text-embedding-3-large", "offered": True, "kind": "embedding", "release_date": "2024-01-26"},
    ]))
    await session.window()
    await client.put(_url(seeded_user.id, "openai", "key"), json={"apiKey": KEY})
    row = await _row(session_factory, seeded_user.id)
    assert row.embedding_model == "openai:text-embedding-3-small"
    # A model the user already has is never replaced by turning a provider on again.
    async with session_factory() as db:
        await db.execute(update(UserProviderTable).where(UserProviderTable.user_id == seeded_user.id)
                         .values(embedding_model="openai:text-embedding-3-large"))
        await db.commit()
    await client.patch(_url(seeded_user.id, "openai"), json={"enabled": False})
    await client.patch(_url(seeded_user.id, "openai"), json={"enabled": True})
    assert (await _row(session_factory, seeded_user.id)).embedding_model == "openai:text-embedding-3-large"


GEMINI = "google:gemini-embedding-001"
SMALL = "openai:text-embedding-3-small"


async def _embedding_providers(client, session, agents_service, *provider_ids: str) -> None:
    """Save keys for OpenAI and/or Google, each listing one embedding model the catalogue offers."""
    listed = {"openai": ["gpt-6", "text-embedding-3-small"], "google": ["gemini-embedding-001"]}
    for provider_id in provider_ids:
        agents_service.on("POST", f"/providers/{provider_id}/validate", httpx.Response(200, json={
            "valid": True, "reason": "ok", "models": listed[provider_id], "facts": {}}))
    agents_service.on("GET", "/catalog/models", httpx.Response(200, json=[
        {"spec": "openai:gpt-6", "offered": True, "kind": "chat"},
        {"spec": SMALL, "offered": True, "kind": "embedding", "release_date": "2024-01-25"},
        {"spec": GEMINI, "offered": True, "kind": "embedding", "release_date": "2025-07-14"},
    ]))
    await session.window()
    for provider_id in provider_ids:
        assert (await client.put(_url(session.ctx.user_id, provider_id, "key"), json={"apiKey": KEY})).status_code == 200


async def _embedded_message(session_factory, user_id: str, agent_id: str, model: str) -> str:
    """One message already embedded (checked, with a vector of ``model``); its id."""
    async with session_factory() as db:
        conversation = ConversationTable(user_id=user_id, agent_id=agent_id, title="t", is_private=False)
        db.add(conversation)
        await db.flush()
        message = MessageTable(conversation_id=conversation.id, sender="user", content="embed me",
                               is_error=False, embedding_checked_at=datetime.now(timezone.utc).replace(tzinfo=None))
        db.add(message)
        await db.flush()
        await db.execute(text(
            "INSERT INTO message_embeddings (message_id, embedding, dimensions, model, created_at) "
            "VALUES (:id, '[0,0]', 2, :model, CURRENT_TIMESTAMP)"), {"id": message.id, "model": model})
        await db.commit()
        return message.id


async def test_removing_the_embedding_provider_moves_search_to_the_next_one_and_reindexes(
    client, session, seeded_user, seeded_agent, session_factory, agents_service,
):
    await _embedding_providers(client, session, agents_service, "openai", "google")
    assert (await _row(session_factory, seeded_user.id)).embedding_model == SMALL
    message_id = await _embedded_message(session_factory, seeded_user.id, seeded_agent.id, SMALL)

    assert (await client.delete(_url(seeded_user.id, "openai"))).status_code == 204
    assert (await _row(session_factory, seeded_user.id, "google")).embedding_model == GEMINI
    async with session_factory() as db:
        message = await db.get(MessageTable, message_id)
        assert message.embedding_checked_at is None          # queued again for Google's model
    choice = (await client.get(_url(seeded_user.id, "embedding-model"))).json()
    assert (choice["spec"], choice["state"]) == (GEMINI, "ready")


async def test_turning_the_embedding_provider_off_pauses_search_without_switching(
    client, session, seeded_user, seeded_agent, session_factory, agents_service,
):
    await _embedding_providers(client, session, agents_service, "openai", "google")
    message_id = await _embedded_message(session_factory, seeded_user.id, seeded_agent.id, SMALL)

    await client.patch(_url(seeded_user.id, "openai"), json={"enabled": False})
    assert (await _row(session_factory, seeded_user.id)).embedding_model == SMALL
    assert (await _row(session_factory, seeded_user.id, "google")).embedding_model is None
    async with session_factory() as db:
        assert (await db.get(MessageTable, message_id)).embedding_checked_at is not None  # nothing re-indexed
    choice = (await client.get(_url(seeded_user.id, "embedding-model"))).json()
    assert (choice["spec"], choice["state"]) == (SMALL, "provider_inactive")


async def test_removing_the_only_embedding_provider_turns_search_off(
    client, session, seeded_user, seeded_agent, session_factory, agents_service,
):
    await _embedding_providers(client, session, agents_service, "openai")
    message_id = await _embedded_message(session_factory, seeded_user.id, seeded_agent.id, SMALL)

    assert (await client.delete(_url(seeded_user.id, "openai"))).status_code == 204
    choice = (await client.get(_url(seeded_user.id, "embedding-model"))).json()
    assert (choice["spec"], choice["state"]) == (None, "unset")
    async with session_factory() as db:
        assert (await db.get(MessageTable, message_id)).embedding_checked_at is not None
        assert (await db.execute(select(MessageEmbeddingTable.model))).scalars().all() == [SMALL]  # kept


LARGE = "openai:text-embedding-3-large"


async def _two_openai_embedding_models(client, session, agents_service) -> None:
    """OpenAI on, its key listing two offered embedding models (small chosen automatically)."""
    agents_service.on("POST", "/providers/openai/validate", httpx.Response(200, json={
        "valid": True, "reason": "ok", "models": ["gpt-6", "text-embedding-3-small", "text-embedding-3-large"],
        "facts": {}}))
    agents_service.on("GET", "/catalog/models", httpx.Response(200, json=[
        {"spec": "openai:gpt-6", "offered": True, "kind": "chat"},
        {"spec": SMALL, "offered": True, "kind": "embedding", "release_date": "2024-01-25", "dimensions": 1536},
        {"spec": LARGE, "offered": True, "kind": "embedding", "release_date": "2024-01-26", "dimensions": 3072},
    ]))
    await session.window()
    assert (await client.put(_url(session.ctx.user_id, "openai", "key"), json={"apiKey": KEY})).status_code == 200


async def test_the_user_can_pick_another_offered_embedding_model_and_everything_is_reindexed(
    client, session, seeded_user, seeded_agent, session_factory, agents_service,
):
    await _two_openai_embedding_models(client, session, agents_service)
    message_id = await _embedded_message(session_factory, seeded_user.id, seeded_agent.id, SMALL)
    listed = (await client.get(_url(seeded_user.id, "embedding-model"))).json()
    assert [m["spec"] for m in listed["providers"][0]["models"]] == [LARGE, SMALL]

    picked = await client.put(_url(seeded_user.id, "embedding-model"), json={"spec": LARGE})
    assert picked.status_code == 200
    body = picked.json()
    assert (body["spec"], body["provider"], body["state"]) == (LARGE, "openai", "ready")
    assert body["pendingMessages"] == 1 and body["providers"] == listed["providers"]
    assert (await _row(session_factory, seeded_user.id)).embedding_model == LARGE
    async with session_factory() as db:
        assert (await db.get(MessageTable, message_id)).embedding_checked_at is None   # queued for LARGE


async def test_picking_the_current_embedding_model_again_is_a_no_op(
    client, session, seeded_user, seeded_agent, session_factory, agents_service,
):
    await _two_openai_embedding_models(client, session, agents_service)
    message_id = await _embedded_message(session_factory, seeded_user.id, seeded_agent.id, SMALL)
    same = await client.put(_url(seeded_user.id, "embedding-model"), json={"spec": SMALL})
    assert (same.status_code, same.json()["spec"], same.json()["pendingMessages"]) == (200, SMALL, 0)
    async with session_factory() as db:
        assert (await db.get(MessageTable, message_id)).embedding_checked_at is not None  # nothing re-queued


async def test_only_an_offered_embedding_model_of_an_active_provider_can_be_picked(
    client, session, seeded_user, session_factory, agents_service,
):
    await _two_openai_embedding_models(client, session, agents_service)
    uid = seeded_user.id
    for spec in ("openai:gpt-6", "openai:text-embedding-9", GEMINI):    # a chat model, unlisted, Google not set up
        refused = await client.put(_url(uid, "embedding-model"), json={"spec": spec})
        assert refused.status_code == 422 and refused.json()["detail"]["code"] == "embedding_model_unavailable", spec
    # A provider that is off offers nothing to pick.
    await client.patch(_url(uid, "openai"), json={"enabled": False})
    refused = await client.put(_url(uid, "embedding-model"), json={"spec": LARGE})
    assert refused.json()["detail"]["code"] == "embedding_model_unavailable"
    # Not a spec at all, or a provider nobody offers.
    assert (await client.put(_url(uid, "embedding-model"), json={"spec": "x"})).status_code == 422
    assert (await client.put(_url(uid, "embedding-model"), json={"spec": SMALL, "x": 1})).status_code == 422
    unknown = await client.put(_url(uid, "embedding-model"), json={"spec": "endpoint:nobody:embed-1"})
    assert unknown.status_code == 404
    assert (await _row(session_factory, uid)).embedding_model == SMALL


async def test_picking_an_embedding_model_needs_the_csrf_token(
    app, client, session, seeded_user, session_factory, agents_service,
):
    await _two_openai_embedding_models(client, session, agents_service)
    app.dependency_overrides.pop(require_csrf_protection, None)
    refused = await client.put(_url(seeded_user.id, "embedding-model"), json={"spec": LARGE})
    assert refused.status_code == 403
    assert (await _row(session_factory, seeded_user.id)).embedding_model == SMALL
