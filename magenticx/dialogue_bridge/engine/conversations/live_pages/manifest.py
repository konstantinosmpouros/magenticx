"""A page version's manifest and the agent's own files, from the agents service.

A version never changes, so its manifest is kept in memory: a page with a
hundred photos asks for it a hundred times. Whether the caller may see it is
decided before it is asked for, every time.
"""
from __future__ import annotations

from collections import OrderedDict
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import NoReturn

import httpx
from fastapi import HTTPException, status
from pydantic import ValidationError

from core.error_handling import upstream_error_handler
from core.http.peers import peer_client
from core.logging import get_context, get_logger
from core.security.internal_trust import internal_service_headers
from core.settings import settings
from engine.agents.service_urls import build_conversation_pages_url
from schema import PageManifest

logger = get_logger(__name__)

_UNAVAILABLE = "Pages are temporarily unavailable. Please try again shortly."
_FAILED = "The page could not be loaded. Please try again."
#: Manifests kept, the least recently used one dropped first.
_KEPT = 256
_manifests: OrderedDict[tuple[str, str, str], PageManifest] = OrderedDict()


def _unreachable(exc: httpx.RequestError, operation: str) -> NoReturn:
    upstream_error_handler.raise_request_error(
        logger, exc, event=f"{operation}_unreachable",
        message="Failed to reach the agents service for a live page",
        public_detail=_UNAVAILABLE, upstream_service="agents", operation=operation,
    )


def _refused(response: httpx.Response, operation: str) -> HTTPException:
    logger.error(f"{operation}_failed", "The agents service refused a live page call",
                 upstream_service="agents", upstream_status_code=response.status_code)
    return HTTPException(status.HTTP_502_BAD_GATEWAY, _FAILED)


async def load_manifest(user_id: str, conversation_id: str, version_id: str) -> PageManifest | None:
    """The version's manifest, or None when the conversation has no such version."""
    key = (user_id, conversation_id, version_id)
    if key in _manifests:
        _manifests.move_to_end(key)
        return _manifests[key]
    try:
        async with peer_client(settings.http.agents_timeout) as client:
            response = await client.get(
                f"{build_conversation_pages_url(user_id, conversation_id)}/{version_id}",
                headers=internal_service_headers(get_context().get("request_id")),
            )
    except httpx.RequestError as exc:
        _unreachable(exc, "page_manifest")
    if response.status_code == status.HTTP_404_NOT_FOUND:
        return None
    if response.status_code != status.HTTP_200_OK:
        raise _refused(response, "page_manifest")
    try:
        manifest = PageManifest.model_validate_json(response.content)
    except ValidationError as exc:
        upstream_error_handler.raise_invalid_response(
            logger, exc, event="page_manifest_invalid_payload",
            message="The agents service returned a malformed page manifest",
            public_detail=_FAILED, upstream_service="agents", operation="page_manifest",
        )
    _manifests[key] = manifest
    if len(_manifests) > _KEPT:
        _manifests.popitem(last=False)
    return manifest


@asynccontextmanager
async def open_page_file(
    user_id: str, conversation_id: str, version_id: str, sha256: str, *,
    offset: int = 0, length: int | None = None,
) -> AsyncIterator[AsyncIterator[bytes] | None]:
    """The bytes of one of the version's own files as they arrive, or None when it is gone."""
    params = {"offset": offset} | ({} if length is None else {"length": length})
    try:
        async with peer_client(settings.http.agents_timeout) as client, client.stream(
            "GET", f"{build_conversation_pages_url(user_id, conversation_id)}/{version_id}/files/{sha256}",
            params=params, headers=internal_service_headers(get_context().get("request_id")),
        ) as response:
            if response.status_code == status.HTTP_404_NOT_FOUND:
                yield None
            elif response.status_code != status.HTTP_200_OK:
                raise _refused(response, "page_file")
            else:
                yield response.aiter_bytes(settings.attachments.stream_chunk_bytes)
    except httpx.RequestError as exc:
        _unreachable(exc, "page_file")


__all__ = ["load_manifest", "open_page_file"]
