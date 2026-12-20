"""The interface language — ``PUT /v1/preferences/{user_id}/ui-language`` (plan 54).

Pinned:

* a user without a row reads ``uiLanguage: null`` (follow the browser), on both GETs;
* the PUT stores a supported code, round-trips through ``GET``, and null clears it;
* an unknown code, a missing key or an extra key is a 422 and stores nothing;
* a stored unknown value reads as null (fail-closed);
* the full-replace settings PUT never touches it, and echoes the stored value;
* the route is owner-only and needs a CSRF token;
* the data export carries it in ``account/preferences.json``.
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
from schema import UI_LANGUAGES
from utils.validators import validate_userId


def _url(user_id: str) -> str:
    return f"/v1/preferences/{user_id}/ui-language"


async def _stored(session_factory, user_id: str):
    async with session_factory() as session:
        return (await session.execute(
            select(UserPreferencesTable.ui_language).where(UserPreferencesTable.user_id == user_id)
        )).scalar_one_or_none()


def test_the_supported_languages_are_the_shipped_seven():
    """The UI's registry mirrors this tuple (tests/agentic_ui/i18n-registry.test.ts)."""
    assert UI_LANGUAGES == ("en", "el", "de", "es", "fr", "it", "pt")


async def test_a_user_without_a_row_follows_the_browser(client, session_factory, seeded_user):
    response = await client.get(f"/v1/preferences/{seeded_user.id}")

    assert response.status_code == 200
    assert response.json()["uiLanguage"] is None
    assert (await client.get(_url(seeded_user.id))).json() == {"uiLanguage": None}
    assert await _stored(session_factory, seeded_user.id) is None


async def test_the_put_stores_round_trips_and_clears(client, session_factory, seeded_user):
    response = await client.put(_url(seeded_user.id), json={"uiLanguage": "el"})

    assert response.status_code == 200, response.text
    assert response.json() == {"uiLanguage": "el"}
    assert await _stored(session_factory, seeded_user.id) == "el"
    assert (await client.get(f"/v1/preferences/{seeded_user.id}")).json()["uiLanguage"] == "el"
    assert (await client.get(_url(seeded_user.id))).json() == {"uiLanguage": "el"}

    cleared = await client.put(_url(seeded_user.id), json={"uiLanguage": None})
    assert cleared.json() == {"uiLanguage": None}
    assert await _stored(session_factory, seeded_user.id) is None


@pytest.mark.parametrize(
    "body",
    [
        {"uiLanguage": "ja"},              # not shipped
        {"uiLanguage": "EL"},              # codes are exact
        {"uiLanguage": 1},                 # not a string
        {},                                # the key is required (null is a choice)
        {"uiLanguage": "el", "x": 1},      # unknown key
    ],
)
async def test_bad_bodies_are_refused(client, session_factory, seeded_user, body):
    response = await client.put(_url(seeded_user.id), json=body)

    assert response.status_code == 422
    assert await _stored(session_factory, seeded_user.id) is None


async def test_a_stored_unknown_value_reads_as_null(client, session_factory, seeded_user):
    async with session_factory() as session:
        session.add(UserPreferencesTable(user_id=seeded_user.id, ui_language="tlh"))
        await session.commit()

    assert (await client.get(f"/v1/preferences/{seeded_user.id}")).json()["uiLanguage"] is None
    assert (await client.get(_url(seeded_user.id))).json() == {"uiLanguage": None}


async def test_the_settings_put_never_clobbers_the_language(client, seeded_user):
    await client.put(_url(seeded_user.id), json={"uiLanguage": "el"})

    # An older client that omits the field, and one that sends another value.
    omitted = await client.put(f"/v1/preferences/{seeded_user.id}", json={"suggestionsEnabled": False})
    assert omitted.status_code == 200
    assert omitted.json()["uiLanguage"] == "el"
    sent = await client.put(f"/v1/preferences/{seeded_user.id}", json={"uiLanguage": "en"})
    assert sent.json()["uiLanguage"] == "el"

    assert (await client.get(f"/v1/preferences/{seeded_user.id}")).json()["uiLanguage"] == "el"


# ---------------------------------------------------------------------------
# Guards: owner-only, CSRF
# ---------------------------------------------------------------------------
@pytest.fixture
def real_user_binding(app):
    """The suite's app stubs the path-user check; these tests need the real one."""
    app.dependency_overrides.pop(validate_userId, None)


async def test_nobody_changes_someone_elses_language(client, sso_login, real_user_binding):
    assert (await sso_login("alice", email="alice@example.com")).status_code == 302
    alice = (await client.get("/v1/auth/session")).json()["user_id"]
    assert (await sso_login("bob", email="bob@example.com")).status_code == 302

    assert (await client.get(_url(alice))).status_code == 403
    assert (await client.put(_url(alice), json={"uiLanguage": "el"})).status_code == 403


async def test_the_put_requires_a_csrf_token(app, client, session_factory, seeded_user):
    app.dependency_overrides.pop(require_csrf_protection, None)

    response = await client.put(_url(seeded_user.id), json={"uiLanguage": "el"})

    assert response.status_code == 403
    assert await _stored(session_factory, seeded_user.id) is None


# ---------------------------------------------------------------------------
# Data export
# ---------------------------------------------------------------------------
async def test_the_data_export_carries_the_language(client, monkeypatch, session_factory, seeded_user):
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
    await client.put(_url(seeded_user.id), json={"uiLanguage": "el"})

    claim = await export_limits.claim_export(seeded_user.id)
    assert claim is not None and export_limits.SLOTS.try_acquire(seeded_user.id)
    archive = bytearray()
    async for chunk in export_stream.stream_export(seeded_user.id, include_attachments=False, claim=claim):
        archive += chunk

    with zipfile.ZipFile(io.BytesIO(bytes(archive))) as zf:
        preferences = json.loads(zf.read("account/preferences.json"))
    assert preferences["ui_language"] == "el"
