"""Linked sign-in methods: more than one IdP identity per account

Revision ID: 0086_user_identities
Revises: 0085_user_identity_issuer
Create Date: 2026-12-20

Several identity providers can be configured at once (``IDENTITY_PROVIDERS``),
and a signed-in person may link another IdP identity to their account
(Settings → Security → Sign-in methods). ``user_identities`` holds those links;
the account's own identity stays on ``users.oidc_issuer`` / ``oidc_subject``.

* ``(issuer, subject)`` unique — an identity opens at most one account;
* ``(user_id, provider)`` unique — one linked method per provider per account;
* ``user_id`` → ``users.id`` ``ON DELETE CASCADE`` — the account purge takes them.

New, empty table: no backfill. Downgrade drops it, which removes every linked
sign-in method (the accounts and their own sign-in are untouched).
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0086_user_identities"
down_revision: str | None = "0085_user_identity_issuer"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create ``user_identities``."""
    op.create_table(
        "user_identities",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.Column("provider", sa.String(length=32), nullable=False),
        sa.Column("issuer", sa.String(length=512), nullable=False),
        sa.Column("subject", sa.String(length=255), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.text("now()"), nullable=False),
        sa.Column("last_used_at", sa.DateTime(), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_user_identities_user_id"), "user_identities", ["user_id"], unique=False)
    op.create_index("uq_user_identities_issuer_subject", "user_identities", ["issuer", "subject"], unique=True)
    op.create_index("uq_user_identities_user_provider", "user_identities", ["user_id", "provider"], unique=True)


def downgrade() -> None:
    """Drop ``user_identities`` (every linked sign-in method)."""
    op.drop_index("uq_user_identities_user_provider", table_name="user_identities")
    op.drop_index("uq_user_identities_issuer_subject", table_name="user_identities")
    op.drop_index(op.f("ix_user_identities_user_id"), table_name="user_identities")
    op.drop_table("user_identities")
