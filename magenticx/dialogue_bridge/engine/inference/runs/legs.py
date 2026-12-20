"""A run's legs: the streamed HTTP calls a detached run makes to the agents service.

A run's first leg is ``/stream``; every HITL decision batch after it is a
``/resume`` leg. Each leg opens the run owner's provider keys and MCP access
afresh, parses the SSE body into the run's runtime, and publishes the new
events. :class:`RunLegs` holds the leg methods of
:class:`engine.inference.runs.manager.InferenceRunManager`, which inherits it:
the manager owns the run's lifecycle, this module the wire.
"""

import time
from typing import Any

import httpx
from fastapi import HTTPException
from sqlalchemy.exc import SQLAlchemyError

from core.database import SessionLocal
from core.http.peers import peer_client
from core.logging import get_context, get_logger
from core.security.internal_trust import internal_service_headers
from core.settings import settings
from engine.account.providers import access as provider_access
from engine.account.providers import delivery as provider_delivery
from engine.account.providers import lifecycle as provider_lifecycle
from engine.agents.mcp_access import build_bundle
from engine.inference.hitl import (
    EXPIRED_DECISION,
    EXPIRED_REASON,
    HitlDecisionQueue,
    StaleDecisions,
    stale_decisions_from_conflict,
)
from engine.inference.runs.decisions import _agent_resume_item
from engine.inference.runs.finish import _mark_run_completed, _mark_run_failed
from engine.inference.runs.runtime import InferenceRunRuntime
from utils.sse import parse_sse_bytes

logger = get_logger(__name__)


async def _mcp_access_field(run_id: str, run_meta: dict[str, Any]) -> dict[str, Any]:
    """``{"mcp_access": …}`` for one leg's request body, or ``{}`` (plan 46 §2).

    Built from the run owner's registry and secrets for this request only. With
    no bundle (MCP off here, or the registry unreadable) the key is left out and
    the run opens no MCP server; a server whose secret cannot be opened is
    left out of the bundle, never the run.
    """
    user_id = run_meta.get("userId")
    if not user_id:
        return {}
    try:
        async with SessionLocal() as db:
            bundle = await build_bundle(db, str(user_id), run_id=run_id)
    except SQLAlchemyError:
        logger.warning("mcp_access_unavailable", "Could not build the run's MCP access; the run opens no MCP server",
                       run_id=run_id)
        return {}
    return {"mcp_access": bundle.wire()} if bundle is not None else {}


#: What a run says when the user's keys could not be opened for a leg.
_KEYS_UNAVAILABLE = "Your provider keys could not be opened right now. Please try again shortly."


async def _provider_failure(user_id: str, response: httpx.Response) -> str | None:
    """A leg the agents service refused for the user's keys: the run's failure message, or None.

    ``401 provider_key_invalid`` marks that provider broken (plan 47 §3.2);
    ``428 provider_key_missing`` means no key reached it.
    """
    if response.status_code not in (401, 428):
        return None
    await response.aread()
    broken = await provider_lifecycle.broken_from_response(user_id, response, source="run")
    if broken:
        return provider_access.ProviderAccessError(provider_access.CODE_INVALID, [broken]).message
    if response.status_code == 428:
        return provider_access.ProviderAccessError(provider_access.CODE_MISSING).message
    return None


async def _note_run_error(user_id: str, event: dict[str, Any]) -> None:
    """A run error event that says the provider refused the key marks it broken."""
    if event.get("code") != provider_access.CODE_INVALID:
        return
    value = event.get("value") if isinstance(event.get("value"), dict) else {}
    provider_id = event.get("provider") or value.get("provider")
    if isinstance(provider_id, str):
        await provider_lifecycle.mark_broken(user_id, provider_id, source="run")


