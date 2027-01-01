import asyncio

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import JSONResponse, StreamingResponse

from core.security.internal_trust import require_internal_caller
from core.logging import get_context, get_logger, set_context
from harness.abstractions.user_agents import definition_texts, errors_of
from harness.agui.keepalive import with_keepalive
from harness.async_tasks.notification import normalize_payload_messages
from harness.checkpointer import has_checkpointer_initialized
from harness.models.credentials import ProviderCredentials, key_missing_error, require_provider_credentials
from harness.models.providers import native_search_adapter
from harness.models.slots import parse_model_overrides
from harness.checkpointer.fork import copy_branch_files, seed_thread_from_checkpoint
from harness.filesystem.scratch_backend import resolve_branch_thread_id
from harness.commands import AgentFacts, CommandRefused, apply_command, resolve_invocation
from schema import (
    AgentDefinition,
    AgentResumeRequest,
    CompactRequest,
    CompactResponse,
    CustomAgentWrite,
    McpAccessBundle,
    Request,
    UndoCompactionRequest,
    UndoCompactionResponse,
)
from router.user_agents import invalid_definition_response, validate_agent_payload
from utils import emit_checkpoint_committed, release_checkpoint_unless_paused
from utils.agents import build_trial_definition, resolve_agent_definition
from utils.canvas_turn import CanvasEditRefused, prepare_canvas_turn
from utils.compaction import compact_agent_thread, undo_agent_compaction
from utils.hitl_resume import build_resume_command
from utils.mcp_access import McpAccessInvalid, take_mcp_access
from utils.mcp_sessions import open_mcp_sessions
from utils.page_turn import PageAskRefused, page_ask_note

logger = get_logger(__name__)

router = APIRouter()


async def _run_definition(
    agent_slug: str, context_data: dict, draft: CustomAgentWrite | None
) -> AgentDefinition | JSONResponse:
    """The definition a stream or resume runs: saved, or a trial's draft.

    Without ``draft``, the platform agent or the owner's saved agent, as always.
    With it (plan 40, "Try it"), the draft the bridge sent — validated exactly
    like a save (reserved slugs, the owner's skills, whether MCP is on) and built
    uncached, so it is never served to a normal run. An invalid draft is the
    write routes' structured 422. A trial needs an owner (drafts are always
    user-authored) and must be for the slug in the URL.
    """
    if draft is None:
        definition = await resolve_agent_definition(agent_slug, context_data.get("agent_owner_id"))
        if definition is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unknown agent.")
        return definition
    owner_id = context_data.get("agent_owner_id")
    if not owner_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A trial definition needs the agent's owner.",
        )
    spec, issues = await validate_agent_payload(owner_id, draft.spec, draft.files)
    if spec is None:
        logger.info(
            "agent_trial_invalid",
            "Refused an invalid trial definition",
            agent_slug=agent_slug,
            error_count=len(errors_of(issues)),
        )
        return invalid_definition_response(issues)
    if spec.slug != agent_slug:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The trial definition is for a different agent.",
        )
    return build_trial_definition(owner_id, spec, definition_texts(draft.files))


def _require_run_providers(agent: object, credentials: ProviderCredentials) -> None:
    """428 before anything streams when the agent tree needs a provider this run has no key for.

    The bridge sends only active providers' keys; a model of an inactive one
    is refused here, never run on another provider (plan 47 §3.4).
    """
    required = getattr(agent, "required_providers", None)
    missing = sorted(required() - credentials.providers()) if callable(required) else []
    if missing:
        raise key_missing_error(missing)


def _owner(context_data: object) -> str | None:
    """The run owner's id from the run context: whose warm MCP sessions the run may use."""
    user_id = context_data.get("user_id") if isinstance(context_data, dict) else None
    return str(user_id) if user_id else None


def _run_mcp_access(body_value: object, config: object) -> McpAccessBundle | None:
    """The run's MCP access bundle, taken out of the request before anything
    reads its config (``utils.mcp_access``); 422 without its content when invalid."""
    try:
        return take_mcp_access(body_value, config)
    except McpAccessInvalid as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc


