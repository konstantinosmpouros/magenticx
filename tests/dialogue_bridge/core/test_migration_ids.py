"""Every alembic revision id must fit the column alembic stores it in.

``alembic_version.version_num`` is ``varchar(32)``. A longer id passes every
unit test — the migration's own DDL runs fine — and fails only on the last
statement of a real upgrade, when alembic stamps the new id. Postgres rolls the
whole migration back, so the bridge crash-loops on boot. That is exactly what
``0027_user_preferences_improve_model`` (35 characters) did locally.

The check is static: it reads the files, so it needs no database.
"""
from __future__ import annotations

import re
from pathlib import Path

VERSIONS = Path(__file__).resolve().parents[3] / "magenticx" / "dialogue_bridge" / "core" / "database" / "migrations" / "versions"
_REVISION = re.compile(r'^revision(?:\s*:\s*str)?\s*=\s*["\']([^"\']+)["\']', re.M)
ALEMBIC_VERSION_NUM_LENGTH = 32


def test_every_revision_id_fits_alembic_version_num():
    files = sorted(VERSIONS.glob("*.py"))
    assert files, f"no migrations found under {VERSIONS}"
    too_long = {}
    for path in files:
        match = _REVISION.search(path.read_text(encoding="utf-8"))
        assert match, f"{path.name} declares no revision id"
        if len(match.group(1)) > ALEMBIC_VERSION_NUM_LENGTH:
            too_long[path.name] = len(match.group(1))
    assert too_long == {}, f"revision ids longer than {ALEMBIC_VERSION_NUM_LENGTH} chars: {too_long}"


_DOWN_REVISION = re.compile(r'^down_revision[^=]*=\s*(?:["\']([^"\']+)["\']|None)', re.M)


def test_the_migrations_form_one_unbroken_chain():
    """One head, and walking down from it reaches every revision.

    Two branches that each add a migration on the same parent leave two heads
    (``alembic upgrade head`` then refuses to run), and a migration whose parent
    is misspelt is never applied. Both are caught here without a database.
    """
    revisions: dict[str, str | None] = {}
    for path in VERSIONS.glob("*.py"):
        text = path.read_text(encoding="utf-8")
        down = _DOWN_REVISION.search(text)
        revisions[_REVISION.search(text).group(1)] = down.group(1) if down else None
    parents = {down for down in revisions.values() if down}
    heads = [rev for rev in revisions if rev not in parents]
    assert len(heads) == 1, f"the migration chain forks: {heads}"
    chain, current = [], heads[0]
    while current:
        assert current in revisions, f"{chain[-1]} names a parent that does not exist: {current}"
        chain.append(current)
        current = revisions[current]
    assert sorted(chain) == sorted(revisions), f"revisions off the chain: {set(revisions) - set(chain)}"
