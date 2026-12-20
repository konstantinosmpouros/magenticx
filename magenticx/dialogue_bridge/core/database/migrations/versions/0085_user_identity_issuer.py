"""A user is resolved by (issuer, subject), not by subject alone

Revision ID: 0085_user_identity_issuer
Revises: 0084_message_context_breakdown
Create Date: 2026-12-20

Sign-in no longer assumes Microsoft Entra: ``IDENTITY_PROVIDER`` may name any
OpenID Connect IdP (``core.vendors.identity``). A subject (Entra's ``oid``,
any other IdP's ``sub``) is only unique within its issuer, so:

* ``users.oidc_issuer`` (``VARCHAR(512)``, nullable) — the IdP's ``iss``;
* the unique index on ``oidc_subject`` alone becomes a plain index;
* ``uq_users_oidc_issuer_subject`` — unique on ``(oidc_issuer, oidc_subject)``.

No backfill: the tenant's issuer is not in the database. Every existing row
came from Entra, and the first Entra sign-in of such an account writes its
issuer (``upsert_user_from_identity``); no other IdP can ever claim a row whose
issuer is NULL.

Downgrade drops the column and the pair index and makes ``oidc_subject`` unique
again. It fails if two accounts from different issuers share a subject — which
only an install that really used two IdPs can have; resolve those by hand first.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0085_user_identity_issuer"
down_revision: str | None = "0084_message_context_breakdown"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the issuer and move uniqueness to the (issuer, subject) pair."""
    op.add_column("users", sa.Column("oidc_issuer", sa.String(length=512), nullable=True))
    op.drop_index(op.f("ix_users_oidc_subject"), table_name="users")
    op.create_index(op.f("ix_users_oidc_subject"), "users", ["oidc_subject"], unique=False)
    op.create_index("uq_users_oidc_issuer_subject", "users", ["oidc_issuer", "oidc_subject"], unique=True)


def downgrade() -> None:
    """Back to a subject that is unique on its own."""
    op.drop_index("uq_users_oidc_issuer_subject", table_name="users")
    op.drop_index(op.f("ix_users_oidc_subject"), table_name="users")
    op.create_index(op.f("ix_users_oidc_subject"), "users", ["oidc_subject"], unique=True)
    op.drop_column("users", "oidc_issuer")
