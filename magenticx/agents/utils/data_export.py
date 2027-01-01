"""The agents service's part of a user's data export (plan 27).

The bridge builds the export archive, but a user's custom agents, skills and
workflow definitions (each workflow with its draft, live pointer and notify
preference, every published version, its test snapshots and its pinned
outputs) live here, in ``agent_runtime``, and so do the live pages their agents
made (each version's title and list of files, not the files). This module
streams them to the bridge as a framed NDJSON sequence the bridge copies
straight into the zip — so the agents service decides the layout under
``agents/``, ``skills/``, ``workflows/definitions/`` and ``pages/``, and neither
side ever holds more than one small piece of it.

Frames, one JSON object per line:

* ``{"op": "open", "path": "...", "encoding": "utf-8"|"base64"}`` — start a file.
* ``{"op": "data", "text": "..."}`` — the next piece of it (≤ 1 MiB of text).
* ``{"op": "close"}`` — end that file.
* ``{"op": "end"}`` — the whole stream is complete. Its absence tells the bridge
  the stream was cut, so a truncated export can never pass for a complete one.

Memory stays flat because everything is paged: rows come in pages of
:data:`PAGE_ROWS` by keyset (each page one short indexed query, no transaction
held between pages), and file contents in slices of :data:`SLICE_CHARS`.

**Not exported**, deliberately: secret header values of ``fetch`` steps (the
specs hold ``[saved secret]``; a legacy literal from before plan 50 R11 is
replaced by it here too — the values live in the bridge's secrets store and
never leave it), agent memories (the user chose so), and the
shared copies of remote skills — those are third-party content anyone can
download again, so a remote skill appears as a reference with its provenance.
"""
from __future__ import annotations

import json
import uuid
from dataclasses import asdict
from datetime import date, datetime
from typing import Any, AsyncIterator, Awaitable, Callable

from core.logging import get_logger
from harness.agent_registry.store import AgentDefinitionStore
from harness.conversation_files import PageVersionStore
from harness.memory.pool import get_memory_pool
from harness.skill_registry.remote import get_source, upstream_url
from harness.skill_registry.store import SkillStore
from harness.skill_registry.tables.rows import POOL_TYPE_REMOTE
from harness.workflows.header_secrets import scrub_spec
from harness.workflows.snapshots import WorkflowTestStore
from harness.workflows.store import WorkflowStore

logger = get_logger(__name__)

#: Rows per keyset page.
PAGE_ROWS = 100
#: Characters per content slice. A multiple of 4, so every slice of a base64
#: file decodes on its own and the bridge never has to rejoin them first.
SLICE_CHARS = 1024 * 1024


def _json_default(value: Any) -> str:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    raise TypeError(f"not JSON serialisable: {type(value).__name__}")


def _frame(obj: dict[str, Any]) -> bytes:
    return (json.dumps(obj, ensure_ascii=False, separators=(",", ":"), default=_json_default) + "\n").encode("utf-8")


def _record(obj: dict[str, Any]) -> bytes:
    """One NDJSON record line, carried inside a ``data`` frame."""
    line = json.dumps(obj, ensure_ascii=False, separators=(",", ":"), default=_json_default) + "\n"
    return _frame({"op": "data", "text": line})


async def _stream_file(
    path: str,
    encoding: str,
    read_slice: Callable[[int, int], Awaitable[str]],
) -> AsyncIterator[bytes]:
    """One file as open / data… / close, read slice by slice until a short slice."""
    yield _frame({"op": "open", "path": path, "encoding": "base64" if encoding == "base64" else "utf-8"})
    start = 1
    while True:
        part = await read_slice(start, SLICE_CHARS)
        if part:
            yield _frame({"op": "data", "text": part})
        if len(part) < SLICE_CHARS:
            break
        start += SLICE_CHARS
    yield _frame({"op": "close"})


def _skill_record(entry: dict[str, Any]) -> dict[str, Any]:
    """A pool entry as exported. Remote ones carry their provenance, not content."""
    record = {
        "name": entry["name"],
        "type": entry["type"],
        "description": entry.get("description") or "",
        "category": entry.get("category") or "",
        "origin": entry.get("origin") or "user",
        "created_by_agent": entry.get("created_by_agent"),
        "added_at": entry.get("added_at"),
    }
    if entry["type"] == POOL_TYPE_REMOTE:
        source = get_source(entry.get("source_id") or "")
        record.update(
            source_id=entry.get("source_id"),
            source_commit=entry.get("source_commit"),
            licence=entry.get("licence"),
            upstream_url=upstream_url(source, entry["name"], entry.get("source_commit")) if source else None,
        )
    return record


