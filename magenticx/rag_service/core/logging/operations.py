"""Timing for log events."""
import time


def elapsed_ms(started_at: float) -> float:
    """Milliseconds since ``started_at`` (a ``time.perf_counter()`` reading)."""
    return round((time.perf_counter() - started_at) * 1000, 2)
