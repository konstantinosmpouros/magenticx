"""The "Get started" checklist — ``GET``/``PATCH /v1/preferences/{user_id}/onboarding``.

Pinned:

* a user without a row reads the newcomer defaults ``{"lessons": {}, "hidden": false}``;
* a PATCH merges lessons key by key, sets ``hidden`` when sent, and round-trips;
* ``done`` is never downgraded to ``skipped``; ``skipped`` → ``done`` is allowed;
* bad input (unknown lesson or key, empty patch, non-bool hidden) is a 422;
* a stored document that is garbage reads as the defaults, bad parts dropped;
* the full-replace settings PUT never touches the checklist;
* the routes are owner-only and the PATCH needs a CSRF token;
* the data export carries the checklist in ``account/preferences.json``.
"""
from __future__ import annotations

import io
import json
import zipfile

import httpx
import pytest
from sqlalchemy import select

from engine.account.data_export import archive as export_archive
from engine.account.data_export import limits as export_limits
from engine.account.data_export import queries as export_queries
from engine.account.data_export import stream as export_stream
from engine.account.data_export import upstream as export_upstream
from core.auth.session import require_csrf_protection
from core.database import UserPreferencesTable
from core.settings import settings
from utils.validators import validate_userId


def _url(user_id: str) -> str:
    return f"/v1/preferences/{user_id}/onboarding"


async def _stored(session_factory, user_id: str):
    async with session_factory() as session:
        return (await session.execute(
            select(UserPreferencesTable.onboarding).where(UserPreferencesTable.user_id == user_id)
        )).scalar_one_or_none()


async def test_a_user_without_a_row_reads_the_newcomer_defaults(client, session_factory, seeded_user):
    response = await client.get(_url(seeded_user.id))

    assert response.status_code == 200
    assert response.json() == {"lessons": {}, "hidden": False}
    # A read writes nothing.
    assert await _stored(session_factory, seeded_user.id) is None


async def test_a_patch_merges_and_round_trips(client, session_factory, seeded_user):
    first = await client.patch(_url(seeded_user.id), json={"lessons": {"chat": "done"}})
    assert first.status_code == 200, first.text
    assert first.json() == {"lessons": {"chat": "done"}, "hidden": False}

    second = await client.patch(_url(seeded_user.id), json={"lessons": {"provider": "skipped"}, "hidden": True})
    assert second.json() == {"lessons": {"provider": "skipped", "chat": "done"}, "hidden": True}

    assert (await client.get(_url(seeded_user.id))).json() == second.json()
    assert await _stored(session_factory, seeded_user.id) == second.json()

    shown = await client.patch(_url(seeded_user.id), json={"hidden": False})
    assert shown.json() == {"lessons": {"provider": "skipped", "chat": "done"}, "hidden": False}


async def test_done_is_never_downgraded_but_skipped_can_become_done(client, seeded_user):
    await client.patch(_url(seeded_user.id), json={"lessons": {"agent": "done", "files": "skipped"}})

    response = await client.patch(_url(seeded_user.id), json={"lessons": {"agent": "skipped", "files": "done"}})

    assert response.status_code == 200
    assert response.json()["lessons"] == {"agent": "done", "files": "done"}


@pytest.mark.parametrize(
    "body",
    [
        {"lessons": {"tour": "done"}},                    # unknown lesson id
        {"lessons": {"chat": "started"}},                 # unknown state
        {"lessons": {"chat": "done"}, "intro": True},     # unknown key
        {},                                               # changes nothing
        {"lessons": {}},                                  # changes nothing
        {"lessons": None, "hidden": None},                # changes nothing
        {"hidden": "true"},                               # not a bool
        {"hidden": 1},                                    # not a bool
    ],
)
async def test_bad_patches_are_refused(client, session_factory, seeded_user, body):
    response = await client.patch(_url(seeded_user.id), json=body)

    assert response.status_code == 422
    assert await _stored(session_factory, seeded_user.id) is None


