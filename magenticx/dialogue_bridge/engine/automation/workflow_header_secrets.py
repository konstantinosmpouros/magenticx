"""Secret header values of workflow ``fetch`` steps (plan 50 §9, D5).

A ``fetch`` header whose name looks like a credential (``Authorization``,
``X-Api-Key``, ``Cookie`` …) keeps its value in the user's secrets store
(plan 46 Part A, ``engine.account.user_secrets``), never in the spec. The spec
holds :data:`SECRET_REF` instead, so drafts, versions, test snapshots, exports
and the Workflow builder agent's context never see the value.

=========================  ===================================================
Write (UI)                 ``PUT …/header-secrets`` stores one value, purpose
                           ``workflow_header:<workflow id>:<step>:<header key>``;
                           the UI sets the header to :data:`SECRET_REF` in the
                           draft. ``DELETE`` removes it. Write-only: no route
                           ever returns a value.
Legacy literal values      a draft that still holds a literal (saved before
                           R11, or sent by an API client) is migrated by
                           :func:`migrate_draft` on the next autosave, on the
                           workflow's GET and before Publish: the value moves
                           to the store, the draft keeps the reference, and a
                           warning issue says so once.
Shown / exported           versions, test snapshots and the live spec go out
                           through :func:`mask_spec` (a legacy literal in an
                           old version becomes ``••••••``)
Publish                    every reference must have a stored value
                           (:func:`missing_issues`, an error issue otherwise);
                           values no longer referenced by the draft or the
                           live spec are deleted (:func:`prune`)
Run                        each leg opens the values its spec refers to
                           (:func:`leg_header`) and sends them to the agents
                           service in ``X-Workflow-Header-Secrets`` for that
                           request only, like provider keys
Delete / discard           every value of the workflow goes
                           (:func:`remove_workflow_secrets`)
=========================  ===================================================

:func:`secret_key` and :data:`SECRET_NAME_PARTS` mirror the agents service's
``harness/workflows/header_secrets.py`` (no cross-service import): both sides
derive the key from the step id and the header name. A value with a template
(``Bearer {{input.token}}``) is not a secret: it is rendered at run time.

Nothing here logs a value or a header name — ids and counts only; the store
audits each open itself.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from core.database import SessionLocal
from core.logging import get_logger
from engine.account import user_secrets

logger = get_logger(__name__)

#: What the spec holds instead of a secret header value.
SECRET_REF = "[saved secret]"
#: What a legacy literal becomes in anything shown or exported.
MASK = "••••••"
#: The secrets-store scope of these values.
SCOPE = "workflow_header"
#: The request header the run's values travel in, bridge → agents.
HEADER = "X-Workflow-Header-Secrets"
#: A stored value's cap (the store allows 16 KiB; a header this long is wrong).
MAX_VALUE_CHARS = 4096
#: The encoded run header's cap: past it the remaining values are left out
#: (their steps fail ``fetch_secret_missing``) rather than the request refused.
MAX_HEADER_BYTES = 12 * 1024
#: Same list as the agents service's: a name containing one of these carries a credential.
SECRET_NAME_PARTS = ("authorization", "cookie", "token", "secret", "key", "password", "passwd", "auth", "session", "credential", "signature")
_MAX_KEY_LENGTH = 95
_PLAIN_HEADER = re.compile(r"^[a-z0-9_.-]{1,64}$")
#: A header name the fetch step accepts.
HEADER_NAME = re.compile(r"^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$")


def is_secret_name(name: str) -> bool:
    """Whether a header name looks like it carries a credential."""
    lowered = name.lower()
    return any(part in lowered for part in SECRET_NAME_PARTS)


def is_template(value: str) -> bool:
    """A value with a ``{{ … }}`` reference: rendered at run time, never stored."""
    return "{{" in value


def secret_key(node_id: str, header: str) -> str:
    """``<step id>:<header key>`` — identical to the agents service's."""
    lowered = header.lower()
    if not _PLAIN_HEADER.match(lowered) or len(node_id) + 1 + len(lowered) > _MAX_KEY_LENGTH:
        lowered = "h-" + hashlib.sha256(lowered.encode("utf-8")).hexdigest()[:24]
    return f"{node_id}:{lowered}"


def workflow_prefix(workflow_id: str) -> str:
    """The purpose prefix of every value of one workflow."""
    return f"{SCOPE}:{workflow_id}:"


