"""The "Get started" checklist: ``user_preferences.onboarding``, read and patched.

One JSON document per user, ``{"lessons": {id: "done" | "skipped"}, "hidden":
bool}``, on the preferences row but outside the full-replace preferences
payload (``engine/account/preferences.py`` never touches it).

* **Read** — fail-closed and lenient: no row, or a document that is not an
  object, reads as the defaults (no lesson met, card shown); an unknown lesson
  id or state is dropped on its own, a non-bool ``hidden`` reads false. A stale
  or hand-edited row is served cleanly instead of failing the strict response.
* **Patch** — lessons merged key by key over what is stored; ``done`` is never
  downgraded (a later ``skipped`` for it is ignored), ``skipped`` → ``done`` is
  allowed; ``hidden`` set when sent. The row is locked for the read-modify-write
  so two quick PATCHes (two lessons finished back to back) cannot lose one.

The caller owns the transaction: ``apply_onboarding_patch`` stages, the route
commits.
"""
from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import UserPreferencesTable
from core.database.engine import gen_uuid
from schema import ONBOARDING_LESSON_IDS, ONBOARDING_LESSON_STATES, OnboardingPatch, OnboardingState


def read_stored(document: Any) -> OnboardingState:
    """A stored onboarding document, read through the model: bad parts dropped, defaults filled."""
    if not isinstance(document, dict):
        return OnboardingState()
    raw_lessons = document.get("lessons")
    lessons = {
        lesson: state
        for lesson, state in (raw_lessons.items() if isinstance(raw_lessons, dict) else ())
        if lesson in ONBOARDING_LESSON_IDS and state in ONBOARDING_LESSON_STATES
    }
    return OnboardingState(lessons=lessons, hidden=document.get("hidden") is True)


def merge_patch(current: OnboardingState, patch: OnboardingPatch) -> OnboardingState:
    """``patch`` over ``current``: lessons key by key (``done`` stays ``done``), ``hidden`` when sent."""
    lessons = dict(current.lessons)
    for lesson, state in (patch.lessons or {}).items():
        if lessons.get(lesson) == "done":
            continue  # "done" is never downgraded to "skipped"
        lessons[lesson] = state
    # Keep the card's order, so the stored document reads the same way every time.
    ordered = {lesson: lessons[lesson] for lesson in ONBOARDING_LESSON_IDS if lesson in lessons}
    hidden = current.hidden if patch.hidden is None else patch.hidden
    return OnboardingState(lessons=ordered, hidden=hidden)


async def load_onboarding(db: AsyncSession, user_id: str) -> OnboardingState:
    """The user's checklist — the defaults when they have no preferences row. Writes nothing."""
    stored = (await db.execute(
        select(UserPreferencesTable.onboarding).where(UserPreferencesTable.user_id == user_id)
    )).scalar_one_or_none()
    return read_stored(stored)


async def _ensure_row(db: AsyncSession, user_id: str) -> None:
    """Make sure the user has a preferences row (every other column at its default).

    ``ON CONFLICT DO NOTHING`` on the unique ``user_id``: two first PATCHes
    racing both succeed, and both then lock the one row.
    """
    dialect_insert = postgres_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    await db.execute(
        dialect_insert(UserPreferencesTable)
        .values(id=gen_uuid(), user_id=user_id)
        .on_conflict_do_nothing(index_elements=["user_id"])
    )


async def apply_onboarding_patch(db: AsyncSession, user_id: str, patch: OnboardingPatch) -> OnboardingState:
    """Merge ``patch`` into the user's checklist under a row lock; stage it and return the result.

    Creates the preferences row when the user has none. Not committed — the
    route commits.
    """
    await _ensure_row(db, user_id)
    row: UserPreferencesTable = (await db.execute(
        select(UserPreferencesTable).where(UserPreferencesTable.user_id == user_id).with_for_update()
    )).scalar_one()
    merged = merge_patch(read_stored(row.onboarding), patch)
    # A new dict, assigned: SQLAlchemy does not see a JSON value changed in place.
    row.onboarding = merged.model_dump(mode="json")
    await db.flush()
    return merged


__all__ = ["apply_onboarding_patch", "load_onboarding", "merge_patch", "read_stored"]
