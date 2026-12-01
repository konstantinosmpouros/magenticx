"""The per-user secrets store is generic, bounded and audited (plan 46 §11 "Store is generic").

The ``purpose`` CHECK admits exactly the scopes ``mcp_server:`` and
``llm_provider:``; opens are rate-limited per purpose, per user and globally,
with the anomaly alert; every open is counted per day and moves "last used" at
most once a minute; listing, removing and purging never touch another user's
rows; the export rows carry no value or ciphertext.
"""
from __future__ import annotations

import logging
from datetime import timedelta
from types import SimpleNamespace

import pytest
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy import insert, select
from sqlalchemy.exc import IntegrityError

import engine.account.user_secrets as user_secrets
from core.database import UserSecretTable, UserSecretUsageTable, UserTable
from core.settings import settings
from engine.account.user_secrets import (
    InvalidSecretError,
    SecretsRateLimitedError,
    SecretsUnavailableError,
)

P_TOKEN = "mcp_server:r-notion:var:NOTION_TOKEN"
P_REFRESH = "mcp_server:r-notion:oauth_refresh_token"
P_OTHER_SERVER = "mcp_server:r-notion2:var:NOTION_TOKEN"
P_PROVIDER = "llm_provider:openai:api_key"
VALUE = "secret-value-abcdefghijkl"


@pytest.fixture(autouse=True)
def _one_minute(monkeypatch):
    """Pin the limiter's clock, so no test straddles a window boundary."""
    monkeypatch.setattr(user_secrets, "time", SimpleNamespace(time=lambda: 1_800_000_000.0))


@pytest.fixture
async def users(session_factory):
    async with session_factory() as session:
        rows = [UserTable(username=f"u{i}", oidc_subject=f"oid-u{i}", is_active=True) for i in range(4)]
        session.add_all(rows)
        await session.commit()
        return [r.id for r in rows]


# ---------------------------------------------------------------------------
# The purpose CHECK (the database itself, not just the module's regex)
# ---------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("purpose", "accepted"),
    [
        ("mcp_server:r-x:var:A", True),
        ("llm_provider:anthropic:api_key", True),
        ("mcpXserver:r-x:var:A", False),       # `_` would be a LIKE wildcard: the CHECK uses substr
        ("llm_providers:x:y", False),
        ("oauth:x:y", False),
        ("", False),
    ],
)
async def test_the_purpose_check_admits_only_the_two_scopes(session_factory, users, purpose, accepted):
    statement = insert(UserSecretTable).values(
        id=f"id-{abs(hash(purpose))}", user_id=users[0], purpose=purpose, kms_key_version="v1",
        wrapped_dek=b"w", value_ciphertext=b"c",
    )
    async with session_factory() as session:
        if accepted:
            await session.execute(statement)
            await session.commit()
        else:
            with pytest.raises(IntegrityError):
                await session.execute(statement)


@pytest.mark.parametrize(
    "purpose",
    ["mcp_server:tavily:var:TAVILY_API_KEY", "mcp_server:r-my-tools:oauth_client_id", P_PROVIDER,
     "llm_provider:azure.openai:var:a.b-c"],
)
def test_well_formed_purposes_pass(purpose):
    user_secrets.check_purpose(purpose)


@pytest.mark.parametrize(
    "purpose",
    ["mcp_server:x", "mcp_server:x:", "mcp_server:-x:y", "other:x:y", "mcp_server:x:y z", "mcp_server:x:%",
     "mcp_server:x:y\n", "MCP_SERVER:x:y"],
)
def test_malformed_purposes_are_refused(purpose):
    with pytest.raises(InvalidSecretError):
        user_secrets.check_purpose(purpose)