def purpose(workflow_id: str, node_id: str, header: str) -> str:
    """The secrets-store purpose of one step's header."""
    return f"{SCOPE}:{workflow_id}:{secret_key(node_id, header)}"


@dataclass(frozen=True)
class HeaderRef:
    """One secret header of a spec: where it is, and its literal value if it has one."""

    index: int
    node_id: str
    header: str
    value: str | None = None

    @property
    def path(self) -> str:
        """The issue path, in the validator's notation."""
        return f"nodes[{self.index}].config.headers.{self.header}"


def _fetch_headers(spec: Any) -> Iterable[tuple[int, dict[str, Any], dict[str, Any]]]:
    """``(index, node, headers)`` of every ``fetch`` step with a headers object."""
    if not isinstance(spec, Mapping) or not isinstance(spec.get("nodes"), list):
        return
    for index, node in enumerate(spec["nodes"]):
        if not isinstance(node, Mapping) or node.get("kind") != "fetch" or not isinstance(node.get("id"), str):
            continue
        config = node.get("config")
        headers = config.get("headers") if isinstance(config, Mapping) else None
        if isinstance(headers, Mapping):
            yield index, node, headers


def _is_literal_secret(name: str, value: Any) -> bool:
    return (
        is_secret_name(name)
        and isinstance(value, str)
        and bool(value.strip())
        and value != SECRET_REF
        and not is_template(value)
    )


def literal_secrets(spec: Any) -> list[HeaderRef]:
    """Every secret header holding a literal value (to be moved to the store)."""
    return [
        HeaderRef(index, node["id"], str(name), value)
        for index, node, headers in _fetch_headers(spec)
        for name, value in headers.items()
        if _is_literal_secret(str(name), value)
    ]


def references(spec: Any) -> list[HeaderRef]:
    """Every header that holds :data:`SECRET_REF` (a stored value)."""
    return [
        HeaderRef(index, node["id"], str(name))
        for index, node, headers in _fetch_headers(spec)
        for name, value in headers.items()
        if value == SECRET_REF
    ]


def _replace_literals(spec: Any, replacement: str) -> Any:
    """A copy of ``spec`` with every literal secret header value replaced."""
    if not literal_secrets(spec):
        return spec
    nodes = []
    for node in spec["nodes"]:
        config = node.get("config") if isinstance(node, Mapping) else None
        headers = config.get("headers") if isinstance(config, Mapping) else None
        if isinstance(node, Mapping) and node.get("kind") == "fetch" and isinstance(headers, Mapping):
            clean = {k: (replacement if _is_literal_secret(str(k), v) else v) for k, v in headers.items()}
            node = {**node, "config": {**config, "headers": clean}}
        nodes.append(node)
    return {**spec, "nodes": nodes}


def mask_spec(spec: Any) -> Any:
    """``spec`` as shown or exported: a legacy literal secret becomes ``••••••``."""
    return _replace_literals(spec, MASK)


def blank_literals(spec: Any) -> Any:
    """``spec`` with every literal secret header value emptied (a workflow is
    created this way; the values are stored under its new id right after)."""
    return _replace_literals(spec, "")


def migration_issues(moved: list[HeaderRef]) -> list[dict[str, Any]]:
    """One warning per value moved out of the draft (shown once, on that save)."""
    return [
        {
            "nodeId": ref.node_id,
            "path": ref.path,
            "message": f"The '{ref.header}' header's value was moved to your secrets store. "
                       "The workflow keeps only a reference to it.",
            "severity": "warning",
        }
        for ref in moved
    ]


async def store_value(db: AsyncSession, *, user_id: str, workflow_id: str, node_id: str, header: str, value: str) -> None:
    """Seal one header value (replacing any older one); the caller commits."""
    if len(value) > MAX_VALUE_CHARS:
        raise user_secrets.InvalidSecretError("The value is too long.")
    await user_secrets.put(db, user_id=user_id, purpose=purpose(workflow_id, node_id, header), value=value, hint=False)


async def migrate_draft(
    db: AsyncSession, *, user_id: str, workflow_id: str, spec: Any
) -> tuple[Any, list[HeaderRef]]:
    """Move every literal secret header value of ``spec`` into the store.

    Returns the spec with :data:`SECRET_REF` in their place and what moved; the
    caller commits **before** it writes the spec upstream, so a reference never
    points at a value that was not stored.
    """
    moved = literal_secrets(spec)
    if not moved:
        return spec, []
    for ref in moved:
        await store_value(db, user_id=user_id, workflow_id=workflow_id, node_id=ref.node_id,
                          header=ref.header, value=(ref.value or "").strip())
    logger.info("workflow_header_secrets_migrated", "Secret header values moved to the secrets store",
                workflow_id=workflow_id, count=len(moved))
    return _replace_literals(spec, SECRET_REF), moved


