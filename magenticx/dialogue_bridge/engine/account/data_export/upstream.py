"""The parts of a data export that live in the agents service.

Custom agents, skills and workflow definitions come as a framed stream copied
straight into the archive; citation sources (plan 42) are asked for
conversation by conversation. Both are fail-open until a byte is written.
"""
from __future__ import annotations

import base64
import binascii
import json
from collections.abc import AsyncIterator
from typing import Optional

import httpx

from core.http.peers import peer_client
from core.logging import get_context, get_logger
from core.security.internal_trust import internal_service_headers
from core.settings import settings
from engine.account.data_export.archive import ExportAborted, _Emitter
from engine.account.data_export.queries import _conversation_ids
from engine.agents.service_urls import build_conversation_sources_url
from schema import keep_valid_sources
from utils.zip_stream import ZipStream, check_archive_path

logger = get_logger(__name__)


_AGENTS_BASE_URL = settings.upstream.agents_service_url.rstrip("/")
#: Upstream archive paths the agents service may write — nothing else.
_UPSTREAM_PREFIXES = ("agents/", "skills/", "workflows/definitions/", "pages/")

async def _all_conversation_sources(em: _Emitter, user_id: str) -> AsyncIterator[dict]:
    """Every conversation's citation sources (plan 42), one row per source.

    Asked of the agents service per conversation (at most 500 each, newest
    first), over one client for the whole part. Each source is validated again
    (``http(s)`` only, capped) and a bad one dropped. **Fail-open**: the first
    call that fails ends this part — the rows already written stay, the
    manifest names the part as missing, and the export goes on — so an
    agents service that is down costs one timeout, not one per conversation.
    """
    async with peer_client(settings.http.agents_timeout) as client:
        async for conversation_id in _conversation_ids(user_id):
            try:
                response = await client.get(
                    build_conversation_sources_url(user_id, conversation_id),
                    headers=internal_service_headers(get_context().get("request_id")),
                )
                response.raise_for_status()
                body = response.json()
                items = body.get("sources") if isinstance(body, dict) else None
                if not isinstance(items, list):
                    raise ValueError("unexpected citation-sources payload")
            except (httpx.HTTPError, ValueError) as exc:
                em.missing.append("citation sources (the agents service was unavailable)")
                logger.warning("export_sources_part_missing", "Exported without some citation sources",
                               user_id=user_id, error_type=type(exc).__name__)
                return
            for source in keep_valid_sources(items):
                yield {"conversation_id": conversation_id, **source.model_dump()}


async def _agents_and_skills(zs: ZipStream, em: _Emitter, user_id: str) -> AsyncIterator[bytes]:
    """Copy the agents service's framed stream into the archive, frame by frame.

    If the service cannot be reached before anything was written, the export
    continues without this part and the manifest says so. Once a frame has been
    written the archive cannot be rolled back, so a failure after that point
    aborts the whole export rather than leave a half-written entry.
    """
    url = f"{_AGENTS_BASE_URL}/users/{user_id}/export"
    started = False
    open_encoding: Optional[str] = None
    try:
        async with peer_client(settings.http.agents_timeout) as client:
            async with client.stream(
                "GET", url, headers=internal_service_headers(get_context().get("request_id"))
            ) as response:
                if response.status_code != 200:
                    raise ExportAborted(f"agents service answered {response.status_code}")
                async for line in response.aiter_lines():
                    if not line:
                        continue
                    try:
                        frame = json.loads(line)
                    except ValueError as exc:
                        raise ExportAborted("malformed frame from the agents service") from exc
                    op = frame.get("op")
                    if op == "open":
                        path = str(frame.get("path") or "")
                        check_archive_path(path)
                        if not path.startswith(_UPSTREAM_PREFIXES):
                            raise ExportAborted("agents service wrote outside its own folders")
                        open_encoding = "base64" if frame.get("encoding") == "base64" else "utf-8"
                        started = True
                        yield await zs.open(path, compress=open_encoding == "utf-8")
                    elif op == "data":
                        text = str(frame.get("text") or "")
                        data = (base64.b64decode(text, validate=True) if open_encoding == "base64"
                                else text.encode("utf-8"))
                        em.check()
                        yield await zs.write(data)
                    elif op == "close":
                        yield await zs.close()
                        open_encoding = None
                    elif op == "end":
                        for name, value in (frame.get("counts") or {}).items():
                            em.records[f"agents-service/{name}"] = int(value)
                        return
                    else:
                        raise ExportAborted(f"unknown frame {op!r} from the agents service")
                raise ExportAborted("the agents service stream ended early")
    except (httpx.HTTPError, ExportAborted, ValueError, binascii.Error) as exc:
        if started:
            raise ExportAborted("agents and skills could not be completed") from exc
        em.missing.append("agents and skills (the agents service was unavailable)")
        logger.warning("export_agents_part_missing", "Exported without agents and skills",
                       user_id=user_id, error_type=type(exc).__name__)