# ---------------------------------------------------------------------------
# put / list / remove
# ---------------------------------------------------------------------------
async def test_put_upserts_by_purpose_and_lists_without_values(secrets_env, secrets_io, session_factory, users):
    first = await secrets_io.put(user_id=users[0], purpose=P_TOKEN, value=VALUE)
    second = await secrets_io.put(user_id=users[0], purpose=P_TOKEN, value=VALUE + "2",
                                  issuer="https://auth.example.com")
    await secrets_io.put(user_id=users[0], purpose=P_PROVIDER, value=VALUE)
    await secrets_io.put(user_id=users[1], purpose=P_TOKEN, value=VALUE)

    assert second.id == first.id and second.created_at == first.created_at
    assert second.issuer == "https://auth.example.com" and second.hint == "jkl2"
    async with session_factory() as db:
        mine = await user_secrets.list_meta(db, user_id=users[0])
        mcp_only = await user_secrets.list_meta(db, user_id=users[0], purpose_prefix="mcp_server:")
    assert [m.purpose for m in mine] == [P_PROVIDER, P_TOKEN]
    assert [m.purpose for m in mcp_only] == [P_TOKEN]
    assert not any(hasattr(m, "wrapped_dek") or hasattr(m, "value_ciphertext") for m in mine)


async def test_remove_prefix_stays_inside_the_named_server(secrets_env, secrets_io, session_factory, users):
    for purpose in (P_TOKEN, P_REFRESH, P_OTHER_SERVER):
        await secrets_io.put(user_id=users[0], purpose=purpose, value=VALUE)
    await secrets_io.put(user_id=users[1], purpose=P_TOKEN, value=VALUE)
    await secrets_io.read(users[0], P_TOKEN)                     # leaves a use-count row behind

    async with session_factory() as db:
        removed = await user_secrets.remove_prefix(db, user_id=users[0], purpose_prefix="mcp_server:r-notion:")
        await db.commit()
        left = [m.purpose for m in await user_secrets.list_meta(db, user_id=users[0])]
        usage = (await db.execute(select(UserSecretUsageTable))).all()
    assert removed == 2 and left == [P_OTHER_SERVER]
    assert usage == []
    assert await secrets_io.read(users[1], P_TOKEN) == VALUE    # another user's same purpose survives


@pytest.mark.parametrize("prefix", ["mcp_server:r-notion", "mcp_server", "x:", "mcp_server:%:"])
async def test_a_prefix_must_end_at_a_boundary(secrets_env, session_factory, users, prefix):
    async with session_factory() as db:
        with pytest.raises(InvalidSecretError):
            await user_secrets.remove_prefix(db, user_id=users[0], purpose_prefix=prefix)


async def test_remove_reports_whether_anything_was_there(secrets_env, secrets_io, users):
    await secrets_io.put(user_id=users[0], purpose=P_TOKEN, value=VALUE)
    assert await secrets_io.remove(users[0], P_TOKEN) is True
    assert await secrets_io.remove(users[0], P_TOKEN) is False
    assert await secrets_io.read(users[0], P_TOKEN) is None


async def test_purge_user_takes_every_secret_and_count_of_that_user_only(secrets_env, secrets_io, session_factory, users):
    for purpose in (P_TOKEN, P_PROVIDER):
        await secrets_io.put(user_id=users[0], purpose=purpose, value=VALUE)
        await secrets_io.read(users[0], purpose)
    await secrets_io.put(user_id=users[1], purpose=P_TOKEN, value=VALUE)

    async with session_factory() as db:
        assert await user_secrets.purge_user(db, user_id=users[0]) == 2
        await db.commit()
        assert await user_secrets.list_meta(db, user_id=users[0]) == []
        assert (await db.execute(select(UserSecretUsageTable))).all() == []
    assert await secrets_io.read(users[1], P_TOKEN) == VALUE


async def test_an_unknown_open_reason_is_a_bug(secrets_env, secrets_io, users):
    await secrets_io.put(user_id=users[0], purpose=P_TOKEN, value=VALUE)
    with pytest.raises(ValueError):
        await secrets_io.read(users[0], P_TOKEN, reason="curiosity")