class RunLegs:
    """The ``/stream`` and ``/resume`` legs of a detached run, and recovery from a stale resume.

    A base of :class:`InferenceRunManager`: it reads the manager's per-run
    state (the providers and model specs of each run, its decision queue) and
    reports through the manager's publish and fail hooks, declared below.
    """

    _run_providers: dict[str, tuple[str, ...]]
    _run_specs: dict[str, tuple[str, ...]]
    _resume_queues: dict[str, HitlDecisionQueue]

    async def _publish_delta(
        self,
        run_id: str,
        run_meta: dict[str, Any],
        runtime: InferenceRunRuntime,
        events: list[dict[str, Any]],
    ) -> None:
        """Publish the new events of one upstream chunk (the manager implements it)."""
        raise NotImplementedError

    async def _fail_run(self, run_id: str, runtime: InferenceRunRuntime, message: str) -> None:
        """Fail the run with ``message`` (the manager implements it)."""
        raise NotImplementedError

    async def _publish_snapshot(self, run_id: str, event_type: str) -> None:
        """Publish the run's snapshot frame (the manager implements it)."""
        raise NotImplementedError

    async def _do_stream(
        self,
        run_id: str,
        run_meta: dict[str, Any],
        runtime: InferenceRunRuntime,
        agent_url: str,
        request_payload: dict[str, Any],
    ) -> str:
        sse_buffer = ""
        timeout = settings.http.inference_timeout
        provider_headers = await self._leg_credentials(run_id, run_meta, runtime)
        if provider_headers is None:
            return "failed"
        # The leg's MCP access bundle rides this one request body only (never
        # request_payload, the run config, Redis or the event log).
        body = {**request_payload, **(await _mcp_access_field(run_id, run_meta))}
        async with peer_client(timeout) as client:
            headers = internal_service_headers(get_context().get("request_id"))
            headers["Accept"] = "text/event-stream"
            # The user's keys ride this one request's headers only (plan 47).
            headers.update(provider_headers)
            async with client.stream("POST", agent_url, json=body, headers=headers) as response:
                refused = await _provider_failure(str(run_meta.get("userId")), response)
                if refused is not None:
                    await self._fail_run(run_id, runtime, refused)
                    return "failed"
                response.raise_for_status()
                async for chunk in response.aiter_bytes():
                    sse_buffer, events = parse_sse_bytes(sse_buffer, chunk)
                    new_events: list[dict[str, Any]] = []
                    for event in events:
                        if event.get("type") == "RUN_ERROR":
                            await _note_run_error(str(run_meta.get("userId")), event)
                            runtime.apply_event(event)
                            await self._fail_run(run_id, runtime, str(event.get("message") or "Agent stream failed."))
                            return "failed"
                        applied = runtime.apply_event(event)
                        if applied is not None:
                            new_events.append(applied)
                    if new_events:
                        await self._publish_delta(run_id, run_meta, runtime, new_events)
        return "completed"

    async def _do_resume(
        self,
        run_id: str,
        run_meta: dict[str, Any],
        runtime: InferenceRunRuntime,
        resume_url: str,
        base_request_config: dict[str, Any],
        resume_payloads: dict[str, Any] | list[dict[str, Any]],
        definition: dict[str, Any] | None = None,
    ) -> str:
        """Resume a paused HITL run via the agents-service /resume endpoint.

        The body shape matches :class:`AgentResumeRequest` on the agents side:
        the first decision in the top-level fields (the one-at-a-time shape)
        and, when several pending interrupts are answered at once, all of them
        under ``resumes`` — the agents service then applies them together as
        ``Command(resume={interrupt_id: value, ...})``. Output framing is
        identical to ``/stream`` so the existing SSE parser, runtime
        accumulator, and Redis publisher all work unchanged.
        """
        payloads = [resume_payloads] if isinstance(resume_payloads, dict) else list(resume_payloads)
        sse_buffer = ""
        thread_id = base_request_config.get("run_config", {}).get("configurable", {}).get("thread_id", "")
        body: dict[str, Any] = {
            "config": base_request_config,
            "thread_id": thread_id,
            **_agent_resume_item(payloads[0]),
        }
        if len(payloads) > 1:
            body["resumes"] = [_agent_resume_item(payload) for payload in payloads]
        if definition is not None:
            # A "Try it" trial (plan 40): the draft rides every leg.
            body["definition"] = definition
        # Built again for every leg, so an OAuth token is fresh after a long pause.
        body.update(await _mcp_access_field(run_id, run_meta))
        # The provider keys too, from the run's owner, checked active again.
        provider_headers = await self._leg_credentials(run_id, run_meta, runtime)
        if provider_headers is None:
            return "failed"
        timeout = settings.http.inference_timeout
        async with peer_client(timeout) as client:
            headers = internal_service_headers(get_context().get("request_id"))
            headers["Accept"] = "text/event-stream"
            headers.update(provider_headers)
            try:
                async with client.stream("POST", resume_url, json=body, headers=headers) as response:
                    refused = await _provider_failure(str(run_meta.get("userId")), response)
                    if refused is not None:
                        await self._fail_run(run_id, runtime, refused)
                        return "failed"
                    if response.status_code == 409:
                        # Stale interrupts (listed) are recoverable; any other
                        # 409 is "no paused checkpoint" and fails the run below.
                        await response.aread()
                        try:
                            stale = stale_decisions_from_conflict(response.json())
                        except ValueError:
                            stale = None
                        if stale is not None:
                            raise stale
                    response.raise_for_status()
                    async for chunk in response.aiter_bytes():
                        sse_buffer, events = parse_sse_bytes(sse_buffer, chunk)
                        new_events: list[dict[str, Any]] = []
                        for event in events:
                            if event.get("type") == "RUN_ERROR":
                                await _note_run_error(str(run_meta.get("userId")), event)
                                runtime.apply_event(event)
                                await self._fail_run(run_id, runtime, str(event.get("message") or "Agent resume failed."))
                                return "failed"
                            applied = runtime.apply_event(event)
                            if applied is not None:
                                new_events.append(applied)
                        if new_events:
                            await self._publish_delta(run_id, run_meta, runtime, new_events)
            except httpx.HTTPStatusError as exc:
                # 409 → no paused checkpoint at all (stale interrupts were
                # raised as StaleDecisions above and never reach this).
                # Anything else upstream → fail the run with the status code in the message.
                status_code = exc.response.status_code if exc.response is not None else None
                detail = "Inference run could not be resumed."
                if status_code == 409:
                    detail = "The agent has no paused checkpoint for this run. Start a new message instead."
                await self._fail_run(run_id, runtime, detail)
                return "failed"
        return "completed"

    async def _leg_credentials(
        self, run_id: str, run_meta: dict[str, Any], runtime: InferenceRunRuntime
    ) -> dict[str, str] | None:
        """This leg's ``X-Provider-Credentials`` from the run's owner, or None after failing the run.

        Opened at send time for every leg (stream, each resume), never from
        client input. A provider that is no longer active fails the leg with
        the reason; the store being unreachable fails it too — never a cached
        or shared key.
        """
        user_id = str(run_meta.get("userId") or "")
        needed = self._run_providers.get(run_id, ())
        try:
            return await provider_delivery.provider_headers(user_id, needed, run_id=run_id, kind="run",
                                                    specs=self._run_specs.get(run_id))
        except provider_access.ProviderAccessError as exc:
            await self._fail_run(run_id, runtime, exc.message)
            return None
        except HTTPException:
            await self._fail_run(run_id, runtime, _KEYS_UNAVAILABLE)
            return None

    async def _recover_from_stale(
        self,
        run_id: str,
        run_meta: dict[str, Any],
        runtime: InferenceRunRuntime,
        inflight: list[tuple[str, dict[str, Any]]],
        stale: StaleDecisions,
    ) -> bool:
        """Recover from a resume the agents service refused over stale interrupts.

        Nothing of that resume was applied. Each decision for an interrupt the
        agent no longer has gets an ``expired`` resolved marker (the UI drops
        its card and says it was not applied); the others go back in the queue
        to be sent again at once. An interrupt the bridge still waits on but the
        agent no longer lists is voided too, so the run never waits on a
        question nobody can answer.

        Returns True when the run stays paused on what is left. When nothing is
        left, the run ends here (False): completed when the agent has nothing
        paused either (its answer is done; there is nothing to resume), failed
        only when the agent waits on approvals this run does not know of.
        """
        queue = self._resume_queues.get(run_id)
        stale_ids = set(stale.stale_ids)
        agent_pending = set(stale.pending_ids)

        def gone(token: str) -> bool:
            if token in stale_ids or not agent_pending:
                # Named stale, or the agent is paused on nothing at all.
                return True
            return not token.startswith("anon-") and token not in agent_pending

        voided: list[str] = []
        restored: list[str] = []
        for token, payload in inflight:
            if gone(token):
                voided.append(token)
            elif queue is not None:
                queue.restore(token, payload)
                restored.append(token)
        for token in list(runtime.pending_interrupt_ids):
            if gone(token):
                runtime.resolve_interrupt(token)
                if queue is not None:
                    queue.discard(token)
                voided.append(token)
        runtime.pending_interrupt_ids = restored + [t for t in runtime.pending_interrupt_ids if t not in restored]

        markers = [
            marker
            for token in dict.fromkeys(voided)
            if (marker := runtime.apply_event({
                "type": "CUSTOM",
                "name": "BRIDGE_HITL_RESOLVED",
                "value": {"interrupt_id": token, "decision": EXPIRED_DECISION, "reason": EXPIRED_REASON, "decisions": None},
                "timestamp": int(time.time() * 1000),
            })) is not None
        ]
        if markers:
            await self._publish_delta(run_id, run_meta, runtime, markers)
        logger.warning(
            "inference_run_resume_stale",
            "Agents service refused stale interrupts; voided them and queued the rest again",
            run_id=run_id,
            stale_interrupt_ids=sorted(stale_ids),
            voided_interrupt_ids=list(dict.fromkeys(voided)),
            requeued_interrupt_ids=restored,
            pending_interrupts=runtime.pending_interrupts,
        )
        if runtime.pending_interrupts > 0:
            return True
        if not agent_pending:
            await _mark_run_completed(run_id, runtime)
        else:
            await _mark_run_failed(
                run_id, runtime, "The agent's pending approvals no longer match this run. Start a new message instead."
            )
        await self._publish_snapshot(run_id, "terminal")
        return False