async def _stored_purposes(db: AsyncSession, user_id: str, workflow_id: str) -> set[str]:
    return {meta.purpose for meta in await user_secrets.list_meta(db, user_id=user_id, purpose_prefix=workflow_prefix(workflow_id))}


async def missing_issues(db: AsyncSession, *, user_id: str, workflow_id: str, spec: Any) -> list[dict[str, Any]]:
    """An error issue per reference with no stored value (a copied step, a
    duplicated workflow, a value removed): Publish refuses them."""
    refs = references(spec)
    if not refs:
        return []
    stored = await _stored_purposes(db, user_id, workflow_id)
    return [
        {
            "nodeId": ref.node_id,
            "path": ref.path,
            "message": f"The '{ref.header}' header has no saved value. Enter it again in this step.",
            "severity": "error",
        }
        for ref in refs
        if purpose(workflow_id, ref.node_id, ref.header) not in stored
    ]


async def prune(db: AsyncSession, *, user_id: str, workflow_id: str, keep: Iterable[Any]) -> int:
    """Delete this workflow's values no spec in ``keep`` (the draft and the
    live spec) refers to any more; the caller commits. Returns how many."""
    wanted = {purpose(workflow_id, ref.node_id, ref.header) for spec in keep for ref in references(spec)}
    removed = 0
    for stored in await _stored_purposes(db, user_id, workflow_id):
        if stored not in wanted and await user_secrets.remove(db, user_id=user_id, purpose=stored):
            removed += 1
    if removed:
        logger.info("workflow_header_secrets_pruned", "Unused secret header values deleted",
                    workflow_id=workflow_id, count=removed)
    return removed


async def remove_value(db: AsyncSession, *, user_id: str, workflow_id: str, node_id: str, header: str) -> bool:
    """Delete one header's value; the caller commits."""
    return await user_secrets.remove(db, user_id=user_id, purpose=purpose(workflow_id, node_id, header))


async def remove_workflow_secrets(db: AsyncSession, *, user_id: str, workflow_id: str) -> int:
    """Delete every header value of a workflow (delete / discard); the caller commits."""
    return await user_secrets.remove_prefix(db, user_id=user_id, purpose_prefix=workflow_prefix(workflow_id))


async def leg_header(user_id: str, workflow_id: str, spec: Any, run_id: str) -> dict[str, str]:
    """``{HEADER: <base64url JSON>}`` with the values this leg's spec refers to,
    opened for this one request; ``{}`` when it refers to none.

    A reference with no stored value is left out (its step fails
    ``fetch_secret_missing``). The value is held in memory for the request
    only: never in a row, a log or the run's body.
    """
    refs = references(spec)
    if not refs:
        return {}
    values: dict[str, str] = {}
    size = 2
    async with SessionLocal() as db:
        for ref in refs:
            key = secret_key(ref.node_id, ref.header)
            if key in values:
                continue
            value = await user_secrets.read_for_call(
                db, user_id=user_id, purpose=purpose(workflow_id, ref.node_id, ref.header),
                reason="workflow_run", run_id=run_id,
            )
            if value is None:
                continue
            size += len(json.dumps({key: value})) + 1
            if size * 4 // 3 > MAX_HEADER_BYTES:
                logger.warning("workflow_header_secrets_too_large", "Secret header values left out of a run leg",
                               workflow_id=workflow_id, run_id=run_id, count=len(refs))
                break
            values[key] = value
    if not values:
        return {}
    encoded = base64.urlsafe_b64encode(json.dumps(values, separators=(",", ":")).encode("utf-8")).decode("ascii")
    return {HEADER: encoded.rstrip("=")}


__all__ = [
    "HEADER",
    "HEADER_NAME",
    "MASK",
    "MAX_VALUE_CHARS",
    "SECRET_REF",
    "HeaderRef",
    "blank_literals",
    "is_secret_name",
    "is_template",
    "leg_header",
    "literal_secrets",
    "mask_spec",
    "migrate_draft",
    "migration_issues",
    "missing_issues",
    "prune",
    "purpose",
    "references",
    "remove_value",
    "remove_workflow_secrets",
    "secret_key",
    "store_value",
    "workflow_prefix",
]
