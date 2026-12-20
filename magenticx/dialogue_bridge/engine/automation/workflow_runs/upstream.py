"""The agents-service side of a leg: its inputs and the streamed read of ``/runs/stream``.

:func:`leg_inputs` opens the owner's provider keys and resolves the agent
steps for one leg; :func:`_read_stream` is the reader half of the leg, which
hands every SSE event (or the failure) to the writer through a queue.
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Any

import httpx
from fastapi import status

from core.database import SessionLocal
from core.http.peers import peer_client
from core.logging import get_logger
from core.security.internal_trust import internal_service_headers
from core.settings import settings
from engine.account.providers import access as provider_access
from engine.account.providers import delivery as provider_delivery
from engine.account.providers import lifecycle as provider_lifecycle
from engine.agents import model_availability
from engine.automation import workflow_header_secrets
from engine.automation.workflow_agents import resolve_agent_steps
from engine.automation.workflows import (
    get_test_snapshot,
    get_workflow_version,
    workflows_base_url,
)
from utils.sse import parse_sse_bytes

logger = get_logger(__name__)


_EOF = object()

@dataclass
class _UpstreamFailure:
    """The reader's error, handed to the writer through the queue."""
    exc: BaseException


def _upstream_failure_message(exc: BaseException) -> str:
    """A user-facing reason; never the upstream body or a stack trace."""
    if isinstance(exc, httpx.HTTPStatusError):
        return f"The workflow engine refused the run (HTTP {exc.response.status_code})."
    if isinstance(exc, httpx.RequestError):
        return "The workflow engine could not be reached."
    return "The workflow stream failed."


@dataclass(frozen=True)
class LegInputs:
    """What one leg sends besides the run row: provider headers and agent steps."""
    headers: dict[str, str] = field(default_factory=dict)
    agent_steps: dict[str, dict[str, Any]] = field(default_factory=dict)


async def leg_inputs(
    user_id: str, workflow_id: str, version_no: int | None, run_id: str, *, snapshot_id: str | None = None
) -> LegInputs:
    """The provider headers and the resolved agent steps for one leg (plan 47, plan 50 R9).

    The spec is the **pinned** version (the one that runs) — or, for a test
    run, its draft snapshot — read again for every leg, a resume included.
    Its ``agent`` steps are resolved for the owner (an agent they can no
    longer use is left out: its step fails closed). The providers are those
    of its LLM nodes and of the agents' effective models, their keys opened
    from the run's owner at send time, each checked active. A workflow that
    needs no model sends no key. Its ``fetch`` steps' secret header values
    (plan 50 §9) are opened the same way, for this leg only
    (:func:`workflow_header_secrets.leg_header`).
    """
    if snapshot_id is not None:
        spec = (await get_test_snapshot(user_id, workflow_id, snapshot_id)).spec
    else:
        spec = (await get_workflow_version(user_id, workflow_id, version_no)).spec
    async with SessionLocal() as db:
        agents = await resolve_agent_steps(db, user_id, spec)
    specs = list(dict.fromkeys([*model_availability.workflow_specs(spec), *agents.specs]))
    needed = model_availability.specs_providers(specs)
    headers: dict[str, str] = {}
    if needed:
        headers.update(await provider_delivery.provider_headers(user_id, needed, run_id=run_id, kind="workflow_run", specs=specs))
    headers.update(await workflow_header_secrets.leg_header(user_id, workflow_id, spec, run_id))
    return LegInputs(headers=headers, agent_steps=agents.targets)


async def leg_provider_headers(
    user_id: str, workflow_id: str, version_no: int | None, run_id: str, *, snapshot_id: str | None = None
) -> dict[str, str]:
    """The provider headers for one leg of a workflow run (:func:`leg_inputs`), or ``{}``."""
    return (await leg_inputs(user_id, workflow_id, version_no, run_id, snapshot_id=snapshot_id)).headers


async def _read_stream(
    body: dict[str, Any], user_id: str, queue: asyncio.Queue[Any], provider_headers: dict[str, str] | None = None
) -> None:
    """The reader half of a leg: SSE from the agents service → the queue.

    Ends with ``_EOF``, or with an ``_UpstreamFailure`` carrying the error; the
    writer decides what either means for the run. ``provider_headers`` (the
    user's keys) ride this request's headers only, never the body or a row.
    """
    url = f"{workflows_base_url()}/runs/stream"
    headers = internal_service_headers(None, user_id=user_id)
    headers["Accept"] = "text/event-stream"
    headers.update(provider_headers or {})
    http = settings.http
    # The read timeout is the watchdog's idle timeout, not the chat's: a node
    # may legitimately go quiet for a while (a long model call), and the two
    # should agree on when "quiet" becomes "dead".
    timeout = httpx.Timeout(
        connect=http.inference_connect_seconds,
        read=float(settings.workflows.stream_idle_timeout_seconds),
        write=http.inference_write_seconds,
        pool=http.inference_pool_seconds,
    )
    try:
        async with peer_client(timeout) as client, client.stream("POST", url, json=body, headers=headers) as response:
            if response.status_code == status.HTTP_401_UNAUTHORIZED:
                await response.aread()
                await provider_lifecycle.broken_from_response(user_id, response, source="workflow_run")
            response.raise_for_status()
            buffer = ""
            async for chunk in response.aiter_bytes():
                buffer, events = parse_sse_bytes(buffer, chunk)
                for event in events:
                    if event.get("code") == provider_access.CODE_INVALID and isinstance(event.get("provider"), str):
                        # An LLM node's provider refused the key: broken (plan 47).
                        await provider_lifecycle.mark_broken(user_id, event["provider"], source="workflow_run")
                    await queue.put(event)
        await queue.put(_EOF)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.warning("workflow_run_upstream_failed", "Workflow run stream from the agents service failed",
                       run_id=body.get("run_id"), error_type=type(exc).__name__)
        await queue.put(_UpstreamFailure(exc))

