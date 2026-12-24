from __future__ import annotations

import logging
import time
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator

from sqlalchemy.ext.asyncio import AsyncSession

from core.logging.events import EventLogger, log_event


def elapsed_ms(started_at: float) -> float:
    return round((time.perf_counter() - started_at) * 1000, 2)


class LoggedOperation:
    def __init__(self, fields: dict[str, Any]) -> None:
        self._fields = fields

    def add(self, **extra: Any) -> None:
        for key, value in extra.items():
            if value is not None:
                self._fields[key] = value

    def snapshot(self) -> dict[str, Any]:
        return dict(self._fields)


@asynccontextmanager
async def logged_db_operation(
    *,
    logger: logging.Logger | EventLogger,
    db: AsyncSession | None,
    failure_event: str,
    failure_message: str,
    **fields: Any,
) -> AsyncIterator[LoggedOperation]:
    """Run a database step: a failure rolls back, is logged with its duration, and is re-raised.

    ``fields`` (and whatever the step ``add``s) go on the failure line; the
    caller logs its own success.
    """
    started_at = time.perf_counter()
    operation = LoggedOperation({key: value for key, value in fields.items() if value is not None})

    try:
        yield operation
    except Exception as exc:
        if db is not None:
            await db.rollback()

        payload = operation.snapshot()
        payload["duration_ms"] = elapsed_ms(started_at)
        payload["error"] = str(exc)
        log_event(logger, logging.ERROR, failure_event, failure_message, exc_info=True, **payload)
        raise
