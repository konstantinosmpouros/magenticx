"""The "Get started" checklist: user_preferences.onboarding, newcomers only

Revision ID: 0072_user_onboarding
Revises: 0071_user_time_zone
Create Date: 2026-12-06

A new user meets a "Get started" card of short lessons (connect a provider,
start a chat, build an agent, …). How each lesson ended and whether the card
is hidden live in one JSONB document per user:

  {"lessons": {"<lesson id>": "done" | "skipped"}, "hidden": false}

The column defaults to ``{}``, which reads as "no lesson met, card shown".
Without a backfill **every person already using mAgenticX would suddenly get
the checklist** on their next visit, as if new. The welcome story and the tour
already run only for brand-new accounts, and the checklist follows them: it is
for people who sign up after it ships. So every user that exists when this
runs is marked

  {"lessons": {}, "hidden": true}

— the card hidden, no lesson claimed. A user with a preferences row gets it on
that row; a user without one gets a row inserted (``id`` =
``gen_random_uuid()::text``, every other column from its server default, so
the settings read exactly as "no row" did). Accounts created after the release
get no row from here and read ``{}``: the card is shown. An existing user who
wants the checklist brings it back from the profile menu → "Get started",
which PATCHes ``hidden: false``.

**Guarded, safe to re-run**: only a document that is not already an object
with keys is overwritten, and a row is inserted only for a user who has none.

Downgrade drops the column; it holds only onboarding progress (which lessons
were done or skipped, and whether the card is hidden), nothing else.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0072_user_onboarding"
down_revision: str | None = "0071_user_time_zone"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

#: What an existing user is given: the card hidden, no lesson claimed.
_SEEN = """'{"lessons": {}, "hidden": true}'::jsonb"""

#: Users with a row: mark them, unless they already carry a non-empty document.
_MARK_EXISTING_ROWS = f"""
UPDATE user_preferences
   SET onboarding = {_SEEN}
 WHERE jsonb_typeof(onboarding) IS DISTINCT FROM 'object'
    OR onboarding = '{{}}'::jsonb
"""

#: Users without a row: give them one, every other column from its default.
_INSERT_MISSING_ROWS = f"""
INSERT INTO user_preferences (id, user_id, onboarding)
SELECT gen_random_uuid()::text, u.id, {_SEEN}
  FROM users u
 WHERE NOT EXISTS (SELECT 1 FROM user_preferences p WHERE p.user_id = u.id)
"""


def upgrade() -> None:
    """Add the column, then mark every existing user as past the checklist."""
    op.add_column(
        "user_preferences",
        sa.Column(
            "onboarding",
            sa.JSON().with_variant(postgresql.JSONB(), "postgresql"),
            nullable=False,
            server_default="{}",
        ),
    )
    op.execute(sa.text(_MARK_EXISTING_ROWS))
    op.execute(sa.text(_INSERT_MISSING_ROWS))


def downgrade() -> None:
    """Drop the column (onboarding progress only)."""
    op.drop_column("user_preferences", "onboarding")