async def stream_user_export(user_id: str) -> AsyncIterator[bytes]:
    """Every framed piece of this user's agents, skills and workflow definitions, in archive order."""
    pool = get_memory_pool()
    definitions = AgentDefinitionStore(pool)
    skills = SkillStore(pool)
    workflows = WorkflowStore(pool)
    tests = WorkflowTestStore(pool)
    counts = {
        "agents": 0, "agent_files": 0, "agent_versions": 0,
        "skills": 0, "skill_files": 0, "assignments": 0,
        "workflows": 0, "workflow_versions": 0,
        "workflow_test_snapshots": 0, "workflow_pins": 0, "live_pages": 0,
    }

    # agents/agents.ndjson — the specs.
    yield _frame({"op": "open", "path": "agents/agents.ndjson", "encoding": "utf-8"})
    after_slug = ""
    while True:
        page = await definitions.page_definitions(user_id, after_slug, PAGE_ROWS)
        for row in page:
            counts["agents"] += 1
            yield _record({
                "slug": row["agent_slug"], "spec": row["spec"],
                "created_at": row["created_at"], "updated_at": row["updated_at"],
            })
        if len(page) < PAGE_ROWS:
            break
        after_slug = page[-1]["agent_slug"]
    yield _frame({"op": "close"})

    # agents/<slug>/<path> — each authored file, sliced.
    after: tuple[str, str] = ("", "")
    while True:
        refs = await definitions.page_file_refs(user_id, after, PAGE_ROWS)
        for ref in refs:
            counts["agent_files"] += 1
            slug, rel = ref["agent_slug"], ref["path"]

            async def read(start: int, length: int, slug: str = slug, rel: str = rel) -> str:
                return await definitions.read_file_slice(user_id, slug, rel, start, length)

            async for frame in _stream_file(f"agents/{slug}/{rel}", ref["encoding"], read):
                yield frame
        if len(refs) < PAGE_ROWS:
            break
        after = (refs[-1]["agent_slug"], refs[-1]["path"])

    # agents/versions.ndjson — every kept version, whole (spec and files).
    yield _frame({"op": "open", "path": "agents/versions.ndjson", "encoding": "utf-8"})
    after_version: tuple[str, int] = ("", 0)
    while True:
        versions = await definitions.page_versions(user_id, after_version, PAGE_ROWS)
        for row in versions:
            counts["agent_versions"] += 1
            yield _record({
                "slug": row["agent_slug"], "version": row["version_no"], "kind": row["kind"],
                "changes": row["changes"], "restored_from": row["restored_from"],
                "based_on": row["based_on"],
                "created_at": row["created_at"], "spec": row["spec"], "files": row["files"],
            })
        if len(versions) < PAGE_ROWS:
            break
        after_version = (versions[-1]["agent_slug"], versions[-1]["version_no"])
    yield _frame({"op": "close"})

    # skills/skills.ndjson — every pool entry; remote ones as references.
    yield _frame({"op": "open", "path": "skills/skills.ndjson", "encoding": "utf-8"})
    after_name = ""
    while True:
        page = await skills.page_pool_entries(user_id, after_name, PAGE_ROWS)
        for entry in page:
            counts["skills"] += 1
            yield _record(_skill_record(entry))
        if len(page) < PAGE_ROWS:
            break
        after_name = page[-1]["name"]
    yield _frame({"op": "close"})

    # skills/<name>/<path> — custom skills' own files, sliced.
    after = ("", "")
    while True:
        refs = await skills.page_custom_file_refs(user_id, after, PAGE_ROWS)
        for ref in refs:
            counts["skill_files"] += 1
            name, rel = ref["skill_name"], ref["path"]

            async def read(start: int, length: int, name: str = name, rel: str = rel) -> str:
                return await skills.read_custom_file_slice(user_id, name, rel, start, length)

            async for frame in _stream_file(f"skills/{name}/{rel}", ref["encoding"], read):
                yield frame
        if len(refs) < PAGE_ROWS:
            break
        after = (refs[-1]["skill_name"], refs[-1]["path"])

    # skills/assignments.ndjson — which skill is switched on for which agent.
    yield _frame({"op": "open", "path": "skills/assignments.ndjson", "encoding": "utf-8"})
    after = ("", "")
    while True:
        page = await skills.page_assignments(user_id, after, PAGE_ROWS)
        for row in page:
            counts["assignments"] += 1
            yield _record({"agent_slug": row["agent_slug"], "skill_name": row["skill_name"],
                           "assigned_at": row["assigned_at"]})
        if len(page) < PAGE_ROWS:
            break
        after = (page[-1]["agent_slug"], page[-1]["skill_name"])
    yield _frame({"op": "close"})

    # workflows/definitions/workflows.ndjson — each workflow with its draft,
    # which version is live, where it came from and its "Notify me" choice.
    yield _frame({"op": "open", "path": "workflows/definitions/workflows.ndjson", "encoding": "utf-8"})
    after_id = ""
    while True:
        page = await workflows.page_workflows(user_id, after_id, PAGE_ROWS)
        for row in page:
            counts["workflows"] += 1
            yield _record({
                "id": row["id"], "name": row["name"], "description": row["description"],
                "latest_version_no": row["latest_version_no"], "live_version_no": row["live_version_no"],
                "draft_rev": row["draft_rev"], "draft": scrub_spec(row["draft"]), "origin": row["origin"],
                "status": row["status"], "source_conversation_id": row["source_conversation_id"],
                "notify": row["notify"], "created_at": row["created_at"], "updated_at": row["updated_at"],
            })
        if len(page) < PAGE_ROWS:
            break
        after_id = page[-1]["id"]
    yield _frame({"op": "close"})

    # workflows/definitions/versions.ndjson — every saved version's spec.
    yield _frame({"op": "open", "path": "workflows/definitions/versions.ndjson", "encoding": "utf-8"})
    after_workflow_version: tuple[str, int] = ("", 0)
    while True:
        page = await workflows.page_versions(user_id, after_workflow_version, PAGE_ROWS)
        for row in page:
            counts["workflow_versions"] += 1
            yield _record({
                "workflow_id": row["workflow_id"], "version": row["version_no"],
                "created_at": row["created_at"], "spec": scrub_spec(row["spec"]),
            })
        if len(page) < PAGE_ROWS:
            break
        after_workflow_version = (page[-1]["workflow_id"], page[-1]["version_no"])
    yield _frame({"op": "close"})

    # workflows/definitions/test_snapshots.ndjson — the drafts test runs ran.
    yield _frame({"op": "open", "path": "workflows/definitions/test_snapshots.ndjson", "encoding": "utf-8"})
    after_snapshot = ""
    while True:
        page = await tests.page_snapshots(user_id, after_snapshot, PAGE_ROWS)
        for row in page:
            counts["workflow_test_snapshots"] += 1
            yield _record({
                "id": row["id"], "workflow_id": row["workflow_id"], "spec_hash": row["spec_hash"],
                "created_at": row["created_at"], "spec": scrub_spec(row["spec"]),
            })
        if len(page) < PAGE_ROWS:
            break
        after_snapshot = page[-1]["id"]
    yield _frame({"op": "close"})

    # workflows/definitions/pins.ndjson — each step's pinned output.
    yield _frame({"op": "open", "path": "workflows/definitions/pins.ndjson", "encoding": "utf-8"})
    after_pin: tuple[str, str] = ("", "")
    while True:
        page = await tests.page_pins(user_id, after_pin, PAGE_ROWS)
        for row in page:
            counts["workflow_pins"] += 1
            yield _record({
                "workflow_id": row["workflow_id"], "node_id": row["node_id"], "output": row["output"],
                "source_run_id": row["source_run_id"], "updated_at": row["updated_at"],
            })
        if len(page) < PAGE_ROWS:
            break
        after_pin = (page[-1]["workflow_id"], page[-1]["node_id"])
    yield _frame({"op": "close"})

    # pages/pages.ndjson — every version of every live page: what it is made of.
    yield _frame({"op": "open", "path": "pages/pages.ndjson", "encoding": "utf-8"})
    pages = PageVersionStore(pool)
    after_page: tuple[str, uuid.UUID] = ("", uuid.UUID(int=0))
    while True:
        batch = await pages.page_of_versions(user_id, after_page, PAGE_ROWS)
        for row in batch:
            counts["live_pages"] += 1
            yield _record({
                "conversation_id": row.conversation_id, "id": row.id, "folder": row.folder, "version": row.version,
                "title": row.title, "created_at": row.created_at,
                "files": [asdict(entry) for entry in row.files], "uploads": [asdict(entry) for entry in row.inputs],
            })
        if len(batch) < PAGE_ROWS:
            break
        after_page = (batch[-1].conversation_id, uuid.UUID(batch[-1].id))
    yield _frame({"op": "close"})

    yield _frame({"op": "end", "counts": counts})
    logger.info("user_export_streamed", "Streamed a user's agents and skills for export",
                user_id=user_id, **counts)


__all__ = ["PAGE_ROWS", "SLICE_CHARS", "stream_user_export"]
