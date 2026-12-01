"""Master-key rotation and re-wrap (plan 46 §11 "Master-key rotation", phase A3 drill).

On a versioned stand-in for OCI KMS: a rotation makes a new key version
current; relabelling ``USER_SECRETS_KMS_KEY_VERSION`` makes the re-wrap move
every row onto it in batches, values untouched; after that the old version can
be disabled and every value still opens. A crash mid-batch resumes; a row saved
again during the re-wrap is not overwritten; a row KMS refuses is reported and
the rest go on.
"""
from __future__ import annotations

import asyncio
import logging

import pytest
from sqlalchemy import select

import engine.account.user_secrets as user_secrets
from core.database import UserSecretTable, UserTable
from core.settings import settings
from engine.account.user_secrets import SecretIntegrityError, SecretsUnavailableError


async def _seed_users_with_secrets(session_factory, secrets_io, count: int) -> dict[tuple[str, str], str]:
    """``count`` secrets across a few users; returns {(user_id, purpose): value}."""
    values: dict[tuple[str, str], str] = {}
    async with session_factory() as session:
        users = [UserTable(username=f"rot-{i}", oidc_subject=f"oid-rot-{i}", is_active=True) for i in range(3)]
        session.add_all(users)
        await session.commit()
        user_ids = [u.id for u in users]
    for i in range(count):
        user_id = user_ids[i % len(user_ids)]
        purpose = f"mcp_server:r-srv-{i}:var:KEY_{i}"
        value = f"value-number-{i:04d}-abcdefgh"
        await secrets_io.put(user_id=user_id, purpose=purpose, value=value)
        values[(user_id, purpose)] = value
    return values


async def _labels(session_factory) -> list[str]:
    async with session_factory() as session:
        return list((await session.execute(select(UserSecretTable.kms_key_version))).scalars())


async def _open_all(secrets_io, values) -> None:
    for (user_id, purpose), value in values.items():
        assert await secrets_io.read(user_id, purpose) == value


async def test_the_rotation_drill_rewraps_every_row_and_the_old_version_can_go(
    secrets_env, secrets_io, session_factory, monkeypatch, caplog
):
    """The A3 runbook, locally: rotate → relabel → re-wrap → disable the old version."""
    values = await _seed_users_with_secrets(session_factory, secrets_io, 7)
    assert set(await _labels(session_factory)) == {"v1"}
    assert await user_secrets.needs_rewrap() is False

    # 1. Rotate the key in KMS. Nothing changes for the rows: v1 still opens.
    secrets_env.rotate()
    await _open_all(secrets_io, values)
    # 2. Relabel (USER_SECRETS_KMS_KEY_VERSION = the new version) and deploy.
    monkeypatch.setattr(settings.user_secrets, "kms_key_version", "v2")
    assert await user_secrets.needs_rewrap() is True
    before = {}
    async with session_factory() as session:
        for row in (await session.execute(select(UserSecretTable))).scalars():
            before[row.id] = (row.wrapped_dek, row.value_ciphertext)
    # 3. The re-wrap, in batches of 3 (7 rows → 3 batches).
    with caplog.at_level(logging.INFO, logger=user_secrets.__name__):
        report = await user_secrets.rewrap_all(batch_size=3)
    assert (report.rewrapped, report.skipped, report.failed, report.remaining) == (7, 0, 0, 0)
    assert set(await _labels(session_factory)) == {"v2"}
    progress = [r for r in caplog.records if getattr(r, "event", None) == "user_secrets_rewrap_progress"]
    assert len(progress) == 4                                    # 3 batches + the final summary
    async with session_factory() as session:
        for row in (await session.execute(select(UserSecretTable))).scalars():
            old_dek, old_ct = before[row.id]
            assert row.wrapped_dek != old_dek                    # a new wrap…
            assert row.value_ciphertext == old_ct                # …of the same DEK: the value is untouched
    # 4. Disable the old version: every value still opens, nothing on v1 left.
    secrets_env.disabled.add(1)
    await _open_all(secrets_io, values)
    assert await user_secrets.needs_rewrap() is False


async def test_without_the_rewrap_disabling_the_old_version_breaks_the_rows(
    secrets_env, secrets_io, session_factory
):
    """Why the runbook waits for the re-wrap: the old version is still in use until then."""
    values = await _seed_users_with_secrets(session_factory, secrets_io, 2)
    secrets_env.rotate()
    secrets_env.disabled.add(1)
    (user_id, purpose), _ = next(iter(values.items()))
    with pytest.raises(SecretIntegrityError):
        await secrets_io.read(user_id, purpose)


