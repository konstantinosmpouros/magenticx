"""Secret header values of ``fetch`` steps (plan 50 §9, D5): kept out of the spec.

A ``fetch`` header whose name looks like it carries a credential
(``Authorization``, ``X-Api-Key``, ``Cookie`` … — :func:`is_secret_name`) is
never stored in the spec with its value. The bridge moves the value into the
owner's secrets store (plan 46 Part A, purpose
``workflow_header:<workflow id>:<step id>:<header key>``) and the spec keeps
only :data:`SECRET_REF` in its place. So no draft, version, test snapshot,
export or Workflow builder context ever holds the value.

At run time the bridge opens the values the run's spec refers to, for that
leg only, and sends them in one request header, :data:`HEADER`: base64url of a
JSON object ``{"<step id>:<header key>": "<value>"}``. The run route binds them
to a contextvar (:func:`bind_request_header_secrets`) the way provider keys are
bound (``harness/models/credentials.py``): never in the run config, the
checkpoint, an event or a log. The fetch step swaps :data:`SECRET_REF` for the
value just before it sends the request (:func:`resolve`).

:func:`secret_key` must stay identical to the bridge's
(``engine/automation/workflow_header_secrets.py``): both sides derive the key
from the step id and the header name, so neither has to trust the other's
mapping. A value with a template (``Bearer {{input.token}}``) is not a stored
secret: the template is rendered like any other.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import re
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from types import MappingProxyType
from typing import Any

from fastapi import HTTPException, Request, status

#: What the spec holds instead of a secret header value.
SECRET_REF = "[saved secret]"
#: The request header the run's resolved values travel in, bridge → agents.
HEADER = "X-Workflow-Header-Secrets"
#: A header or query parameter whose name contains one of these carries a
#: credential (case-insensitive).
SECRET_NAME_PARTS = ("authorization", "cookie", "token", "secret", "key", "password", "passwd", "auth", "session", "credential", "signature")
#: The encoded header is refused past this (the bridge caps it lower).
MAX_HEADER_BYTES = 24 * 1024
#: The secrets store's name part: ``[A-Za-z0-9_][A-Za-z0-9_.:-]{0,94}``.
_MAX_KEY_LENGTH = 95
_PLAIN_HEADER = re.compile(r"^[a-z0-9_.-]{1,64}$")
_KEY = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{0,63}:[A-Za-z0-9_.-]{1,64}$")


def is_secret_name(name: str) -> bool:
    """Whether a header / query parameter name looks like it carries a credential."""
    lowered = name.lower()
    return any(part in lowered for part in SECRET_NAME_PARTS)


def is_template(value: str) -> bool:
    """A value with a ``{{ … }}`` reference: rendered at run time, never a stored secret."""
    return "{{" in value


def secret_key(node_id: str, header: str) -> str:
    """``<step id>:<header key>``: the header lower-cased, or ``h-<sha256[:24]>``
    of it when it has characters the store's purpose refuses or would be too long."""
    lowered = header.lower()
    if not _PLAIN_HEADER.match(lowered) or len(node_id) + 1 + len(lowered) > _MAX_KEY_LENGTH:
        lowered = "h-" + hashlib.sha256(lowered.encode("utf-8")).hexdigest()[:24]
    return f"{node_id}:{lowered}"


def stored_headers(spec: Mapping[str, Any]) -> list[tuple[str, str]]:
    """Every ``(step id, header name)`` of a spec whose value is :data:`SECRET_REF`."""
    found: list[tuple[str, str]] = []
    for node in spec.get("nodes") or ():
        if not isinstance(node, Mapping) or node.get("kind") != "fetch":
            continue
        headers = (node.get("config") or {}).get("headers") if isinstance(node.get("config"), Mapping) else None
        if isinstance(headers, Mapping):
            found += [(str(node.get("id")), str(name)) for name, value in headers.items() if value == SECRET_REF]
    return found


def scrub_spec(spec: Any, *, replacement: str = SECRET_REF) -> Any:
    """A copy of ``spec`` with every literal secret header value of a ``fetch``
    step replaced (a legacy value, from before R11); :data:`SECRET_REF` and
    template values are kept. For anything shown or exported, and for the
    Workflow builder's view of its draft."""
    if not isinstance(spec, Mapping) or not isinstance(spec.get("nodes"), list):
        return spec
    nodes = []
    for node in spec["nodes"]:
        config = node.get("config") if isinstance(node, Mapping) else None
        headers = config.get("headers") if isinstance(config, Mapping) else None
        if isinstance(node, Mapping) and node.get("kind") == "fetch" and isinstance(headers, Mapping):
            clean = {
                name: (replacement if _is_literal_secret(str(name), value) else value)
                for name, value in headers.items()
            }
            node = {**node, "config": {**config, "headers": clean}}
        nodes.append(node)
    return {**spec, "nodes": nodes}


