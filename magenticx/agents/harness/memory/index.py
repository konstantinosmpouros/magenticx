"""The canonical format of one ``AGENTS.md`` index row.

The index is not stored: ``harness.memory.store.build_index`` derives it from the
``agent_memories`` rows on every read.
"""
from __future__ import annotations

MEMORIES_HEADER = "## Memories"


def index_line(name: str, summary: str) -> str:
    """The one canonical index row: ``- **<name>** — <summary>``.

    The bold name at a fixed leading position lets the model find one memory by name.
    """
    return f"- **{name}** — {summary}"


__all__ = ["MEMORIES_HEADER", "index_line"]
