"""Postgres slow-query logging never writes user data to the logs.

Both composes start ``chat_postgres`` with ``log_min_duration_statement`` so a
slow statement shows up in Loki. Such a log line carries the statement's bind
parameter values unless ``log_parameter_max_length=0`` — and those values are
user data (messages, names, emails). This pins the pair together.

Read as text, like ``test_setup_compose.py`` (no YAML parser in the bridge's env).
"""
from __future__ import annotations

from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
COMPOSES = [
    REPO_ROOT / "magenticx" / "docker-compose.yaml",
    REPO_ROOT / "magenticx" / "docker-compose-denis.yaml",
]


def _command(path: Path) -> str:
    """The ``command:`` line of the ``chat_postgres`` service."""
    lines = path.read_text(encoding="utf-8").replace("\r\n", "\n").splitlines()
    start = next(i for i, line in enumerate(lines) if line.startswith("  chat_postgres:"))
    for line in lines[start + 1:]:
        if line.strip() and not line.startswith("    ") and not line.lstrip().startswith("#"):
            break
        if line.strip().startswith("command:"):
            return line
    raise AssertionError(f"chat_postgres has no command in {path.name}")


@pytest.mark.parametrize("path", COMPOSES, ids=lambda p: p.name)
def test_slow_queries_are_logged_without_their_parameters(path: Path) -> None:
    command = _command(path)
    assert '"log_min_duration_statement=200"' in command
    assert '"log_parameter_max_length=0"' in command