# ---------------------------------------------------------------------------
# Usage counting
# ---------------------------------------------------------------------------
async def test_every_open_is_counted_and_last_used_moves_once_a_minute(secrets_env, secrets_io, session_factory, users):
    meta = await secrets_io.put(user_id=users[0], purpose=P_TOKEN, value=VALUE)
    assert meta.last_used_at is None and meta.uses_today == 0

    for _ in range(3):
        await secrets_io.read(users[0], P_TOKEN, reason="mcp_session")
    async with session_factory() as db:
        [after] = await user_secrets.list_meta(db, user_id=users[0])
    assert after.uses_today == 3 and after.last_used_at is not None
    first_use = after.last_used_at

    # Within the minute: counted, but last_used_at stays.
    await secrets_io.read(users[0], P_TOKEN)
    async with session_factory() as db:
        [again] = await user_secrets.list_meta(db, user_id=users[0])
    assert again.uses_today == 4 and again.last_used_at == first_use

    # A minute later it moves.
    await secrets_io.set_columns(meta.id, last_used_at=first_use - timedelta(minutes=2))
    await secrets_io.read(users[0], P_TOKEN)
    async with session_factory() as db:
        [moved] = await user_secrets.list_meta(db, user_id=users[0])
    assert moved.uses_today == 5 and moved.last_used_at > first_use - timedelta(minutes=2)


async def test_old_use_counts_are_pruned(secrets_env, secrets_io, session_factory, users):
    meta = await secrets_io.put(user_id=users[0], purpose=P_TOKEN, value=VALUE)
    today = user_secrets._utcnow().date()
    async with session_factory() as db:
        db.add_all([
            UserSecretUsageTable(secret_id=meta.id, day=today - timedelta(days=200), uses=3),
            UserSecretUsageTable(secret_id=meta.id, day=today - timedelta(days=5), uses=2),
        ])
        await db.commit()
    assert await user_secrets.prune_usage() == 1


# ---------------------------------------------------------------------------
# Rate limits and the anomaly alert
# ---------------------------------------------------------------------------
def _events(caplog, name: str) -> list[logging.LogRecord]:
    return [r for r in caplog.records if getattr(r, "event", None) == name]


async def test_the_per_purpose_limit_fires(secrets_env, secrets_io, monkeypatch, users, caplog):
    monkeypatch.setattr(settings.user_secrets, "open_limit_per_purpose", 3)
    await secrets_io.put(user_id=users[0], purpose=P_TOKEN, value=VALUE)
    await secrets_io.put(user_id=users[0], purpose=P_PROVIDER, value=VALUE)
    for _ in range(3):
        await secrets_io.read(users[0], P_TOKEN)
    calls_before = len(secrets_env.calls)
    with caplog.at_level(logging.WARNING, logger=user_secrets.__name__):
        with pytest.raises(SecretsRateLimitedError) as raised:
            await secrets_io.read(users[0], P_TOKEN)
        with pytest.raises(SecretsRateLimitedError):
            await secrets_io.read(users[0], P_TOKEN)
    assert len(secrets_env.calls) == calls_before               # refused before KMS was asked
    http = raised.value.to_http()
    assert http.status_code == 429 and http.detail["code"] == "secrets_rate_limited"
    assert len(_events(caplog, "secrets_open_anomaly")) == 1     # once a minute, not once a call
    assert len(_events(caplog, "user_secret_open_refused")) == 2
    assert await secrets_io.read(users[0], P_PROVIDER) == VALUE  # another purpose is unaffected


async def test_the_per_user_limit_fires(secrets_env, secrets_io, monkeypatch, users):
    monkeypatch.setattr(settings.user_secrets, "open_limit_per_user", 4)
    purposes = [f"mcp_server:r-s{i}:var:K" for i in range(5)]
    for purpose in purposes:
        await secrets_io.put(user_id=users[0], purpose=purpose, value=VALUE)
    await secrets_io.put(user_id=users[1], purpose=purposes[0], value=VALUE)
    for purpose in purposes[:4]:
        await secrets_io.read(users[0], purpose)
    with pytest.raises(SecretsRateLimitedError):
        await secrets_io.read(users[0], purposes[4])
    assert await secrets_io.read(users[1], purposes[0]) == VALUE


