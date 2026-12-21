"""Research preferences — ``GET/PUT /v1/preferences/{user_id}/research`` (plan 06, Settings → Research).

Pinned:

* a user without a row reads the defaults (no lists, Standard, Executive summary);
* the PUT stores a normalised document (lowercase, no ``www.``, IDNA, trailing
  dot dropped, duplicates removed in order) and ``GET`` reads it back;
* a URL, a path, a port, an IP, a single label, an over-long name, more than
  200 entries, an unknown depth or format or an extra key is a 422 and stores nothing;
* a stored document from before a rule changed still loads: bad entries are
  dropped, valid deny entries kept, unknown defaults fall back;
* the full-replace settings PUT never touches it;
* owner-only, CSRF guarded; the log carries counts, never a domain;
* a hidden agent's run carries ``research_policy`` once the user set something,
  no key while everything is the default; the data export includes it.
"""
from __future__ import annotations

import logging

import pytest
from engine.account.preferences import research_policy
from engine.agents.command_agents import command_agent_context
from sqlalchemy import select

from core.auth.session import require_csrf_protection
from core.database import AgentTable, UserPreferencesTable
from schema import ResearchPreferences, stored_research_preferences
from utils.validators import validate_userId

DEFAULTS = {"denyDomains": [], "allowDomains": [],
            "defaultDepth": "standard", "defaultTemplate": "executive_summary"}


def _url(user_id: str) -> str:
    return f"/v1/preferences/{user_id}/research"


async def _stored(session_factory, user_id: str):
    async with session_factory() as session:
        return (await session.execute(
            select(UserPreferencesTable.research).where(UserPreferencesTable.user_id == user_id)
        )).scalar_one_or_none()


async def test_a_user_without_a_row_reads_the_defaults(client, session_factory, seeded_user):
    response = await client.get(_url(seeded_user.id))

    assert response.status_code == 200
    assert response.json() == DEFAULTS
    assert await _stored(session_factory, seeded_user.id) is None


async def test_the_put_normalises_stores_and_round_trips(client, session_factory, seeded_user):
    body = {
        "denyDomains": ["WWW.Example.com", "example.com.", "bad-news.co.uk", "bücher.de"],
        "allowDomains": ["europa.eu"],
        "defaultDepth": "deep",
        "defaultTemplate": "decision_memo",
    }
    response = await client.put(_url(seeded_user.id), json=body)

    assert response.status_code == 200, response.text
    expected = {**body, "denyDomains": ["example.com", "bad-news.co.uk", "xn--bcher-kva.de"]}
    assert response.json() == expected
    assert await _stored(session_factory, seeded_user.id) == expected
    assert (await client.get(_url(seeded_user.id))).json() == expected


@pytest.mark.parametrize(
    "body",
    [
        {"denyDomains": ["https://example.com"]},
        {"denyDomains": ["example.com/path"]},
        {"denyDomains": ["example.com:8080"]},
        {"denyDomains": ["user@example.com"]},
        {"denyDomains": ["10.0.0.1"]},
        {"denyDomains": ["localhost"]},
        {"denyDomains": ["-bad.com"]},
        {"denyDomains": ["a" * 64 + ".com"]},
        {"denyDomains": [("a" * 60 + ".") * 5 + "com"]},
        {"denyDomains": [f"site{i}.com" for i in range(201)]},
        {"denyDomains": [1]},
        {"defaultDepth": "exhaustive"},
        {"defaultTemplate": "essay"},
        {"preferPrimary": True},  # retired with the trust tiers: an unknown key now
        {"other": 1},
    ],
)
async def test_bad_bodies_are_refused(client, session_factory, seeded_user, body):
    response = await client.put(_url(seeded_user.id), json=body)

    assert response.status_code == 422
    assert await _stored(session_factory, seeded_user.id) is None


async def test_a_stored_document_from_an_older_rule_still_loads(client, session_factory, seeded_user):
    async with session_factory() as session:
        session.add(UserPreferencesTable(user_id=seeded_user.id, research={
            "denyDomains": ["evil.com", "https://not-a-host", 7],
            "allowDomains": "europa.eu",
            "preferPrimary": True,  # retired: a stored one is ignored
            "defaultDepth": "exhaustive",
            "defaultTemplate": "decision_memo",
        }))
        await session.commit()

    assert (await client.get(_url(seeded_user.id))).json() == {
        **DEFAULTS, "denyDomains": ["evil.com"], "defaultTemplate": "decision_memo",
    }


def test_garbage_reads_as_the_defaults():
    assert stored_research_preferences(None) == ResearchPreferences()
    assert stored_research_preferences(["x"]) == ResearchPreferences()


async def test_the_settings_put_never_touches_it(client, seeded_user):
    await client.put(_url(seeded_user.id), json={"denyDomains": ["example.com"]})

    saved = await client.put(f"/v1/preferences/{seeded_user.id}", json={"suggestionsEnabled": False})

    assert saved.status_code == 200
    assert (await client.get(_url(seeded_user.id))).json()["denyDomains"] == ["example.com"]


async def test_the_log_names_no_domain(client, seeded_user, caplog):
    caplog.set_level(logging.INFO)
    await client.put(_url(seeded_user.id), json={"denyDomains": ["secret-site.example"]})

    assert "secret-site" not in caplog.text


# ---------------------------------------------------------------------------
# Guards: owner-only, CSRF
# ---------------------------------------------------------------------------
@pytest.fixture
def real_user_binding(app):
    """The suite's app stubs the path-user check; these tests need the real one."""
    app.dependency_overrides.pop(validate_userId, None)


async def test_nobody_reads_or_changes_someone_elses_rules(client, sso_login, real_user_binding):
    assert (await sso_login("alice", email="alice@example.com")).status_code == 302
    alice = (await client.get("/v1/auth/session")).json()["user_id"]
    assert (await sso_login("bob", email="bob@example.com")).status_code == 302

    assert (await client.get(_url(alice))).status_code == 403
    assert (await client.put(_url(alice), json={"denyDomains": []})).status_code == 403


async def test_the_put_requires_a_csrf_token(app, client, session_factory, seeded_user):
    app.dependency_overrides.pop(require_csrf_protection, None)

    response = await client.put(_url(seeded_user.id), json={"denyDomains": ["example.com"]})

    assert response.status_code == 403
    assert await _stored(session_factory, seeded_user.id) is None


# ---------------------------------------------------------------------------
# The run context
# ---------------------------------------------------------------------------
def test_the_defaults_add_no_policy():
    assert research_policy(ResearchPreferences()) == {}
    assert research_policy(ResearchPreferences(defaultDepth="deep")) == {
        "research_policy": {**DEFAULTS, "defaultDepth": "deep"},
    }


async def test_a_hidden_agents_run_carries_the_policy(client, session_factory, seeded_user):
    hidden = AgentTable(slug="deep-research-v1", name="Deep research", is_active=True, hidden=True)
    async with session_factory() as db:
        assert "research_policy" not in await command_agent_context(
            db, seeded_user.id, hidden, messages=[], user_message_id=None)

    await client.put(_url(seeded_user.id), json={"denyDomains": ["example.com"]})

    async with session_factory() as db:
        context = await command_agent_context(db, seeded_user.id, hidden, messages=[], user_message_id=None)
    assert context["research_policy"]["denyDomains"] == ["example.com"]
