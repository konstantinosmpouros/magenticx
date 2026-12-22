"""A size limit for Redis streams, which only know how to count entries.

``XADD … MAXLEN`` bounds how many entries a stream keeps, not how big they are,
and one entry can carry a whole tool result. Redis is small and shared with the
logout list and the rate limits, so a few streams of large entries could push
those out of memory. This turns a byte limit into the ``MAXLEN`` to send.

The agents service keeps its own copy (``harness/async_tasks/stream_budget.py``)
for the task streams it writes.
"""
from __future__ import annotations

from collections import deque


class _Window:
    """The sizes of the entries one stream still holds, oldest first."""

    __slots__ = ("sizes", "total", "over_budget")

    def __init__(self) -> None:
        self.sizes: deque[int] = deque()
        self.total = 0
        self.over_budget = False


class StreamByteBudget:
    """Tracks what this process appended to each stream, per key.

    In memory on purpose: a stream has one writing process for its whole life,
    so asking Redis (``MEMORY USAGE``) on every token would buy nothing.
    """

    def __init__(self) -> None:
        self._windows: dict[str, _Window] = {}

    def admit(self, key: str, size: int, *, max_entries: int, max_bytes: int) -> int:
        """Count a new entry of ``size`` bytes; returns the ``MAXLEN`` for its ``XADD``.

        ``max_entries`` until the stream first passes ``max_bytes``, then the
        number of newest entries that fit. The new entry itself is always kept,
        however large.
        """
        window = self._windows.setdefault(key, _Window())
        window.sizes.append(size)
        window.total += size
        while len(window.sizes) > max_entries:
            window.total -= window.sizes.popleft()
        while window.total > max_bytes and len(window.sizes) > 1:
            window.total -= window.sizes.popleft()
            window.over_budget = True
        # Before that, the count is not trusted as a limit: a stream forgotten
        # at its end and written to once more would be cut down to one entry.
        return len(window.sizes) if window.over_budget else max_entries

    def forget(self, key: str) -> None:
        """Stop tracking a stream that has ended."""
        self._windows.pop(key, None)
