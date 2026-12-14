"""Only one module decrypts (plan 46 §4.2 layer 4, §11 "One module decrypts").

``engine/account/user_secrets.py`` is the only code that touches the secrets
table, its ciphertext columns and the KMS key id ``USER_SECRETS_KMS_KEY_ID``.
Every other module — every route, schema and engine module — must go through
it, so no code path loads a ciphertext by accident and no response can carry
one. The agents and rag services hold no reference to the key at all. Static:
it reads the source files, so it needs no database and no app.
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3] / "magenticx"
BRIDGE = ROOT / "dialogue_bridge"
STORE = BRIDGE / "engine" / "account" / "user_secrets.py"
MODELS = BRIDGE / "core" / "database" / "models.py"
DB_PACKAGE = BRIDGE / "core" / "database" / "__init__.py"
MIGRATION = BRIDGE / "core" / "database" / "migrations" / "versions" / "0057_user_secrets.py"
# Its downgrade deletes the workflow_header rows before restoring the two-scope CHECK (no ciphertext read).
SCOPE_MIGRATION = BRIDGE / "core" / "database" / "migrations" / "versions" / "0082_workflow_header_secrets.py"
SETTINGS = BRIDGE / "core" / "settings.py"


def _sources(root: Path) -> dict[Path, str]:
    return {path: path.read_text(encoding="utf-8") for path in root.rglob("*.py") if "__pycache__" not in path.parts}


def _offenders(pattern: str, allowed: set[Path], root: Path = BRIDGE) -> list[str]:
    regex = re.compile(pattern)
    return sorted(str(path.relative_to(ROOT)) for path, text in _sources(root).items()
                  if path not in allowed and regex.search(text))


def test_the_store_exists_where_the_rule_points():
    assert STORE.is_file() and MIGRATION.is_file()
    # The patterns below do match the store itself, so an empty result elsewhere means something.
    store = STORE.read_text(encoding="utf-8")
    for pattern in (r"\bwrapped_dek\b", r"\bvalue_ciphertext\b", r"\bUserSecretTable\b", r"user_secrets\.kms_key_id"):
        assert re.search(pattern, store), pattern


def test_only_the_store_names_the_ciphertext_columns():
    assert _offenders(r"\b(wrapped_dek|value_ciphertext)\b", {STORE, MODELS, MIGRATION}) == []


def test_only_the_store_queries_the_secrets_tables():
    assert _offenders(r"\bUserSecret(Usage)?Table\b", {STORE, MODELS, DB_PACKAGE}) == []
    # Nor in raw SQL text.
    assert _offenders(r"(?i)\b(from|join|into|update|table)\s+\"?user_secret", {MIGRATION, SCOPE_MIGRATION}) == []


def test_only_the_store_reads_the_kms_key_id():
    # The setting is declared in settings.py and read in the store, nowhere else.
    assert _offenders(r"USER_SECRETS_KMS_KEY_ID", {STORE, SETTINGS}) == []
    assert _offenders(r"user_secrets\.kms_key_id", {STORE}) == []


def test_the_other_services_hold_no_reference_to_the_key():
    for service in ("agents", "rag_service"):
        assert _offenders(r"USER_SECRETS_KMS_KEY_ID|DenisUserSecretsKey|user_secret_dek", set(), ROOT / service) == []
