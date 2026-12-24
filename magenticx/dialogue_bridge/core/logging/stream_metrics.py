from __future__ import annotations

import time

from core.logging.operations import elapsed_ms


class StreamMetrics:
    """Counts what one streamed response sent, for the log line written at its end."""

    def __init__(self) -> None:
        self._started_at = time.perf_counter()
        self.chunk_count = 0
        self.bytes_forwarded = 0
        self.first_byte_latency_ms: float | None = None

    def track(self, chunk: bytes) -> bytes:
        """Count ``chunk`` and hand it back, so a generator can yield it."""
        if self.first_byte_latency_ms is None:
            self.first_byte_latency_ms = elapsed_ms(self._started_at)
        self.chunk_count += 1
        self.bytes_forwarded += len(chunk)
        return chunk

    def duration_ms(self) -> float:
        return elapsed_ms(self._started_at)
