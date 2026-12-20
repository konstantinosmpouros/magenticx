"""What the Skills tab reads from the catalogue: one row, one manifest, the search.

Only admitted, live rows of allowlisted sources are ever searched; a refused or
withdrawn row is still readable by id, so a caller can say why it cannot be
added. The query terms are sanitised here (:func:`catalogue_query_terms`)
before they reach ``to_tsquery``. Part of
:class:`harness.skill_registry.store.SkillStore`.
"""
from __future__ import annotations

import re
from typing import Any, Optional

from harness.skill_registry.sections import section_filter
from harness.skill_registry.tables.rows import CATALOGUE_COLUMNS, MAX_SEARCH_LIMIT, catalogue_row


class CatalogueSearchMixin:
    """The read side of the catalogue, over the store's connection pool (``self._pool``)."""

    # -- catalogue: read side -----------------------------------------------
    async def get_catalogue_entry(self, source_id: str, skill_id: str) -> Optional[dict[str, Any]]:
        """One catalogue row, whatever its state — the caller checks refusal/withdrawal."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                f"SELECT {CATALOGUE_COLUMNS} FROM skill_catalogue "  # nosec B608
                "WHERE source_id = %s AND skill_id = %s",
                (source_id, skill_id),
            )
            row = await cur.fetchone()
        return None if row is None else catalogue_row(row)

    async def get_manifest(self, source_id: str, skill_id: str) -> list[tuple[str, str, int]]:
        """``(path, blob_sha, size)`` for every file of one remote skill."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT path, blob_sha, size FROM remote_skill_manifest "
                "WHERE source_id = %s AND skill_id = %s ORDER BY path",
                (source_id, skill_id),
            )
            rows = await cur.fetchall()
        return [(row["path"], row["blob_sha"], int(row["size"])) for row in rows]

    async def search_catalogue(
        self,
        terms: list[str],
        *,
        source_ids: list[str],
        section: str | None = None,
        limit: int = 10,
        offset: int = 0,
    ) -> tuple[list[dict[str, Any]], int]:
        """Rank admitted, live catalogue rows against ``terms``; ``(rows, total)``.

        Each term is a prefix match (``react:*``), so results appear while the
        user is still typing, and terms are OR-ed: ``ts_rank_cd`` already puts a
        row matching more of them first. An exact folder-id hit is pinned to the
        top. With no terms it is an alphabetical browse.

        ``terms`` must already be sanitised by :func:`catalogue_query_terms` —
        it is what keeps the tsquery syntactically valid; the value still goes
        in as a bound parameter, never into the SQL text. ``source_ids`` is the
        allowlist to search within, so rows a removed source left behind are
        never returned. ``section`` (one of :data:`sections.SECTION_IDS`)
        narrows to that Skills-tab section, by the same rule as
        :func:`sections.section_of`.
        """
        limit = max(1, min(limit, MAX_SEARCH_LIMIT))
        offset = max(0, offset)
        params: dict[str, Any] = {"sources": source_ids, "limit": limit, "offset": offset}
        live = (
            "c.refusal IS NULL AND c.withdrawn_at IS NULL "
            "AND c.source_id = ANY(%(sources)s)"
        )
        if section is not None:
            live += " AND " + section_filter(section, params)
        if terms:
            params["tsq"] = " | ".join(f"{term}:*" for term in terms)
            params["exact"] = "-".join(terms)
            sql = (
                f"SELECT {CATALOGUE_COLUMNS}, count(*) OVER () AS total "  # nosec B608
                "FROM skill_catalogue c, to_tsquery('english', %(tsq)s) q "
                f"WHERE {live} AND c.search @@ q "
                "ORDER BY (c.skill_id = %(exact)s) DESC, ts_rank_cd(c.search, q) DESC, c.skill_id "
                "LIMIT %(limit)s OFFSET %(offset)s"
            )
        else:
            sql = (
                f"SELECT {CATALOGUE_COLUMNS}, count(*) OVER () AS total "  # nosec B608
                f"FROM skill_catalogue c WHERE {live} "
                "ORDER BY c.skill_id, c.source_id LIMIT %(limit)s OFFSET %(offset)s"
            )
        async with self._pool.connection() as conn:
            cur = await conn.execute(sql, params)
            rows = await cur.fetchall()
        total = int(rows[0]["total"]) if rows else 0
        return [catalogue_row(row) for row in rows], total


_TERM_RE = re.compile(r"[a-z0-9]+")
_MAX_QUERY_TERMS = 8


def catalogue_query_terms(query: str) -> list[str]:
    """Reduce a free-text query to safe tsquery terms.

    Lowercase ASCII alphanumerics only, 2-32 characters, at most eight. That is
    what makes ``term:*`` always a valid tsquery fragment: no operator, quote or
    backslash can survive, so a typed ``&`` or ``'`` cannot turn the search into
    a syntax error (it is a bound parameter either way — this is about the
    query parsing, not injection).
    """
    terms: list[str] = []
    for term in _TERM_RE.findall((query or "").lower()):
        if 2 <= len(term) <= 32 and term not in terms:
            terms.append(term)
        if len(terms) == _MAX_QUERY_TERMS:
            break
    return terms
