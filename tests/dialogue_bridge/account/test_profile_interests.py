"""The welcome's "What brings you here?" answer, kept on the user's row (plan 49).

Signed in the way production signs in (the Entra callback, Microsoft's half
stubbed). Pinned:

* the picked ids are saved in order on ``users.interests``, duplicates dropped;
* answering again (a replay of the welcome) replaces the earlier answer;
* ids of the wrong shape, too many picks and unknown fields are refused;
* one user can never answer for another.
"""
from __future__ import annotations

import pytest
from sqlalchemy import select

from core.database import UserTable
from schema.account.account import MAX_INTERESTS
from utils.validators import validate_userId

EMAIL = "alice@example.com"


@pytest.fixture
def real_user_binding(app):
    """The suite's app stubs the path-user check; these tests need the real one."""
    app.dependency_overrides.pop(validate_userId, None)


async def _signed_in(client, sso_login) -> str:
    resp = await sso_login("alice", email=EMAIL)
    assert resp.status_code == 302, resp.text
    return (await client.get("/v1/auth/session")).json()["user_id"]


async def _answer(client, uid: str, interests):
    return await client.put(f"/v1/account/{uid}/interests", json={"interests": interests})


async def _stored(session_factory, uid: str):
    async with session_factory() as db:
        return (await db.execute(select(UserTable.interests).where(UserTable.id == uid))).scalar_one()


async def test_the_answer_is_saved_in_order_without_duplicates(client, sso_login, session_factory):
    uid = await _signed_in(client, sso_login)
    assert await _stored(session_factory, uid) is None

    resp = await _answer(client, uid, ["research", "code", "research"])
    assert resp.status_code == 204, resp.text
    assert await _stored(session_factory, uid) == ["research", "code"]


async def test_answering_again_replaces_the_earlier_answer(client, sso_login, session_factory):
    uid = await _signed_in(client, sso_login)
    assert (await _answer(client, uid, ["code"])).status_code == 204
    assert (await _answer(client, uid, [])).status_code == 204
    assert await _stored(session_factory, uid) == []


@pytest.mark.parametrize(
    "bad",
    [["Code"], ["two words"], ["x" * 33], ["<script>"], [""], ["a"] * (MAX_INTERESTS + 1), "code", None],
)
async def test_malformed_answers_are_refused(client, sso_login, session_factory, bad):
    uid = await _signed_in(client, sso_login)
    assert (await _answer(client, uid, bad)).status_code == 422
    assert await _stored(session_factory, uid) is None


async def test_unknown_fields_are_refused(client, sso_login):
    uid = await _signed_in(client, sso_login)
    resp = await client.put(f"/v1/account/{uid}/interests", json={"interests": [], "email": "x@y.z"})
    assert resp.status_code == 422


async def test_nobody_can_answer_for_someone_else(client, sso_login, session_factory, real_user_binding):
    alice = await _signed_in(client, sso_login)
    assert (await sso_login("bob", email="bob@example.com")).status_code == 302
    assert (await _answer(client, alice, ["code"])).status_code == 403
    assert await _stored(session_factory, alice) is None
