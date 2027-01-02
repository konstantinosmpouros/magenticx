"""Writing a data export's entries into the streamed zip.

The README, JSON documents, NDJSON parts, the avatar and attachment files;
:class:`_Emitter` tracks the wall clock and what was written, for the manifest.
"""
from __future__ import annotations

import json
import time
from collections.abc import AsyncIterator
from typing import Any

from sqlalchemy import select

from core.database import (
    ProblemReportTable,
    SessionLocal,
    UserAvatarTable,
)
from core.settings import settings
from engine.account.data_export.formats import _json_default, _json_line, attachment_archive_path
from engine.account.data_export.queries import (
    _attachment_rows,
    _blob_slices,
    _conversation_ids,
    _problem_report_rows,
)
from utils.zip_stream import ZipStream

#: NDJSON lines are gathered to about this size before each archive write, so a
#: page of small rows is one write rather than fifty.
_FLUSH_BYTES = 256 * 1024

class ExportAborted(RuntimeError):
    """The export cannot finish. The stream is cut; the zip is left invalid."""

_README = """# Your magenticX data

This archive holds everything magenticX stores about your account, as of the
moment it was created. All times are UTC.

| Path | What it is |
| --- | --- |
| `account/profile.json` | Your profile |
| `account/avatar.webp` | Your profile photo, if you set one |
| `account/preferences.json` | Your settings, and your progress through the "Get started" checklist (`onboarding`) |
| `account/tool_preferences.ndjson` | Per-agent tool switches and approvals |
| `account/mcp_servers.ndjson` | The MCP servers you added on the Plugins page: name, kind, URL, how each signs in, whether it is on, trusted and marked as web search, and its tool names. Never a key |
| `account/providers.ndjson` | The model providers you set up in Settings → Providers: which one, its state (on, off, key rejected…), when it was tested and checked, and how many models your key listed. Never the key |
| `account/model_servers.ndjson` | The custom model servers you added in Settings → Providers: name, address, whether it has a key, the models it listed and their context windows. Never the key |
| `account/sign_in_methods.ndjson` | The other sign-in methods you linked in Settings → Security: which provider, its email, when you linked it and last used it |
| `account/devices.ndjson` | The devices you are signed in on: the browser and system, or the phone, since when and when last used |
| `account/model_choices.ndjson` | The model you chose for each part of an agent (main agent, a sub-agent, the summarizer), where you changed it |
| `account/secrets.ndjson` | The keys and tokens you stored: what each is for, its last four characters (keys only), when it was saved and last used, and how often it was used each day. Never the key itself |
| `account/problem_reports.ndjson` | The bugs you reported: your words, and the version and device they came from; `archive_path` is where the picture is in this archive (empty in a text-only export) |
| `account/problem_reports/<id>.webp` | The pictures you added to them |
| `conversations/conversations.ndjson` | One conversation per line |
| `conversations/groups.ndjson` | The groups you made in the sidebar: name and place. A conversation names its own in `group_id` |
| `conversations/messages.ndjson` | One message per line, with its `conversation_id` |
| `conversations/message_usage.ndjson` | Where each answer's tokens went: the main agent and each sub-agent, by model |
| `conversations/tasks.ndjson` | Background sub-agent tasks your conversations ran: what each was asked, how it ended and what it spent |
| `conversations/tool_usage.ndjson` | How often each answer's tools ran, failed and took, by agent and tool (never their input or output) |
| `conversations/connector_activity.ndjson` | What your agents did with each connector, how often and in which conversation (never what they sent or read) |
| `conversations/sources.ndjson` | The web pages your agents' searches found, which answers cite as `[src:ID]`: one per line, with its `conversation_id` |
| `conversations/attachments.ndjson` | One attachment per line; `archive_path` is where its file is in this archive (empty in a text-only export) |
| `conversations/reports.ndjson` | Conversations you reported |
| `conversations/shares.ndjson` | Conversations you shared (the links themselves are not included) |
| `scheduled_tasks.ndjson` | Your scheduled tasks |
| `scheduled_task_runs.ndjson` | Every run of your scheduled tasks, by the clock or by hand: the answer it made (`message_id`), or why it could not start |
| `schedule_fires.ndjson` | When each of your schedules (tasks and workflows) fired and how each fire went |
| `workflows/schedules.ndjson` | Your workflows' schedules, one per scheduled workflow |
| `workflows/groups.ndjson` | The group each of your workflows is in, where it is in one |
| `workflows/runs.ndjson` | Your workflow runs, one per line |
| `workflows/run_events.ndjson` | Every step each workflow run took, one event per line, with its `run_id` and `seq` |
| `attachments/<id>/<name>` | Your attachment files |
| `agents/` | Your custom agents: `agents.ndjson` plus each agent's files |
| `skills/` | Your skills: `skills.ndjson`, custom skills' files, and `assignments.ndjson` |
| `workflows/definitions/` | Your workflows, when the workflow service includes them |
| `pages/pages.ndjson` | The live pages your agents made, one version per line: its title, the files it is made of and your uploads it uses, by name (the files themselves are not included) |
| `manifest.json` | What this archive contains, written last |

`.ndjson` files hold one JSON object per line. Skills you added from the
catalogue are listed with their source, version and licence rather than copied.
Agent memories are not included.
"""