async def test_new_saves_after_the_relabel_are_already_current(secrets_env, secrets_io, session_factory, monkeypatch, seeded_user):
    secrets_env.rotate()
    monkeypatch.setattr(settings.user_secrets, "kms_key_version", "v2")
    await secrets_io.put(user_id=seeded_user.id, purpose="llm_provider:openai:api_key", value="sk-new-1234567890abcd")
    assert await user_secrets.needs_rewrap() is False
    report = await user_secrets.rewrap_all()
    assert report.rewrapped == 0 and report.remaining == 0


async def test_a_crash_mid_batch_resumes_on_the_next_pass(secrets_env, secrets_io, session_factory, monkeypatch):
    values = await _seed_users_with_secrets(session_factory, secrets_io, 5)
    secrets_env.rotate()
    monkeypatch.setattr(settings.user_secrets, "kms_key_version", "v2")

    # KMS goes down in the middle of the second batch (2 calls per row).
    secrets_env.fail_after = len(secrets_env.calls) + 2 * 2 + 2 * 1
    with pytest.raises(SecretsUnavailableError):
        await user_secrets.rewrap_all(batch_size=2)
    labels = await _labels(session_factory)
    assert labels.count("v2") == 2 and labels.count("v1") == 3   # batch 1 committed, batch 2 not at all

    secrets_env.fail_after = None
    report = await user_secrets.rewrap_all(batch_size=2)
    assert report.rewrapped == 3 and report.remaining == 0
    secrets_env.disabled.add(1)
    await _open_all(secrets_io, values)


async def test_a_row_saved_again_during_the_rewrap_is_not_overwritten(
    secrets_env, secrets_io, session_factory, monkeypatch, seeded_user
):
    purpose = "mcp_server:r-race:var:TOKEN"
    await secrets_io.put(user_id=seeded_user.id, purpose=purpose, value="the-old-value-123456")
    secrets_env.rotate()
    monkeypatch.setattr(settings.user_secrets, "kms_key_version", "v2")

    real = user_secrets._rewrap_dek

    def rewrap_while_the_user_saves(wrapped: bytes) -> bytes:
        # The user replaces the value between the read and the write-back.
        asyncio.run_coroutine_threadsafe(
            secrets_io.put(user_id=seeded_user.id, purpose=purpose, value="the-new-value-654321"), loop
        ).result()
        return real(wrapped)

    loop = asyncio.get_running_loop()
    monkeypatch.setattr(user_secrets, "_rewrap_dek", rewrap_while_the_user_saves)
    report = await user_secrets.rewrap_all()

    assert report.rewrapped == 0 and report.skipped == 1
    assert await secrets_io.read(seeded_user.id, purpose) == "the-new-value-654321"
    assert await _labels(session_factory) == ["v2"]


async def test_a_refused_row_is_reported_and_the_rest_go_on(secrets_env, secrets_io, session_factory, monkeypatch, caplog):
    values = await _seed_users_with_secrets(session_factory, secrets_io, 3)
    async with session_factory() as session:
        first = (await session.execute(select(UserSecretTable).order_by(UserSecretTable.id).limit(1))).scalar_one()
        first.wrapped_dek = b"bm90LWEta2V5"                    # a wrapped key KMS refuses
        await session.commit()
    secrets_env.rotate()
    monkeypatch.setattr(settings.user_secrets, "kms_key_version", "v2")

    with caplog.at_level(logging.ERROR, logger=user_secrets.__name__):
        report = await user_secrets.rewrap_all()
    assert (report.rewrapped, report.failed, report.remaining) == (2, 1, 1)
    assert any(getattr(r, "event", None) == "user_secret_rewrap_refused" for r in caplog.records)
    secrets_env.disabled.add(1)
    async with session_factory() as session:
        moved = {(r.user_id, r.purpose) for r in (await session.execute(
            select(UserSecretTable).where(UserSecretTable.kms_key_version == "v2"))).scalars()}
    assert len(moved) == 2
    await _open_all(secrets_io, {key: values[key] for key in moved})


async def test_the_maintenance_loop_rewraps_only_when_needed(secrets_env, secrets_io, session_factory, monkeypatch):
    calls = []
    real = user_secrets.rewrap_all

    async def counting_rewrap(**kwargs):
        calls.append(kwargs)
        return await real(**kwargs)

    monkeypatch.setattr(user_secrets, "rewrap_all", counting_rewrap)

    async def one_pass() -> None:
        stop = asyncio.Event()
        task = asyncio.create_task(user_secrets.run_user_secrets_maintenance(stop))
        await asyncio.sleep(0.2)
        stop.set()
        await asyncio.wait_for(task, timeout=5)

    await _seed_users_with_secrets(session_factory, secrets_io, 2)
    await one_pass()
    assert calls == []                                           # nothing on an old label

    secrets_env.rotate()
    monkeypatch.setattr(settings.user_secrets, "kms_key_version", "v2")
    await one_pass()
    assert len(calls) == 1 and await user_secrets.needs_rewrap() is False