async def test_the_global_limit_fires(secrets_env, secrets_io, monkeypatch, users):
    monkeypatch.setattr(settings.user_secrets, "open_limit_global", 3)
    for user_id in users:
        await secrets_io.put(user_id=user_id, purpose=P_TOKEN, value=VALUE)
    for user_id in users[:3]:
        await secrets_io.read(user_id, P_TOKEN)
    with pytest.raises(SecretsRateLimitedError):
        await secrets_io.read(users[3], P_TOKEN)


async def test_many_distinct_users_in_a_minute_is_an_anomaly(secrets_env, secrets_io, monkeypatch, users, caplog):
    monkeypatch.setattr(settings.user_secrets, "anomaly_distinct_users", 2)
    for user_id in users:
        await secrets_io.put(user_id=user_id, purpose=P_TOKEN, value=VALUE)
    with caplog.at_level(logging.WARNING, logger=user_secrets.__name__):
        for user_id in users:
            assert await secrets_io.read(user_id, P_TOKEN) == VALUE   # an alert, not a refusal
    [alert] = _events(caplog, "secrets_open_anomaly")
    assert alert.event_data["kind"] == "distinct_users" and alert.event_data["distinct_users"] == 3


async def test_redis_down_fails_closed(secrets_env, secrets_io, monkeypatch, users):
    await secrets_io.put(user_id=users[0], purpose=P_TOKEN, value=VALUE)

    class _DownPipeline:
        def __getattr__(self, _name):
            return lambda *a, **k: None

        async def execute(self):
            raise RedisConnectionError("redis is down (test)")

    class _DownRedis:
        def pipeline(self, transaction=False):
            return _DownPipeline()

    monkeypatch.setattr(user_secrets.open_limiter, "_client", _DownRedis())
    with pytest.raises(SecretsUnavailableError):
        await secrets_io.read(users[0], P_TOKEN)


async def test_a_missing_secret_costs_no_open(secrets_env, secrets_io, monkeypatch, users):
    monkeypatch.setattr(settings.user_secrets, "open_limit_per_purpose", 1)
    for _ in range(3):
        assert await secrets_io.read(users[0], P_TOKEN) is None
    await secrets_io.put(user_id=users[0], purpose=P_TOKEN, value=VALUE)
    assert await secrets_io.read(users[0], P_TOKEN) == VALUE


# ---------------------------------------------------------------------------
# Export rows
# ---------------------------------------------------------------------------
async def test_export_rows_carry_names_hints_dates_and_counts_never_a_value(
    secrets_env, secrets_io, session_factory, users
):
    meta = await secrets_io.put(user_id=users[0], purpose=P_TOKEN, value=VALUE)
    await secrets_io.put(user_id=users[0], purpose=P_PROVIDER, value=VALUE, hint=False)
    await secrets_io.put(user_id=users[1], purpose=P_TOKEN, value=VALUE)
    await secrets_io.read(users[0], P_TOKEN)
    row = await secrets_io.row(meta.id)

    rows = [r async for r in user_secrets.export_rows(users[0], page_rows=1, session_factory=session_factory)]
    assert sorted(r["purpose"] for r in rows) == [P_PROVIDER, P_TOKEN]
    assert set(rows[0]) == {"id", "purpose", "hint", "issuer", "expires_at", "created_at", "updated_at",
                            "last_used_at", "daily_uses"}
    token_row = next(r for r in rows if r["purpose"] == P_TOKEN)
    assert token_row["hint"] == "ijkl" and token_row["daily_uses"][0]["uses"] == 1
    dumped = repr(rows)
    for leak in (VALUE, repr(row.wrapped_dek), repr(row.value_ciphertext)):
        assert leak not in dumped
