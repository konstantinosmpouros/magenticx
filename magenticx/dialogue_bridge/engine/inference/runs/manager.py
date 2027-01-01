"""The run manager: one asyncio task per live run that streams from the agents
service, publishes frames to the event log, handles resume and cancel, and
finishes the run.

What a run sends lives in :mod:`engine.inference.runs.run_request`; the HTTP
legs to the agents service in :mod:`engine.inference.runs.legs`.
"""

import asyncio
import time
from collections.abc import Awaitable, Callable
from copy import deepcopy
from typing import Any
from fastapi import HTTPException
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
# A module object: telling of a schedule's row asks this module which runs wait, so a
# ``from`` import would be circular.
import engine.conversations.live_rows as live_rows
from core.database import (
    ConversationTable,
    MessageTable,
    SessionLocal,
)
from core.settings import settings
from engine.account.providers import access as provider_access
from engine.agents import model_availability
from core.logging import get_logger
from engine.agents.service_urls import build_agent_resume_url, build_agent_stream_url
from engine.agents.catalog import get_agent_by_id
from engine.agents.command_agents import pause_limit_seconds
from engine.inference.event_log import event_log
from engine.inference.hitl import (
    HitlDecisionQueue,
    ResumeOutcome,
    StaleDecisions,
)
from engine.agents.trial_drafts import trial_drafts
from utils.validators import load_conversation_full
from engine.inference.runs.state import ACTIVE_RUN_STATUSES, _now
from engine.inference.runs.runtime import InferenceRunRuntime
from engine.inference.runs.decisions import (
    hitl_resolved_value,
    overall_hitl_decision,
)
from engine.inference.runs.legs import RunLegs
from engine.inference.runs.payloads import (
    _load_run,
    build_run_event_payload,
    build_run_out_from_message,
)
from engine.inference.runs.finish import (
    _mark_run_cancelled,
    _mark_run_completed,
    _mark_run_failed,
    _run_finished,
)
from engine.notifications.produce import no_longer_waiting, notify_run_waiting
from engine.inference.runs.run_request import build_request_config, plan_run_history

logger = get_logger(__name__)


async def _note_for_the_phone(run_id: str, write: Callable[[AsyncSession], Awaitable[None]]) -> None:
    """Write what the phone should be told of a paused run. An extra: a failure is logged and the run goes on."""
    try:
        async with SessionLocal() as db:
            await write(db)
            await db.commit()
    except (SQLAlchemyError, OSError):
        logger.error("run_notification_failed", "Could not note a paused run for the phone", run_id=run_id,
                     exc_info=True)


