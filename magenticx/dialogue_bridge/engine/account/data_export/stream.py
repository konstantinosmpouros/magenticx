"""The export download: start it, stream the archive, and end it when the client stalls.

See the package docstring for the guarantees: nothing is held whole, the
manifest and the zip directory are written last, and a download that does not
finish hands the cooldown back.
"""
from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncIterator

import anyio
from fastapi import HTTPException, status
from fastapi.responses import StreamingResponse
from sqlalchemy import select

from core.database import (
    ConversationReportTable,
    ConversationShareTable,
    ScheduledTaskRunTable,
    ScheduledTaskTable,
    SessionLocal,
    UserAgentToolPrefTable,
    UserPreferencesTable,
    UserTable,
)
from core.logging import get_logger
from core.settings import settings
from engine.account.data_export.archive import (
    _README,
    _attachment_files,
    _avatar_file,
    _Emitter,
    _json_file,
    _ndjson,
    _problem_pictures,
)
from engine.account.data_export.columns import (
    _PREFERENCES,
    _PROFILE,
    _REPORTS,
    _SHARES,
    _TASK_RUNS,
    _TASKS,
    _TOOL_PREFS,
)
from engine.account.data_export.limits import (
    SLOTS,
    ExportClaim,
    _pace,
    _require_enabled,
    _utcnow,
    claim_export,
    release_claim,
)
from engine.account.data_export.queries import (
    _all_attachments,
    _all_conversation_tasks,
    _all_message_usage,
    _all_messages,
    _all_tool_usage,
    _connector_activity_rows,
    _conversation_group_rows,
    _all_workflow_run_events,
    _by_id,
    _conversation_rows,
    _device_rows,
    _grouped_workflow_rows,
    _mcp_server_rows,
    _model_override_rows,
    _model_server_rows,
    _pages,
    _problem_report_rows,
    _provider_rows,
    _schedule_fire_rows,
    _sign_in_method_rows,
    _single_row,
    _workflow_run_rows,
    _workflow_schedule_rows,
    _workflow_trigger_rows,
)
from engine.account.data_export.tokens import verify_export_token
from engine.account.data_export.upstream import _agents_and_skills, _all_conversation_sources
from engine.account.user_secrets import export_rows as secret_export_rows
from utils.zip_stream import ZipStream

logger = get_logger(__name__)


FORMAT_VERSION = 1

async def start_export_download(user_id: str, token: str) -> StreamingResponse:
    """Check the token, take the cooldown and a slot, and start the stream."""
    _require_enabled()
    include_attachments = verify_export_token(token, user_id)
    if include_attachments is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN,
                            detail="This download link is invalid or has expired.")
    claim = await claim_export(user_id)
    if claim is None:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                            detail="You exported your data recently. Please try again later.",
                            headers={"Retry-After": "60"})
    if not SLOTS.try_acquire(user_id):
        await release_claim(claim)
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                            detail="Exports are busy right now. Please try again in a few minutes.",
                            headers={"Retry-After": "120"})
    filename = f"magenticx-export-{_utcnow():%Y-%m-%d}{'' if include_attachments else '-text-only'}.zip"
    logger.info("export_started", "Data export started", user_id=user_id,
                include_attachments=include_attachments)
    return StallGuardedStreamingResponse(
        stream_export(user_id, include_attachments=include_attachments, claim=claim),
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
            # Turn off response buffering in every nginx in front of us (ours,
            # and the shared NPM on Dennis), so the archive is never spooled to
            # a temp file on the way out.
            "X-Accel-Buffering": "no",
        },
    )


class StallGuardedStreamingResponse(StreamingResponse):
    """A streamed download that ends itself when the client stops reading.

    uvicorn applies backpressure: when the client stops reading, ``send`` simply
    waits — forever, if the client never resumes and never disconnects. Nothing
    inside the generator can notice, because it is suspended at its ``yield``.
    So every write here is bounded by ``EXPORT_STALL_SECONDS``; past it, the
    download is abandoned and the generator closed, which runs its ``finally``:
    the slot is freed and the cooldown handed back. The client is left with an
    incomplete archive, which cannot pass for a whole one (its directory is
    written last).
    """

    async def stream_response(self, send) -> None:
        stall = settings.export.stall_seconds
        await send({"type": "http.response.start", "status": self.status_code, "headers": self.raw_headers})
        try:
            async for chunk in self.body_iterator:
                try:
                    await asyncio.wait_for(
                        send({"type": "http.response.body", "body": chunk, "more_body": True}), timeout=stall
                    )
                except asyncio.TimeoutError:
                    logger.warning("export_stalled", "The client stopped reading; the export was ended",
                                   stall_seconds=stall)
                    # Returning without completing the response makes the server
                    # close the connection — the only way to end it under ASGI.
                    return
            await send({"type": "http.response.body", "body": b"", "more_body": False})
        finally:
            aclose = getattr(self.body_iterator, "aclose", None)
            if aclose is not None:
                await aclose()