class _Emitter:
    """Tracks the wall clock and what has been written, for the manifest."""

    def __init__(self) -> None:
        self.deadline = time.monotonic() + settings.export.max_seconds
        self.records: dict[str, int] = {}
        self.missing: list[str] = []
        self.bytes_out = 0

    def check(self) -> None:
        if time.monotonic() > self.deadline:
            raise ExportAborted("export ran past its time limit")


async def _ndjson(zs: ZipStream, em: _Emitter, path: str, rows: AsyncIterator[dict]) -> AsyncIterator[bytes]:
    yield await zs.open(path, compress=True)
    buffer = bytearray()
    count = 0
    async for row in rows:
        buffer += _json_line(row)
        count += 1
        if len(buffer) >= _FLUSH_BYTES:
            em.check()
            yield await zs.write(bytes(buffer))
            buffer.clear()
    if buffer:
        yield await zs.write(bytes(buffer))
    yield await zs.close()
    em.records[path] = count


async def _avatar_file(zs: ZipStream, user_id: str) -> AsyncIterator[bytes]:
    """The user's photo, when they set one — at most a few tens of KB, so read whole."""
    async with SessionLocal() as session:
        data = await session.scalar(select(UserAvatarTable.data).where(UserAvatarTable.user_id == user_id))
    if data:
        yield await zs.open("account/avatar.webp", compress=False)
        yield await zs.write(data)
        yield await zs.close()


async def _json_file(zs: ZipStream, path: str, document: Any) -> AsyncIterator[bytes]:
    yield await zs.open(path, compress=True)
    yield await zs.write(json.dumps(document, ensure_ascii=False, indent=2, default=_json_default).encode("utf-8"))
    yield await zs.close()

async def _problem_pictures(zs: ZipStream, em: _Emitter, user_id: str) -> AsyncIterator[bytes]:
    """The pictures of the user's problem reports, one at a time: each was re-encoded small, so read whole."""
    async for row in _problem_report_rows(user_id, include_files=True):
        if row["archive_path"] is None:
            continue
        em.check()
        async with SessionLocal() as session:
            picture = await session.scalar(select(ProblemReportTable.picture).where(ProblemReportTable.id == row["id"]))
        if picture:
            yield await zs.open(row["archive_path"], compress=False)
            yield await zs.write(picture)
            yield await zs.close()


async def _attachment_files(zs: ZipStream, em: _Emitter, user_id: str) -> AsyncIterator[bytes]:
    files = 0
    async for conversation_id in _conversation_ids(user_id):
        async for row in _attachment_rows(conversation_id):
            if not row.get("blob_id"):
                continue
            yield await zs.open(attachment_archive_path(row["id"], row["file_name"]), compress=False)
            async for chunk in _blob_slices(row["blob_id"]):
                em.check()
                yield await zs.write(chunk)
            yield await zs.close()
            files += 1
    em.records["attachments/"] = files

