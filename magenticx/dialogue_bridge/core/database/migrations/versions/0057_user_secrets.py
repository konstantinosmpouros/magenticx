"""The per-user secrets store: user_secrets, user_secret_usage

Revision ID: 0057_user_secrets
Revises: 0056_schedule_fires
Create Date: 2026-12-02

Plan 46 Part A. ``user_secrets`` holds one envelope-encrypted value per
(user, purpose): the value sealed with AES-256-GCM under its own data key, and
that data key wrapped by the OCI KMS HSM key ``DenisUserSecretsKey``. No
plaintext and no key is ever stored. ``purpose`` is ``<scope>:<owner>:<name>``;
the CHECK admits exactly the scopes ``mcp_server`` and ``llm_provider`` so plan
47 stores provider keys here with no schema change. ``kms_key_version`` is
indexed for the re-wrap job that follows a key rotation.

``user_secret_usage`` counts opens per secret per UTC day ("14 uses today"),
cascading with its secret.

Hand-written so the constraint and index names are explicit. Additive: two new
tables, nothing to backfill. Downgrade drops both tables — every stored secret
with them, which is what removing the feature means (the values are unreadable
without the bridge anyway).
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0057_user_secrets"
down_revision: str | None = "0056_schedule_fires"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "user_secrets",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.Column("purpose", sa.String(length=160), nullable=False),
        sa.Column("kms_key_version", sa.String(length=255), nullable=False),
        sa.Column("wrapped_dek", sa.LargeBinary(), nullable=False),
        sa.Column("value_ciphertext", sa.LargeBinary(), nullable=False),
        sa.Column("hint", sa.String(length=4), nullable=True),
        sa.Column("issuer", sa.String(length=512), nullable=True),
        sa.Column("expires_at", sa.DateTime(), nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.text("now()"), nullable=False),
        sa.Column("last_used_at", sa.DateTime(), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "purpose", name="uq_user_secrets_user_purpose"),
        sa.CheckConstraint(
            "substr(purpose, 1, 11) = 'mcp_server:' OR substr(purpose, 1, 13) = 'llm_provider:'",
            name="ck_user_secrets_purpose_scope",
        ),
    )
    op.create_index("ix_user_secrets_user_id", "user_secrets", ["user_id"])
    op.create_index("ix_user_secrets_kms_key_version", "user_secrets", ["kms_key_version"])

    op.create_table(
        "user_secret_usage",
        sa.Column("secret_id", sa.String(), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("uses", sa.Integer(), server_default="0", nullable=False),
        sa.ForeignKeyConstraint(["secret_id"], ["user_secrets.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("secret_id", "day", name="pk_user_secret_usage"),
    )
    op.create_index("ix_user_secret_usage_day", "user_secret_usage", ["day"])


def downgrade() -> None:
    op.drop_index("ix_user_secret_usage_day", table_name="user_secret_usage")
    op.drop_table("user_secret_usage")
    op.drop_index("ix_user_secrets_kms_key_version", table_name="user_secrets")
    op.drop_index("ix_user_secrets_user_id", table_name="user_secrets")
    op.drop_table("user_secrets")