# ------------------------------------------------------------------
# Agent Interaction Endpoint
# ------------------------------------------------------------------
@router.post("/agents/{agent_slug}/stream", status_code=status.HTTP_200_OK, dependencies=[Depends(require_internal_caller)])
async def stream_agent(
    agent_slug: str,
    req: Request,
    credentials: ProviderCredentials = Depends(require_provider_credentials),
):
    """Stream responses from the requested agent template, on the run owner's provider keys."""
    # First: the credentials must never ride into the agent's (checkpointed) context.
    mcp_access = _run_mcp_access(req.mcp_access, req.config)
    context_data = req.config.get("context", {}) if isinstance(req.config, dict) else {}
    run_config = req.config.get("run_config", {}) if isinstance(req.config, dict) else {}
    configurable = run_config.get("configurable", {}) if isinstance(run_config, dict) else {}
    agent_logger = logger.bind(agent_slug=agent_slug)
    set_context(
        agent_slug=agent_slug,
        user_id=context_data.get("user_id"),
        conversation_id=context_data.get("conversation_id"),
        thread_id=configurable.get("thread_id"),
    )
    agent_logger.info(
        "agent_stream_request_received",
        "Agent stream request received",
        input_messages=len(req.messages),
    )
    try:
        # Platform agent, one this user authored in their own workspace
        # (`agent_owner_id` is set by the bridge from the agents table), or a
        # trial's uncommitted draft.
        definition = await _run_definition(agent_slug, context_data, req.definition)
        if isinstance(definition, JSONResponse):
            return definition
        # A slash command (plan 35): checked here even though the bridge checked
        # it — this service never trusts that alone — and applied to this turn's
        # message only.
        try:
            invocation = resolve_invocation(
                context_data.get("command"),
                AgentFacts.for_run(
                    definition.manifest.get("type"), context_data,
                    # A web search server in this run's own bundle, or the run's own model's
                    # provider search (plan 06) — never the client's word, never a message's.
                    web_search=bool(mcp_access and any(server.web_search for server in mcp_access.servers))
                    or native_search_adapter(
                        parse_model_overrides(context_data.get("model_overrides")).get("main")) is not None,
                ),
                # An agent command runs only on the platform agent it names,
                # never on a user's agent that happens to share the slug.
                agent_slug=None if context_data.get("agent_owner_id") else definition.slug,
            )
        except CommandRefused as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
        messages = apply_command(req.messages, invocation) if invocation else req.messages
        branch = resolve_branch_thread_id(context_data, run_config)
        fork_from = req.config.get("fork_from") if isinstance(req.config, dict) else None
        # An edit or a retry starts a branch: its files come from the source
        # branch as they were at the fork point. First, before the canvas note
        # or the build touch the branch's files (a first touch would set it up
        # from the legacy rows instead).
        if isinstance(fork_from, dict) and branch:
            await copy_branch_files(
                user_id=str(context_data.get("user_id") or ""),
                conversation_id=str(context_data.get("conversation_id") or ""),
                source_thread_id=str(fork_from.get("thread_id") or ""),
                target_thread_id=branch,
                messages=fork_from.get("messages") if isinstance(fork_from.get("messages"), list) else None,
            )
        # The canvas (plan 44 4.3): the user's edits since the last turn as a
        # note, and an Ask agent request as this turn's scoped instruction —
        # both into the turn's message only, never the chat. The bridge checked
        # the request; it is validated again here, fail-closed.
        # A message from a live page's ask bar brings a note of its own.
        deep_agent = definition.manifest.get("type") == "deep agent"
        try:
            page_note = await page_ask_note(context_data, deep_agent=deep_agent, branch=branch)
            messages = await prepare_canvas_turn(
                messages, context_data, deep_agent=deep_agent, branch=branch, page_note=page_note,
            )
        except (CanvasEditRefused, PageAskRefused) as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
        # A persisted task-notification row (plan 41) replays as the notification
        # HumanMessage it was, metadata included, so the async sub-agent
        # middleware recognises it and never reports that result twice.
        messages = normalize_payload_messages(messages)
        # Initialise the agent
        agent_logger.info("agent_initialization_started", "Agent initialization started")
        agent = definition.build(config=req.config)
    except HTTPException:
        raise
    except Exception as exc:
        agent_logger.warning(
            "agent_initialization_failed",
            "Failed to initialise the requested agent",
            exc_info=True,
            failure_reason="agent_init_failed",
        )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Failed to initialise the requested agent.",
        ) from exc
    _require_run_providers(agent, credentials)
    agent_logger.info("agent_initialization_completed", "Agent initialization completed", agent_type=type(agent).__name__)
    request_context = get_context()
    stream_thread_id = configurable.get("thread_id") or ""
    # Per-run identity (assistant message id) used for the namespace-binding
    # cache; distinct from the branch-scoped checkpoint thread_id.
    run_id = context_data.get("run_id") or stream_thread_id
    # Edit/retry forks (fork_from, read above): seed this (fresh) branch thread
    # from the parent branch's checkpoint at the fork point before running the
    # delta. Continue/new omit it.

    # Stream agent responses. NOTE: durable threads — a fresh /stream must NOT
    # wipe the checkpoint; resume relies on it persisting across turns.
    async def event_stream():
        try:
            agent_logger.info("agent_stream_started", "Agent stream execution started", context=request_context)
            # MCP is optional: one session per server of the run's bundle;
            # MCP off, or a server down, means a run without those tools,
            # never a failed run.
            async with open_mcp_sessions(
                mcp_access, owner=_owner(context_data), can_ask=context_data.get("interactive", True) is not False
            ) as mcp_tools:
                agent_logger.info("mcp_tools_loaded", "Loaded live MCP tools for agent stream", context=request_context, live_tool_count=len(mcp_tools.entries), mcp_available=mcp_tools.available)
                agent.attach_tools(mcp_tools.tools)
                agent_logger.info("agent_tools_attached", "Agent tools attached for stream", context=request_context, attached_tool_count=len(getattr(agent, "tools_names", [])))
                if isinstance(fork_from, dict) and stream_thread_id:
                    # Build with tools first (deep agents compile against self.tools),
                    # then seed the new thread from the fork-point checkpoint.
                    await agent.ensure_built()
                    await seed_thread_from_checkpoint(
                        graph=agent.compiled,
                        source_thread_id=str(fork_from.get("thread_id") or ""),
                        source_checkpoint_id=fork_from.get("checkpoint_id"),
                        target_thread_id=stream_thread_id,
                        messages=fork_from.get("messages") if isinstance(fork_from.get("messages"), list) else None,
                    )
                async for chunk in agent.astream(payload={"messages": messages}):
                    yield chunk
            committed = await emit_checkpoint_committed(agent, stream_thread_id, agent_logger, request_context)
            if committed is not None:
                yield committed
            agent_logger.info("agent_stream_completed", "Agent stream execution completed", context=request_context)
        except asyncio.CancelledError:
            agent_logger.info("agent_stream_cancelled", "Agent stream execution cancelled", context=request_context)
            return
        except Exception as exc:
            agent_logger.error("agent_stream_failed", "Agent stream execution failed", context=request_context, exc_info=True)
            yield agent._encode_run_error(exc)
        finally:
            try:
                await release_checkpoint_unless_paused(agent, run_id)
            except Exception:
                agent_logger.warning("checkpoint_release_failed", "Failed to release namespace cache after stream", context=request_context, exc_info=True)

    # A keepalive while the agent is silent, so the bridge never times out a working run.
    return StreamingResponse(with_keepalive(event_stream()), media_type="text/event-stream")


