"""Workflow header secrets in the per-user secrets store

Revision ID: 0082_workflow_header_secrets
Revises: 0081_agents_hidden
Create Date: 2026-12-14

Plan 50 R11 (§9, D5): a workflow ``fetch`` step's secret-looking header value
(``Authorization``, ``X-Api-Key`` …) lives in ``user_secrets`` with purpose
``workflow_header:<workflow id>:<step id>:<header key>``, never in the spec.

* ``ck_user_secrets_purpose_scope`` admits the new scope ``workflow_header:``
  beside ``mcp_server:`` and ``llm_provider:``. No row changes: legacy literal
  values are moved by the bridge when a draft is next opened, saved or
  published.

Downgrade deletes the ``workflow_header:`` secrets (their workflows then hold
references that resolve to nothing; their fetch steps fail until the values
are entered again) and restores the two-scope CHECK.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0082_workflow_header_secrets"
down_revision: str | None = "0081_agents_hidden"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_NAME = "ck_user_secrets_purpose_scope"
_TWO_SCOPES = "substr(purpose, 1, 11) = 'mcp_server:' OR substr(purpose, 1, 13) = 'llm_provider:'"
_THREE_SCOPES = _TWO_SCOPES + " OR substr(purpose, 1, 16) = 'workflow_header:'"


def upgrade() -> None:
    """Admit the ``workflow_header:`` scope."""
    op.drop_constraint(_NAME, "user_secrets", type_="check")
    op.create_check_constraint(_NAME, "user_secrets", _THREE_SCOPES)


def downgrade() -> None:
    """Delete the workflow header secrets, then restore the two-scope CHECK."""
    op.execute(sa.text(
        "DELETE FROM user_secret_usage WHERE secret_id IN "
        "(SELECT id FROM user_secrets WHERE substr(purpose, 1, 16) = 'workflow_header:')"
    ))
    op.execute(sa.text("DELETE FROM user_secrets WHERE substr(purpose, 1, 16) = 'workflow_header:'"))
    op.drop_constraint(_NAME, "user_secrets", type_="check")
    op.create_check_constraint(_NAME, "user_secrets", _TWO_SCOPES)