async def stream_export(user_id: str, *, include_attachments: bool, claim: ExportClaim) -> AsyncIterator[bytes]:
    """The archive, as it is built. See the module docstring for the guarantees."""
    zs = ZipStream()
    em = _Emitter()
    completed = False
    started_at = _utcnow()
    try:
        async def readme() -> AsyncIterator[bytes]:
            yield await zs.open("README.md", compress=True)
            yield await zs.write(_README.encode("utf-8"))
            yield await zs.close()

        async def account() -> AsyncIterator[bytes]:
            async for out in _json_file(zs, "account/profile.json",
                                        await _single_row(_PROFILE, UserTable.id == user_id) or {}):
                yield out
            async for out in _avatar_file(zs, user_id):
                yield out
            async for out in _json_file(zs, "account/preferences.json",
                                        await _single_row(_PREFERENCES, UserPreferencesTable.user_id == user_id) or {}):
                yield out

        parts: list[AsyncIterator[bytes]] = [
            readme(),
            account(),
            _ndjson(zs, em, "account/tool_preferences.ndjson",
                    _pages(_by_id(select(*_TOOL_PREFS).where(UserAgentToolPrefTable.user_id == user_id),
                                  UserAgentToolPrefTable.id), lambda r: (r["id"],))),
            _ndjson(zs, em, "account/mcp_servers.ndjson", _mcp_server_rows(user_id)),
            # Plan 47: provider states and the per-agent model choices; never a key.
            _ndjson(zs, em, "account/providers.ndjson", _provider_rows(user_id)),
            _ndjson(zs, em, "account/model_servers.ndjson", _model_server_rows(user_id)),
            _ndjson(zs, em, "account/model_choices.ndjson", _model_override_rows(user_id)),
            _ndjson(zs, em, "account/sign_in_methods.ndjson", _sign_in_method_rows(user_id)),
            _ndjson(zs, em, "account/devices.ndjson", _device_rows(user_id)),
            # Names, hints, dates and use counts only (plan 46); never a value.
            _ndjson(zs, em, "account/secrets.ndjson",
                    secret_export_rows(user_id, page_rows=settings.export.page_rows,
                                       session_factory=SessionLocal)),
            _ndjson(zs, em, "account/problem_reports.ndjson", _problem_report_rows(user_id, include_attachments)),
            _ndjson(zs, em, "conversations/conversations.ndjson", _conversation_rows(user_id)),
            _ndjson(zs, em, "conversations/groups.ndjson", _conversation_group_rows(user_id)),
            _ndjson(zs, em, "conversations/messages.ndjson", _all_messages(user_id)),
            _ndjson(zs, em, "conversations/message_usage.ndjson", _all_message_usage(user_id)),
            _ndjson(zs, em, "conversations/tool_usage.ndjson", _all_tool_usage(user_id)),
            _ndjson(zs, em, "conversations/connector_activity.ndjson", _connector_activity_rows(user_id)),
            _ndjson(zs, em, "conversations/tasks.ndjson", _all_conversation_tasks(user_id)),
            _ndjson(zs, em, "conversations/sources.ndjson", _all_conversation_sources(em, user_id)),
            _ndjson(zs, em, "conversations/attachments.ndjson", _all_attachments(user_id, include_attachments)),
            _ndjson(zs, em, "conversations/reports.ndjson",
                    _pages(_by_id(select(*_REPORTS).where(ConversationReportTable.user_id == user_id),
                                  ConversationReportTable.id), lambda r: (r["id"],))),
            _ndjson(zs, em, "conversations/shares.ndjson",
                    _pages(_by_id(select(*_SHARES).where(ConversationShareTable.owner_user_id == user_id),
                                  ConversationShareTable.id), lambda r: (r["id"],))),
            _ndjson(zs, em, "scheduled_tasks.ndjson",
                    _pages(_by_id(select(*_TASKS).where(ScheduledTaskTable.user_id == user_id),
                                  ScheduledTaskTable.id), lambda r: (r["id"],))),
            _ndjson(zs, em, "scheduled_task_runs.ndjson",
                    _pages(_by_id(select(*_TASK_RUNS).where(ScheduledTaskRunTable.user_id == user_id),
                                  ScheduledTaskRunTable.id), lambda r: (r["id"],))),
            _ndjson(zs, em, "schedule_fires.ndjson", _schedule_fire_rows(user_id)),
            _ndjson(zs, em, "workflows/schedules.ndjson", _workflow_schedule_rows(user_id)),
            _ndjson(zs, em, "workflows/groups.ndjson", _grouped_workflow_rows(user_id)),
            _ndjson(zs, em, "workflows/triggers.ndjson", _workflow_trigger_rows(user_id)),
            _ndjson(zs, em, "workflows/runs.ndjson", _workflow_run_rows(user_id)),
            _ndjson(zs, em, "workflows/run_events.ndjson", _all_workflow_run_events(user_id)),
        ]
        if include_attachments:
            parts.append(_problem_pictures(zs, em, user_id))
            parts.append(_attachment_files(zs, em, user_id))
        parts.append(_agents_and_skills(zs, em, user_id))

        paced_from = time.monotonic()
        for part in parts:
            async for chunk in part:
                if chunk:
                    em.bytes_out += len(chunk)
                    yield chunk
                    SLOTS.touch(user_id)
                    await _pace(em.bytes_out, paced_from)

        manifest = {
            "format_version": FORMAT_VERSION,
            "generated_at": started_at,
            "user_id": user_id,
            "include_attachments": include_attachments,
            "records": em.records,
            "files": dict(zs.sizes),
            "missing": em.missing,
            "complete": not em.missing,
        }
        async for chunk in _json_file(zs, "manifest.json", manifest):
            em.bytes_out += len(chunk)
            yield chunk
        tail = await zs.finish()
        em.bytes_out += len(tail)
        yield tail
        completed = True
    finally:
        SLOTS.release(user_id)
        # Shielded: when the client goes away the stream is cancelled, and a
        # cancelled scope would cancel this write too — leaving the user locked
        # out for the whole cooldown by a download that never finished.
        with anyio.CancelScope(shield=True):
            if not completed:
                await release_claim(claim)
        logger.info(
            "export_finished" if completed else "export_aborted",
            "Data export finished" if completed else "Data export did not finish",
            user_id=user_id,
            include_attachments=include_attachments,
            bytes_sent=em.bytes_out,
            entries=len(zs.sizes),
            missing=em.missing or None,
        )