# ------------------------------------------------------------------
# Agent HITL Resume Endpoint
# ------------------------------------------------------------------
@router.post("/agents/{agent_slug}/resume", status_code=status.HTTP_200_OK, dependencies=[Depends(require_internal_caller)])
async def resume_agent(
    agent_slug: str,
    req: AgentResumeRequest,
    credentials: ProviderCredentials = Depends(require_provider_credentials),
):
    """Resume a LangGraph run paused on a ``__interrupt__`` HITL event.

    Instantiates a fresh agent bound to the shared durable saver on the run's
    branch thread, reads the paused checkpoint (``aget_state``), builds a
    ``Command(resume=...)`` from the bridge's decision payload, and streams the
    resulting AG-UI events back. Stream framing and error encoding mirror the
    regular ``/stream`` endpoint so the bridge can plumb resume output through
    the same Redis stream + WebSocket observer pipeline. Because the checkpoint
    is durable, this now works even across an agents-service restart.

    Two kinds of pause share it: an approval gate (approve/reject decisions)
    and an ``ask_user`` question panel (``value.answers``, or ``reject`` to
    skip), told apart by the pending interrupt's value. One request answers
    one pending interrupt, or several at once through ``resumes``.
    """
    # First: the credentials must never ride into the agent's (checkpointed) context.
    mcp_access = _run_mcp_access(req.mcp_access, req.config)
    context_data = req.config.get("context", {}) if isinstance(req.config, dict) else {}
    run_config = req.config.get("run_config", {}) if isinstance(req.config, dict) else {}
    configurable = run_config.get("configurable", {}) if isinstance(run_config, dict) else {}
    # The thread the run was using; the cache key for the saved checkpoint.
    effective_thread_id = req.thread_id or configurable.get("thread_id") or ""
    agent_logger = logger.bind(agent_slug=agent_slug)
    set_context(
        agent_slug=agent_slug,
        user_id=context_data.get("user_id"),
        conversation_id=context_data.get("conversation_id"),
        thread_id=effective_thread_id,
    )
    agent_logger.info(
        "agent_resume_request_received",
        "Agent resume request received",
        decision=req.decision,
        has_value=req.value is not None,
        has_reason=bool(req.reason),
        interrupt_id=req.interrupt_id,
        batched=len(req.resumes) if req.resumes else 1,
    )

    if not effective_thread_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="thread_id is required to resume a paused run.",
        )
    if not has_checkpointer_initialized():
        # Saver not wired (startup race) — distinct from "no paused interrupt",
        # which is detected below from the durable checkpoint itself.
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Checkpointer is not ready.",
        )

    # A trial resends its draft on every resume leg; it is rebuilt the same way.
    definition = await _run_definition(agent_slug, context_data, req.definition)
    if isinstance(definition, JSONResponse):
        return definition

    try:
        # Force the thread_id onto the run_config so the agent binds the shared
        # durable saver to the SAME branch thread the original stream used.
        resume_config = dict(req.config)
        run_config_in = dict(resume_config.get("run_config") or {})
        configurable_in = dict(run_config_in.get("configurable") or {})
        configurable_in["thread_id"] = effective_thread_id
        run_config_in["configurable"] = configurable_in
        resume_config["run_config"] = run_config_in
        agent = definition.build(config=resume_config)
    except HTTPException:
        raise
    except Exception as exc:
        agent_logger.warning(
            "agent_resume_initialization_failed",
            "Failed to initialise agent for resume",
            exc_info=True,
            failure_reason="agent_init_failed",
        )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Failed to initialise the requested agent.",
        ) from exc

    _require_run_providers(agent, credentials)
    request_context = get_context()

    # Build the resume payload from what the checkpoint is paused on. An
    # approval gate is LangChain's HumanInTheLoopMiddleware, which expects
    #     {"decisions": [<decision>, <decision>, ...]}
    # with one entry per pending tool call in the SAME order (and raises a
    # ValueError if the count is wrong), so we read it back from the saved
    # checkpoint instead of guessing. An `ask_user` pause takes the answers.
    try:
        # Build the graph bound to the durable saver, then read the saved state
        # (async — AsyncPostgresSaver has no sync get_state) before issuing the
        # resume command. astream() reuses the same built graph.
        await agent.ensure_built()
        snapshot = await agent.compiled.aget_state(agent.run_config)
        pending_interrupts = list(snapshot.interrupts or [])
    except Exception as exc:
        agent_logger.warning(
            "agent_resume_state_load_failed",
            "Failed to load saved state for resume",
            exc_info=True,
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to load the paused checkpoint.",
        ) from exc

    if not pending_interrupts:
        # The cached checkpointer exists but no interrupt is parked on it.
        # This happens if the previous resume already drained the queue or the
        # cache was warmed without ever pausing. Treat as "not paused".
        # Listed like a stale interrupt (with nothing pending), so the bridge
        # can tell "the agent has nothing left to resume" from a lost run.
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "message": "No pending interrupt found on the checkpoint.",
                "stale_interrupt_ids": [
                    str(item.interrupt_id) for item in (req.resumes or [req]) if item.interrupt_id
                ],
                "pending_interrupt_ids": [],
            },
        )

    # The resume stream runs through a fresh normalizer: re-teach it the task
    # calls still awaiting their result, so a background task started once its
    # gated `start_async_task` is approved is announced with what it was asked.
    normalizer = getattr(agent, "agui_normalizer", None)
    values = getattr(snapshot, "values", None)
    if normalizer is not None and isinstance(values, dict):
        normalizer.seed_pending_tasks(values.get("messages"))

    # Each decision targets the interrupt the user clicked, which must be one of
    # the checkpoint's pending interrupts (409 for a stale card). Several
    # pending at once — parallel sub-agents — are answered by id, together
    # (`resumes`) or one at a time; never by position.
    resume_command = build_resume_command(req, pending_interrupts, agent_logger)

    resume_run_id = context_data.get("run_id") or effective_thread_id

    async def event_stream():
        try:
            agent_logger.info("agent_resume_started", "Agent resume execution started", context=request_context)
            async with open_mcp_sessions(
                mcp_access, owner=_owner(context_data), can_ask=context_data.get("interactive", True) is not False
            ) as mcp_tools:
                agent.attach_tools(mcp_tools.tools)
                async for chunk in agent.astream(payload={"messages": []}, command=resume_command):
                    yield chunk
            committed = await emit_checkpoint_committed(agent, effective_thread_id, agent_logger, request_context)
            if committed is not None:
                yield committed
            agent_logger.info("agent_resume_completed", "Agent resume execution completed", context=request_context)
        except asyncio.CancelledError:
            agent_logger.info("agent_resume_cancelled", "Agent resume execution cancelled", context=request_context)
            return
        except Exception as exc:
            agent_logger.error("agent_resume_failed", "Agent resume execution failed", context=request_context, exc_info=True)
            yield agent._encode_run_error(exc)
        finally:
            # Resume drained the interrupt → drop the namespace cache. Resume
            # re-paused on another interrupt → keep it for the next /resume.
            # The durable checkpoint is never deleted here.
            try:
                await release_checkpoint_unless_paused(agent, resume_run_id)
            except Exception:
                agent_logger.warning("checkpoint_release_failed", "Failed to release namespace cache after resume", context=request_context, exc_info=True)

    # A keepalive while the agent is silent, so the bridge never times out a working run.
    return StreamingResponse(with_keepalive(event_stream()), media_type="text/event-stream")


# ------------------------------------------------------------------
# Manual compaction of a branch thread (plan 34)
# ------------------------------------------------------------------
@router.post(
    "/agents/{agent_slug}/compact",
    response_model=CompactResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller), Depends(require_provider_credentials)],
)
async def compact_thread_endpoint(agent_slug: str, req: CompactRequest) -> CompactResponse:
    """Summarize the branch's older messages now, between turns, on the user's key. Called by
    the bridge when the user clicks the composer's context ring; the bridge books
    the summary call's spend and records the compaction on the answer."""
    return await compact_agent_thread(agent_slug, req)


@router.post(
    "/agents/{agent_slug}/compact/undo",
    response_model=UndoCompactionResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller), Depends(require_provider_credentials)],
)
async def undo_compaction_endpoint(agent_slug: str, req: UndoCompactionRequest) -> UndoCompactionResponse:
    """Restore the state from before a manual compaction that is still the head.

    No model is called, but the agent's graph is built to reach its state, and
    a graph's models are built on the user's keys — so the header is needed here too."""
    return await undo_agent_compaction(agent_slug, req)