@pytest.mark.parametrize(
    "stored, expected",
    [
        ("not an object", {"lessons": {}, "hidden": False}),
        ([1, 2], {"lessons": {}, "hidden": False}),
        ({"lessons": "chat", "hidden": "yes"}, {"lessons": {}, "hidden": False}),
        (
            {"lessons": {"chat": "done", "tour": "done", "agent": "maybe"}, "hidden": True, "extra": 1},
            {"lessons": {"chat": "done"}, "hidden": True},
        ),
    ],
)
async def test_a_stored_document_is_read_leniently(client, session_factory, seeded_user, stored, expected):
    async with session_factory() as session:
        session.add(UserPreferencesTable(user_id=seeded_user.id, onboarding=stored))
        await session.commit()

    assert (await client.get(_url(seeded_user.id))).json() == expected
    # A patch over garbage starts from the cleaned-up document.
    patched = await client.patch(_url(seeded_user.id), json={"lessons": {"plugin": "skipped"}})
    assert patched.json() == {"lessons": {**expected["lessons"], "plugin": "skipped"}, "hidden": expected["hidden"]}


async def test_the_settings_put_never_clobbers_the_checklist(client, seeded_user):
    await client.patch(_url(seeded_user.id), json={"lessons": {"personalize": "done"}, "hidden": True})

    saved = (await client.get(f"/v1/preferences/{seeded_user.id}")).json()
    assert "onboarding" not in saved
    put = await client.put(f"/v1/preferences/{seeded_user.id}", json={**saved, "suggestionsEnabled": False})
    assert put.status_code == 200
    # An unknown "onboarding" key in the settings document is ignored, not stored.
    put = await client.put(f"/v1/preferences/{seeded_user.id}", json={**saved, "onboarding": {"hidden": False}})
    assert put.status_code == 200

    assert (await client.get(_url(seeded_user.id))).json() == {"lessons": {"personalize": "done"}, "hidden": True}


async def test_the_settings_routes_are_not_shadowed(client, seeded_user):
    """``/{user_id}/onboarding`` and ``/{user_id}`` answer with their own shapes."""
    onboarding = (await client.get(_url(seeded_user.id))).json()
    settings_doc = (await client.get(f"/v1/preferences/{seeded_user.id}")).json()

    assert set(onboarding) == {"lessons", "hidden"}
    assert "suggestionsEnabled" in settings_doc


# ---------------------------------------------------------------------------
# Guards: owner-only, CSRF on the write
# ---------------------------------------------------------------------------
@pytest.fixture
def real_user_binding(app):
    """The suite's app stubs the path-user check; these tests need the real one."""
    app.dependency_overrides.pop(validate_userId, None)


async def test_nobody_reads_or_changes_someone_elses_checklist(client, sso_login, real_user_binding):
    alice_login = await sso_login("alice", email="alice@example.com")
    assert alice_login.status_code == 302
    alice = (await client.get("/v1/auth/session")).json()["user_id"]
    assert (await sso_login("bob", email="bob@example.com")).status_code == 302

    assert (await client.get(_url(alice))).status_code == 403
    assert (await client.patch(_url(alice), json={"hidden": True})).status_code == 403


async def test_the_patch_requires_a_csrf_token(app, client, seeded_user):
    app.dependency_overrides.pop(require_csrf_protection, None)

    response = await client.patch(_url(seeded_user.id), json={"hidden": True})

    assert response.status_code == 403
    assert (await client.get(_url(seeded_user.id))).json() == {"lessons": {}, "hidden": False}


# ---------------------------------------------------------------------------
# Data export
# ---------------------------------------------------------------------------
async def test_the_data_export_carries_the_checklist(client, monkeypatch, session_factory, seeded_user):
    for export_module in (export_limits, export_queries, export_archive, export_stream):
        monkeypatch.setattr(export_module, "SessionLocal", session_factory)
    monkeypatch.setattr(settings.export, "enabled", True)
    export_limits.SLOTS._leases.clear()
    real_client = httpx.AsyncClient

    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/sources"):
            return httpx.Response(200, json={"sources": []})
        return httpx.Response(200, content=(json.dumps({"op": "end", "counts": {}}) + "\n").encode())

    monkeypatch.setattr(export_upstream.httpx, "AsyncClient",
                        lambda *a, **kw: real_client(transport=httpx.MockTransport(handle), timeout=kw.get("timeout")))
    await client.patch(_url(seeded_user.id), json={"lessons": {"automation": "done"}})

    claim = await export_limits.claim_export(seeded_user.id)
    assert claim is not None and export_limits.SLOTS.try_acquire(seeded_user.id)
    archive = bytearray()
    async for chunk in export_stream.stream_export(seeded_user.id, include_attachments=False, claim=claim):
        archive += chunk

    with zipfile.ZipFile(io.BytesIO(bytes(archive))) as zf:
        preferences = json.loads(zf.read("account/preferences.json"))
    assert preferences["onboarding"] == {"lessons": {"automation": "done"}, "hidden": False}