def blank_literal_secrets(spec: dict[str, Any]) -> list[tuple[str, str]]:
    """Empty every literal secret header value in ``spec`` (in place); returns
    the ``(step id, header)`` pairs emptied. The Workflow builder may never
    store a credential: the user enters it in the step, write-only."""
    blanked: list[tuple[str, str]] = []
    for node in spec.get("nodes") or ():
        config = node.get("config") if isinstance(node, dict) else None
        headers = config.get("headers") if isinstance(config, dict) else None
        if node.get("kind") != "fetch" or not isinstance(headers, dict):
            continue
        for name, value in list(headers.items()):
            if _is_literal_secret(str(name), value):
                headers[name] = ""
                blanked.append((str(node.get("id")), str(name)))
    return blanked


def _is_literal_secret(name: str, value: Any) -> bool:
    return (
        is_secret_name(name)
        and isinstance(value, str)
        and bool(value.strip())
        and value != SECRET_REF
        and not is_template(value)
    )


class HeaderSecrets:
    """One run leg's secret header values, by :func:`secret_key`. Never printed,
    pickled or copied into a checkpoint."""

    __slots__ = ("_values",)

    def __init__(self, values: Mapping[str, str] | None = None) -> None:
        self._values = MappingProxyType(dict(values or {}))

    @classmethod
    def from_header(cls, raw: str | None) -> HeaderSecrets:
        """Parse :data:`HEADER`; ``ValueError`` (without the content) when malformed."""
        if not raw:
            return cls()
        if len(raw) > MAX_HEADER_BYTES:
            raise ValueError("The secret header values are too large.")
        try:
            decoded = json.loads(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)).decode("utf-8"))
        except (binascii.Error, UnicodeDecodeError, ValueError) as exc:
            raise ValueError("The secret header values are malformed.") from exc
        if not isinstance(decoded, dict) or not all(
            isinstance(k, str) and _KEY.match(k) and isinstance(v, str) and "\r" not in v and "\n" not in v
            for k, v in decoded.items()
        ):
            raise ValueError("The secret header values are malformed.")
        return cls(decoded)

    def get(self, node_id: str, header: str) -> str | None:
        """The value of one step's header, or ``None`` when the leg did not send it."""
        return self._values.get(secret_key(node_id, header))

    def __len__(self) -> int:
        return len(self._values)

    def __repr__(self) -> str:  # never the values
        return f"HeaderSecrets(count={len(self._values)})"

    __str__ = __repr__

    def __reduce__(self) -> Any:
        raise TypeError("HeaderSecrets must not be serialized")


_current: ContextVar[HeaderSecrets | None] = ContextVar("workflow_header_secrets", default=None)


def current_header_secrets() -> HeaderSecrets:
    """The values bound for this request (one run leg); empty when none were sent."""
    return _current.get() or HeaderSecrets()


def resolve(node_id: str, header: str) -> str | None:
    """The stored value of a step's secret header for the running leg."""
    return current_header_secrets().get(node_id, header)


@contextmanager
def header_secrets_bound(secrets: HeaderSecrets) -> Iterator[HeaderSecrets]:
    """Bind ``secrets`` inside a block, then restore what was bound before (tests)."""
    token = _current.set(secrets)
    try:
        yield secrets
    finally:
        _current.reset(token)


async def bind_request_header_secrets(request: Request) -> None:
    """Dependency of the run route: :data:`HEADER` bound for the request (and its
    stream, which runs in a child context), or 422 without echoing it."""
    try:
        secrets = HeaderSecrets.from_header(request.headers.get(HEADER))
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"code": "header_secrets_invalid", "message": str(exc)},
        ) from None
    _current.set(secrets)


__all__ = [
    "HEADER",
    "SECRET_NAME_PARTS",
    "SECRET_REF",
    "HeaderSecrets",
    "bind_request_header_secrets",
    "blank_literal_secrets",
    "current_header_secrets",
    "header_secrets_bound",
    "is_secret_name",
    "is_template",
    "resolve",
    "scrub_spec",
    "secret_key",
    "stored_headers",
]