class InferenceRunManager(RunLegs):
    """Owns every live run of this process: its task, cancel and resume signals, and live state."""

    def __init__(self) -> None:
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._cancel_events: dict[str, asyncio.Event] = {}
        # Live run state exposed to stream subscribers: a late subscriber
        # gets one synthesized snapshot frame built from the in-process
        # runtime (full coalesced event log) instead of replaying the Redis
        # stream from 0, which makes MAXLEN trimming irrelevant.
        self._runtimes: dict[str, InferenceRunRuntime] = {}
        self._run_metas: dict[str, dict[str, Any]] = {}
        # HITL resume signalling: a per-run event flipped by the bridge /resume
        # route, plus the run's decisions queued per interrupt (never one shared
        # slot — parallel approvals answered together used to overwrite each
        # other). _run takes them from the queue and _do_resume forwards them to
        # the agents-service /resume endpoint. Both live exactly as long as the
        # run's task: the done callback drops them however the run ends.
        self._resume_events: dict[str, asyncio.Event] = {}
        self._resume_queues: dict[str, HitlDecisionQueue] = {}
        # The providers each live run's agent tree needs (plan 47) — ids only,
        # never keys: the keys are opened again for every leg, from the run's
        # owner, and live only in that leg's request headers.
        self._run_providers: dict[str, tuple[str, ...]] = {}
        # The models of each run's slots: a custom server's facts are sent for these only.
        self._run_specs: dict[str, tuple[str, ...]] = {}

    def launch(self, run_id: str) -> None:
        if run_id in self._tasks and not self._tasks[run_id].done():
            return
        cancel_event = asyncio.Event()
        self._cancel_events[run_id] = cancel_event
        self._resume_events[run_id] = asyncio.Event()
        self._resume_queues[run_id] = HitlDecisionQueue()
        task = asyncio.create_task(self._run(run_id, cancel_event))
        self._tasks[run_id] = task
        task.add_done_callback(lambda _: (
            self._tasks.pop(run_id, None),
            self._cancel_events.pop(run_id, None),
            self._runtimes.pop(run_id, None),
            self._run_metas.pop(run_id, None),
            self._resume_events.pop(run_id, None),
            self._resume_queues.pop(run_id, None),
            self._run_providers.pop(run_id, None),
            self._run_specs.pop(run_id, None),
        ))

    def request_cancel(self, run_id: str) -> bool:
        event = self._cancel_events.get(run_id)
        if event:
            event.set()
            return True
        return False

    def request_resume(self, run_id: str, payload: dict[str, Any]) -> ResumeOutcome:
        """Queue one HITL decision for a live run and wake its _run task.

        Accepted only for an interrupt the run is paused on right now —
        ``payload["interrupt_id"]``, or the first undecided pending interrupt
        when the client names none. The run need not be idle: while a resume
        leg for one approval is still streaming, the decisions for the other
        pending approvals queue up and go out as soon as that leg ends. Each
        decision is kept under its own interrupt, so none can overwrite
        another.

        Refused (the route answers 409 with ``outcome.detail``): no live run on
        this process, a run not paused on any interrupt, an interrupt that is
        not pending on it, a second *different* decision for the same
        interrupt, or no interrupt left without a decision. The same decision
        sent twice is :attr:`ResumeOutcome.ALREADY_RECEIVED` — accepted, queued
        once.
        """
        event = self._resume_events.get(run_id)
        queue = self._resume_queues.get(run_id)
        runtime = self._runtimes.get(run_id)
        if event is None or queue is None or runtime is None or not self.has_live_task(run_id):
            return ResumeOutcome.NOT_PAUSED
        outcome, _token = queue.offer(payload, runtime.pending_interrupt_ids)
        if outcome is ResumeOutcome.ACCEPTED:
            event.set()
        return outcome

    def offered_chat_allow(self, run_id: str, interrupt_id: str) -> str | None:
        """The key of the tool this approval of a live run offers to allow for the chat, or None."""
        runtime = self._runtimes.get(run_id)
        return runtime.chat_allow_offers.get(interrupt_id) if runtime is not None else None

    def has_live_task(self, run_id: str) -> bool:
        task = self._tasks.get(run_id)
        return bool(task and not task.done())

    def paused_run_ids(self) -> list[str]:
        """The live runs that wait for their user's answer (an approval or a question)."""
        return [run_id for run_id, runtime in self._runtimes.items()
                if runtime.pending_interrupts > 0 and self.has_live_task(run_id)]

    def pending_interrupts(self, run_id: str) -> int:
        """How many answers a live run waits for; 0 for one that goes on or is not in this process."""
        runtime = self._runtimes.get(run_id)
        return runtime.pending_interrupts if runtime is not None and self.has_live_task(run_id) else 0

    def waits(self, run_id: str) -> tuple[float, float]:
        """Seconds a live run has waited for its user: in all, and in the wait it is in now (0: none)."""
        runtime = self._runtimes.get(run_id)
        return runtime.waits() if runtime is not None and self.has_live_task(run_id) else (0.0, 0.0)

    def live_events(self, run_id: str) -> list[dict[str, Any]] | None:
        """The coalesced events of a run going on in this process (read only), or None for any other."""
        runtime = self._runtimes.get(run_id)
        return runtime.raw_events if runtime is not None and self.has_live_task(run_id) else None

    def build_live_snapshot(self, run_id: str) -> dict[str, Any] | None:
        """Synthesize a snapshot frame for an in-flight run from the
        in-process runtime: full coalesced event log + current run meta.

        Returns None when this process doesn't own a live task for the run
        (other replica, or the run already terminated) — callers fall back to
        replaying the Redis stream from the beginning.
        """
        runtime = self._runtimes.get(run_id)
        run_meta = self._run_metas.get(run_id)
        if runtime is None or run_meta is None or not self.has_live_task(run_id):
            return None
        return {
            "type": "snapshot",
            "run": {
                **run_meta,
                "updatedAt": _now().isoformat(),
                "pendingInterrupts": runtime.pending_interrupts,
                "rawEvents": deepcopy(runtime.raw_events),
            },
            "message": None,
            "summary": None,
        }

    async def publish_run_status(self, run: MessageTable, *, user_id: str) -> None:
        """Publish a status-only delta frame (no events) so observers learn
        about lifecycle flips that happen outside the stream loop, e.g. a
        cancel request moving the run to ``cancelling``/``cancelled``.
        """
        frame = {
            "type": "events",
            "events": [],
            "run": build_run_out_from_message(run, user_id=user_id).model_dump(mode="json", by_alias=False),
        }
        await self.publish(run.id, frame)

    async def publish(self, run_id: str, event: dict[str, Any]) -> None:
        """Append the event to the durable per-run Redis Stream.

        Subscribers consume via :func:`stream_run_events` over the SSE
        endpoint, backed by the same stream. Failure to write is logged but
        never raised — losing the wire frame is preferable to crashing the
        inference run.
        """
        try:
            await event_log.append(run_id, event)
        except Exception:
            logger.error(
                "event_log_publish_failed",
                "Failed to append inference event to Redis stream",
                exc_info=True,
                run_id=run_id,
            )

    async def _run(self, run_id: str, cancel_event: asyncio.Event) -> None:
        runtime = InferenceRunRuntime()
        self._runtimes[run_id] = runtime
        try:
            async with SessionLocal() as db:
                run = await _load_run(db, run_id)
                if not run or run.streaming_status not in ACTIVE_RUN_STATUSES:
                    return
                run.streaming_status = "running"
                run.updated_at = _now()
                await db.commit()

            async with SessionLocal() as db:
                run = await _load_run(db, run_id)
                if not run:
                    return
                # The owning user_id is resolved via the conversation row since
                # the assistant message itself doesn't carry user_id directly.
                conv_row = await db.get(ConversationTable, run.conversation_id)
                if not conv_row:
                    return
                user_id = conv_row.user_id
                # Reload with eager-loaded messages for the inference history builder.
                # Ordinary and trial conversations alike: this task serves both.
                conversation = await load_conversation_full(db, user_id, run.conversation_id, trial=None)
                started_at = run.streaming_started_at or run.created_at
                # Capture static run fields once so the stream loop can build
                # lightweight in-memory events without hitting the DB per chunk.
                run_meta: dict[str, Any] = {
                    "id": run.id,
                    "userId": user_id,
                    "conversationId": run.conversation_id,
                    "assistantMessageId": run.id,
                    "parentMessageId": run.parent_message_id,
                    "status": "running",
                    "messagePath": run.streaming_message_path or [],
                    "startedAt": started_at.isoformat(),
                    "updatedAt": started_at.isoformat(),
                    "errorMessage": None,
                    "completedAt": None,
                    "cancelRequestedAt": None,
                }
                self._run_metas[run_id] = run_meta
                # Per-message agent: resolve from the run (the AI message) so a
                # conversation can mix agents. Fall back to the conversation's
                # agent for pre-migration runs whose message has no agent_id.
                # A "Try it" trial (plan 40) runs the draft its start stashed:
                # an existing agent's own row, or a stand-in for a new draft.
                trial_draft = None
                if conversation.is_trial:
                    trial_draft = await trial_drafts.get(run_id)
                    await trial_drafts.delete(run_id)
                    if trial_draft is None:
                        await self._fail_run(run_id, runtime, "The draft for this trial run expired. Send it again.")
                        return
                    agent = (
                        await get_agent_by_id(run.agent_id) if run.agent_id else trial_draft.agent_for(str(user_id))
                    )
                else:
                    agent = await get_agent_by_id(run.agent_id or conversation.agent_id)
                agent_url = build_agent_stream_url(agent)
                resume_url = build_agent_resume_url(agent)
                # How long a pause on the user may last (plan 06: a hidden agent's
                # command sets it); None = as long as it takes.
                pause_limit = await pause_limit_seconds(db, str(user_id), agent)
                # Deep agents have a per-conversation filesystem; LangGraph
                # agents do not, so only deep agents get the input/ path
                # references in serialised attachments.
                is_deep_agent = getattr(agent, "type", "") == "deep agent"

                # Plan 47: the providers of every effective model slot (the
                # agent's defaults + the user's overrides; a trial's own draft)
                # must be active. Checked at start too; checked again here, as
                # a provider may have gone off while the run was queued.
                try:
                    run_models = await model_availability.resolve_run_models(
                        db, str(user_id), agent,
                        definition=trial_draft.definition if trial_draft is not None else None,
                    )
                except provider_access.ProviderAccessError as exc:
                    await self._fail_run(run_id, runtime, exc.message)
                    return
                except HTTPException:
                    await self._fail_run(run_id, runtime, "The agent's models could not be checked. Try again.")
                    return
                self._run_providers[run_id] = run_models.providers
                self._run_specs[run_id] = tuple(spec for spec in run_models.effective.values() if spec)

                # How the agent is fed this turn (delta against the branch's
                # checkpoint, a fork, or the full seed) and the messages sent.
                plan = await plan_run_history(db, run, conversation, is_deep_agent=is_deep_agent)
                thread_id = plan.thread_id
                parent_user_message = plan.parent_user_message
                fork_from = plan.fork_from
                payload_mode = plan.payload_mode
                history = plan.history
                own_interjections = plan.own_interjections
                sent_messages = len(history)
                if own_interjections:
                    # The answer shows them as it would have mid-run: at its start.
                    carried = [
                        event for event in (
                            runtime.apply_event({
                                "type": "CUSTOM",
                                "name": "USER_INTERJECTION",
                                "value": {"text": row.content or ""},
                                "timestamp": int(time.time() * 1000),
                            })
                            for row in own_interjections
                        )
                        if event is not None
                    ]
                    await self._publish_delta(run_id, run_meta, runtime, carried)

                logger.info(
                    "inference_run_started",
                    "Detached inference run started",
                    run_id=run.id,
                    conversation_id=run.conversation_id,
                    thread_id=thread_id,
                    payload_mode=payload_mode,
                    forked=fork_from is not None,
                    sent_messages=sent_messages,
                )
                base_request_config = await build_request_config(
                    db,
                    run=run,
                    conversation=conversation,
                    user_id=user_id,
                    agent=agent,
                    trial_draft=trial_draft,
                    run_models=run_models,
                    parent_user_message=parent_user_message,
                    thread_id=thread_id,
                    fork_from=fork_from,
                )
                request_payload: dict[str, Any] = {
                    "messages": history,
                    "config": base_request_config,
                }
                # A trial sends its draft inline on the stream and on every
                # resume leg; the agents service builds it uncached from that
                # instead of loading (agent_owner_id, slug) from its database.
                resume_extra: dict[str, Any] = {}
                if trial_draft is not None:
                    request_payload["definition"] = trial_draft.definition
                    resume_extra["definition"] = trial_draft.definition

            cancel_waiter = asyncio.create_task(cancel_event.wait())
            # First leg: the initial /stream call. Subsequent legs (if any) come
            # from /resume after each HITL interrupt.
            stream_task: asyncio.Task[str] = asyncio.create_task(
                self._do_stream(run_id, run_meta, runtime, agent_url, request_payload)
            )

            # The decisions of the resume leg in flight, kept until it ends: a
            # stale refusal puts the ones the agent can still take back.
            inflight: list[tuple[str, dict[str, Any]]] = []
            pauses = 0
            try:
                while True:
                    done, _ = await asyncio.wait(
                        {stream_task, cancel_waiter},
                        return_when=asyncio.FIRST_COMPLETED,
                    )

                    # Cancellation wins outright: kill the in-flight HTTP stream
                    # and mark the run cancelled. _do_stream may emit one more
                    # frame after cancellation; that's fine — it's in Redis.
                    if cancel_waiter in done and stream_task not in done:
                        stream_task.cancel()
                        await asyncio.gather(stream_task, return_exceptions=True)
                        await _mark_run_cancelled(run_id, runtime)
                        await self._publish_snapshot(run_id, "terminal")
                        return

                    # Stream leg ended. Surface upstream errors, then decide
                    # whether the run is genuinely terminal, paused on a HITL
                    # interrupt, or implicitly failed.
                    if not stream_task.cancelled():
                        exc = stream_task.exception()
                        if isinstance(exc, StaleDecisions):
                            # Some decisions named interrupts the agent no longer
                            # has: nothing was applied. Void those, queue the rest
                            # again and stay paused — never fail a run that still
                            # has approvals to answer.
                            if not await self._recover_from_stale(run_id, run_meta, runtime, inflight, exc):
                                return
                        elif exc:
                            raise exc
                        elif stream_task.result() == "failed":
                            # _do_stream already marked the run failed via _finish_run.
                            return
                    inflight = []

                    if cancel_event.is_set():
                        await _mark_run_cancelled(run_id, runtime)
                        await self._publish_snapshot(run_id, "terminal")
                        return

                    # No interrupt pending → normal terminal completion.
                    if runtime.pending_interrupts <= 0:
                        await _mark_run_completed(run_id, runtime)
                        await self._publish_snapshot(run_id, "terminal")
                        return

                    # Paused on HITL interrupt(s). Hold the task alive and race
                    # the cancel event against the bridge /resume signal.
                    resume_event = self._resume_events.get(run_id)
                    decision_queue = self._resume_queues.get(run_id)
                    if resume_event is None or decision_queue is None:
                        # Shouldn't happen (launch sets them) — treat as failure.
                        await self._fail_run(run_id, runtime, "Resume signalling not initialised.")
                        return

                    # A pause that came back on an interrupt already answered is
                    # a new question: it takes a new decision.
                    decision_queue.forget_answered(runtime.pending_interrupt_ids)
                    logger.info(
                        "inference_run_awaiting_resume",
                        "Run paused on HITL interrupt; awaiting resume signal",
                        run_id=run_id,
                        pending_interrupts=runtime.pending_interrupts,
                        queued_decisions=len(decision_queue),
                    )

                    # Decisions that arrived while the last leg streamed go out
                    # at once; otherwise wait for the next one. The queue is
                    # checked right after clearing the event, with no await in
                    # between, so a decision can never slip past the wait.
                    batch = settings.inference.batch_hitl_resume
                    ready = decision_queue.take_ready(runtime.pending_interrupt_ids, batch=batch)
                    paused_at = time.monotonic()
                    if not ready:
                        pauses += 1
                        runtime.begin_wait()
                        await _note_for_the_phone(run_id, lambda db: notify_run_waiting(db, run_id, pause=pauses))
                        await live_rows.tell_screens_of_run(run_id, SessionLocal, waiting=True)
                        # That write is an await: a decision may have come during it.
                        ready = decision_queue.take_ready(runtime.pending_interrupt_ids, batch=batch)
                    while not ready:
                        resume_event.clear()
                        resume_waiter = asyncio.create_task(resume_event.wait())
                        # The pause watchdog: the wait ends at the command's pause limit.
                        left = None if pause_limit is None else max(0.0, pause_limit - (time.monotonic() - paused_at))
                        try:
                            done, _ = await asyncio.wait(
                                {resume_waiter, cancel_waiter},
                                timeout=left,
                                return_when=asyncio.FIRST_COMPLETED,
                            )
                        finally:
                            if not resume_waiter.done():
                                resume_waiter.cancel()
                                await asyncio.gather(resume_waiter, return_exceptions=True)

                        if cancel_waiter in done:
                            await _mark_run_cancelled(run_id, runtime)
                            await self._publish_snapshot(run_id, "terminal")
                            return
                        if not done:
                            await self._expire_pause(run_id, run_meta, runtime, pause_limit or 0.0)
                            return
                        ready = decision_queue.take_ready(runtime.pending_interrupt_ids, batch=batch)

                    runtime.end_wait()
                    # Resolve the identities we're now answering and kick off
                    # /resume — one leg for the whole batch.
                    resume_payloads = [payload for _token, payload in ready]
                    markers: list[dict[str, Any]] = []
                    for token, resume_payload in ready:
                        runtime.resolve_interrupt(token)
                        # Persist each resolution in the event log itself so a
                        # reloaded client doesn't re-show an answered approval —
                        # resolution state must survive in the durable log, not
                        # in client memory; the UI also waits for this marker
                        # before it stops offering the approval.
                        marker = runtime.apply_event({
                            "type": "CUSTOM",
                            "name": "BRIDGE_HITL_RESOLVED",
                            "value": hitl_resolved_value(resume_payload, overall_hitl_decision(resume_payload)),
                            "timestamp": int(time.time() * 1000),
                        })
                        if marker is not None:
                            markers.append(marker)
                    await self._publish_delta(run_id, run_meta, runtime, markers)
                    await _note_for_the_phone(run_id, lambda db: no_longer_waiting(db, "run", run_id))
                    await live_rows.tell_screens_of_run(run_id, SessionLocal)
                    logger.info(
                        "inference_run_resume_dispatched",
                        "Dispatching resume to agents service",
                        run_id=run_id,
                        interrupt_id=resume_payloads[0].get("interrupt_id"),
                        interrupt_ids=[p.get("interrupt_id") for p in resume_payloads],
                        decision=resume_payloads[0].get("decision"),
                        batched=len(resume_payloads),
                        still_queued=len(decision_queue),
                    )

                    inflight = list(ready)
                    stream_task = asyncio.create_task(
                        self._do_resume(
                            run_id, run_meta, runtime, resume_url, base_request_config, resume_payloads,
                            **resume_extra,
                        )
                    )
            finally:
                if not cancel_waiter.done():
                    cancel_waiter.cancel()
                    await asyncio.gather(cancel_waiter, return_exceptions=True)
        except asyncio.CancelledError:
            await _mark_run_cancelled(run_id, runtime)
            await self._publish_snapshot(run_id, "terminal")
        except Exception:
            logger.error("inference_run_failed", "Detached inference run failed", exc_info=True, run_id=run_id)
            await self._fail_run(run_id, runtime, "The agent stream ended unexpectedly.")
        finally:
            self._cancel_events.pop(run_id, None)


    async def _publish_delta(
        self,
        run_id: str,
        run_meta: dict[str, Any],
        runtime: InferenceRunRuntime,
        events: list[dict[str, Any]],
    ) -> None:
        """Publish the new seq-stamped events of one upstream chunk.

        Frames are O(chunk), not O(run): the client folds them into its
        timeline incrementally and a late subscriber gets the synthesized
        snapshot frame first, so nothing here needs to be cumulative.
        """
        frame = {
            "type": "events",
            "run": {
                **run_meta,
                "updatedAt": _now().isoformat(),
                "pendingInterrupts": runtime.pending_interrupts,
            },
            "events": events,
        }
        await self.publish(run_id, frame)

    async def _expire_pause(
        self, run_id: str, run_meta: dict[str, Any], runtime: InferenceRunRuntime, seconds: float
    ) -> None:
        """Cancel a run whose pause on the user outlived its command's limit (plan 06 §3.4).

        ``BRIDGE_RUN_EXPIRED`` goes into the answer first, so the card says why
        ("Plan expired — send again") on reload as well as live; the run then
        ends ``cancelled``, which frees its slot and lets the conversation's
        queued message start.
        """
        marker = runtime.apply_event({
            "type": "CUSTOM",
            "name": "BRIDGE_RUN_EXPIRED",
            "value": {"reason": "pause_timeout", "seconds": int(seconds)},
            "timestamp": int(time.time() * 1000),
        })
        if marker is not None:
            await self._publish_delta(run_id, run_meta, runtime, [marker])
        logger.info("inference_run_pause_expired", "A paused run outlived its pause limit and was cancelled",
                    run_id=run_id, seconds=int(seconds), pending_interrupts=runtime.pending_interrupts)
        await _mark_run_cancelled(run_id, runtime)
        await self._publish_snapshot(run_id, "terminal")

    async def _fail_run(self, run_id: str, runtime: InferenceRunRuntime, message: str) -> None:
        """Mark the run failed with ``message`` and publish its terminal snapshot."""
        await _mark_run_failed(run_id, runtime, message)
        await self._publish_snapshot(run_id, "terminal")

    async def _publish_snapshot(self, run_id: str, event_type: str) -> None:
        async with SessionLocal() as db:
            payload = await build_run_event_payload(db, run_id, event_type)
        if payload:
            await self.publish(run_id, payload)
        if event_type == "terminal":
            # Stamp a TTL on the stream so reconnecting clients can still replay
            # for the configured window. After expiry Redis drops the stream and
            # the durable record stays in PostgreSQL.
            try:
                await event_log.mark_terminal(run_id)
            except Exception:
                logger.warning(
                    "event_log_mark_terminal_failed",
                    "Failed to set terminal TTL on Redis stream",
                    exc_info=True,
                    run_id=run_id,
                )
            # The conversation's slot is free and observers have the final
            # state: now its queued message, or a pending wake-up, may start.
            await _run_finished(run_id)


inference_run_manager = InferenceRunManager()
