"""The vocabulary of the skill tables: pool kinds, mount tiers and row shapes.

Shared by every table module and by the callers that read their rows, so a
pool kind, a tier or a column list is spelled in exactly one place.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Optional

#: Pool entry kinds. ``GLOBAL`` entries are pointers into the catalogue and
#: deliberately carry no ``skill_files`` rows.
POOL_TYPE_CUSTOM = "custom"
POOL_TYPE_GLOBAL = "global"
#: Added from a remote source; reads resolve into the shared pinned copy.
POOL_TYPE_REMOTE = "remote"

#: Hard ceiling on a page of search results, whatever the caller asks for.
MAX_SEARCH_LIMIT = 50

#: Which mount a namespace addresses. ``ASSIGNED`` is tier ② — what the user
#: switched on for this agent. ``DECLARED`` is tier ① for a *user-authored*
#: agent — the skill set its spec names. A platform agent's tier ① is bundled in
#: its image folder and never reaches this store.
TIER_ASSIGNED = "assigned"
TIER_DECLARED = "declared"

#: The entry file every skill must have, and the only file discovery reads.
SKILL_ENTRY_FILE = "SKILL.md"

_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)

# The two column lists below are interpolated into SQL text. They are module
# constants and never carry input; every value still goes in as a bound parameter.
POOL_COLUMNS = (
    "skill_name, type, category, description, origin, created_by_agent, added_at, "
    "source_id, source_ref, source_commit, licence"
)

CATALOGUE_COLUMNS = (
    "source_id, skill_id, name, description, category, licence, risk, source_ref, "
    "entry_path, meta_sha, content_ref, artifact_url, artifact_type, refusal, withdrawn_at"
)


@dataclass(frozen=True)
class CatalogueEntry:
    """One row of ``skill_catalogue`` as the sync writes it.

    ``refusal`` is ``None`` for a skill that passed every gate; otherwise the
    short reason it was refused, and the row is invisible to search and Add.
    """

    skill_id: str
    name: str
    description: str = ""
    category: str = ""
    licence: Optional[str] = None
    risk: Optional[str] = None
    source_ref: str = ""
    entry_path: str = ""
    meta_sha: str = ""
    content_ref: str = ""
    artifact_url: Optional[str] = None
    artifact_type: Optional[str] = None
    refusal: Optional[str] = None


def pool_row(row: Any) -> dict[str, Any]:
    """One ``skill_pool`` row as the shape the registry speaks.

    Rows arrive as mappings, not tuples: the pool this store borrows is built
    with ``row_factory=dict_row`` because the checkpointer requires it. The
    plan-30 columns are read with ``.get`` so a row from before they existed
    reads as a plain custom/global entry.
    """
    return {
        "name": row["skill_name"],
        "type": row["type"],
        "category": row["category"],
        "description": row["description"],
        "origin": row["origin"],
        "created_by_agent": row["created_by_agent"],
        "added_at": _utc(row["added_at"]),
        "source_id": row.get("source_id"),
        "source_ref": row.get("source_ref"),
        "source_commit": row.get("source_commit"),
        "licence": row.get("licence"),
    }


def catalogue_row(row: Any) -> dict[str, Any]:
    """One ``skill_catalogue`` row as a plain dict."""
    return {key: row.get(key) for key in CATALOGUE_COLUMNS.split(", ")}


def _utc(value: Any) -> datetime:
    """Normalise a DB timestamp to an aware UTC datetime."""
    if not isinstance(value, datetime):
        return _EPOCH
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
