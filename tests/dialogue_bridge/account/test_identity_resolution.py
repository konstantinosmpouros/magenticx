"""Which account a sign-in owns: ``(issuer, subject)``, never the subject alone.

A subject (Entra's ``oid``, any other IdP's ``sub``) is unique only within its
issuer, so moving to — or adding — another identity provider must never let its
users land in an existing account that happens to share a subject. The one
exception is deliberate and narrow: Entra accounts created before issuers were
recorded (``oidc_issuer`` NULL) are adopted by their first Entra sign-in.
"""
from __future__ import annotations

import pytest
from sqlalchemy import select

from core.database import UserTable
from core.database.models import IdentityConflictError, identity_matches, upsert_user_from_identity
from core.vendors.identity.base import AuthIdentity

ENTRA_ISSUER = "https://login.microsoftonline.com/test-tenant/v2.0"
OTHER_ISSUER = "https://idp.example.com/realms/magenticx"


def _identity(subject="oid-1", *, issuer=ENTRA_ISSUER, provider="entra", username="nina", email=None):
    return AuthIdentity(subject=subject, username=username, provider=provider, issuer=issuer, email=email)


async def test_a_first_sign_in_records_the_issuer(session_factory):
    async with session_factory() as db:
        user = await upsert_user_from_identity(db, identity=_identity())
        await db.commit()
    assert (user.oidc_issuer, user.oidc_subject, user.auth_providers) == (ENTRA_ISSUER, "oid-1", "entra")


async def test_the_same_identity_returns_the_same_account(session_factory):
    async with session_factory() as db:
        first = await upsert_user_from_identity(db, identity=_identity())
        await db.commit()
        again = await upsert_user_from_identity(db, identity=_identity())
    assert again.id == first.id


async def test_a_legacy_entra_account_is_adopted_by_its_entra_sign_in(session_factory):
    async with session_factory() as db:
        legacy = UserTable(username="nina", oidc_subject="oid-1", is_active=True)
        db.add(legacy)
        await db.commit()

        user = await upsert_user_from_identity(db, identity=_identity())
        await db.commit()

    assert user.id == legacy.id
    assert user.oidc_issuer == ENTRA_ISSUER


async def test_another_idp_never_claims_a_legacy_account(session_factory):
    async with session_factory() as db:
        db.add(UserTable(username="nina", oidc_subject="oid-1", is_active=True))
        await db.commit()

        # Same subject from another IdP: a different person. The username is
        # taken, so it is refused rather than merged.
        with pytest.raises(IdentityConflictError):
            await upsert_user_from_identity(db, identity=_identity(issuer=OTHER_ISSUER, provider="oidc"))


async def test_the_same_subject_at_two_issuers_is_two_accounts(session_factory):
    async with session_factory() as db:
        entra = await upsert_user_from_identity(db, identity=_identity())
        other = await upsert_user_from_identity(
            db, identity=_identity(issuer=OTHER_ISSUER, provider="oidc", username="nina-elsewhere")
        )
        await db.commit()
        rows = (await db.scalars(select(UserTable).where(UserTable.oidc_subject == "oid-1"))).all()

    assert entra.id != other.id
    assert {row.oidc_issuer for row in rows} == {ENTRA_ISSUER, OTHER_ISSUER}


async def test_an_identity_without_an_issuer_is_refused(session_factory):
    async with session_factory() as db:
        with pytest.raises(ValueError):
            await upsert_user_from_identity(db, identity=_identity(issuer=""))


@pytest.mark.parametrize(
    ("row_issuer", "identity", "expected"),
    [
        (ENTRA_ISSUER, _identity(), True),
        (ENTRA_ISSUER, _identity(issuer=OTHER_ISSUER, provider="oidc"), False),
        (None, _identity(), True),
        (None, _identity(issuer=OTHER_ISSUER, provider="oidc"), False),
        (ENTRA_ISSUER, _identity("oid-2"), False),
    ],
)
def test_identity_matches_follows_the_same_rule(row_issuer, identity, expected):
    row = UserTable(username="x", oidc_subject="oid-1", oidc_issuer=row_issuer)
    assert identity_matches(row, identity) is expected
