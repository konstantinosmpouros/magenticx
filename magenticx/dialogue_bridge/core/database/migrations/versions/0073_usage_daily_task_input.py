"""Count background sub-agents' input in usage_daily.detailed_input_tokens

Revision ID: 0073_usage_daily_task_input
Revises: 0072_user_onboarding
Create Date: 2026-12-06

The Usage tab's cache-hit share is ``cached_input_tokens`` divided by
``detailed_input_tokens``. A background sub-agent's spend (plan 41) was booked
into ``usage_daily`` with its input and cached input but not its detailed
input, so an agent with sub-agents could read above 100% (Deep Research 127%).
The booking now adds it; this corrects the rows already written.

On a row where every answer is detailed (``detailed_answers = answers``, which
also covers the days holding only task spend, where both are 0), all of the
row's input belongs to detailed answers or their tasks, so
``detailed_input_tokens`` becomes ``input_tokens``. Rows with older,
undetailed answers predate background sub-agents, hold no task spend, and are
left as they are.

Only a counter is corrected, nothing is deleted. **Safe to re-run**: the
update is idempotent. Downgrade does nothing: the old values were wrong.
"""
from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0073_usage_daily_task_input"
down_revision: str | None = "0072_user_onboarding"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Set detailed input to the whole input on fully detailed days."""
    op.execute(
        "UPDATE usage_daily SET detailed_input_tokens = input_tokens "
        "WHERE detailed_answers = answers AND detailed_input_tokens <> input_tokens"
    )


def downgrade() -> None:
    """Nothing to undo: the corrected counters are the right ones."""
