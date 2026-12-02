"""The JSON view of a user's MCP servers: the universal ``mcp.json`` (plan 46 §4.5).

The MCP tab shows the user's servers as one file in the format every MCP
client uses (Claude Code, Cursor, Claude Desktop, VS Code, Windsurf, Cline):
``{"mcpServers": {"<name>": {"type", "url", "headers"}}}``, every key a
``${VARIABLE}`` whose value lives in the encrypted store. It is a **view of the
registry**, not a stored file: :func:`render` writes it, :func:`preview`
reviews an edited copy (storing nothing), :func:`apply` applies it in one
transaction through the same rules as the form.

What the review accepts (and writes back in the universal form):

* ``"servers"`` (VS Code) for ``"mcpServers"``; ``"serverUrl"`` (Windsurf) for
  ``"url"``; ``type`` missing, ``"http"``, ``"streamable-http"``,
  ``"streamableHttp"`` → ``"http"``; ``"sse"`` kept; ``${env:X}`` (Cursor) and
  ``${input:x}`` (VS Code) → ``${X}``; VS Code's top-level ``"inputs"`` ignored.
* A ``${VARIABLE}`` already saved is kept; one not saved is asked for (a
  write-only field in the review) — left empty, the server is added as "Key
  needed".
* A literal key in ``headers`` (``"Bearer ghp_…"`` pasted from a vendor's
  docs) is moved into the store under the server's variable and the file
  shows the variable from then on. The value is never echoed in the review,
  an error or a log.
* A server whose URL is a catalogue entry's becomes that catalogue server.
* The built-in Tavily server is not in the file (it is part of the app).

What it refuses, each with its line: a local server (``command`` / ``args`` /
``env``, ``type: "stdio"``) — "Local servers can't run in the cloud: use the
server's remote URL"; a URL that breaks the URL rules; unknown fields; more
than ``MCP_MAX_SERVERS_PER_USER`` servers; a bad or duplicate name; a header
scheme other than ``Bearer``; more than one custom header per server. Any
error applies nothing.

Variables are per server and named after it (``<SLUG>_TOKEN``,
``<SLUG>_<HEADER>``); a file that names a server's key differently is
satisfied by that server's saved key and is written back with its name.
"""
from __future__ import annotations

import asyncio
import json
import re
from dataclasses import dataclass, field
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthContext
from core.database import McpCatalogueEntryTable, UserMcpServerTable
from core.logging import get_logger, hash_identifier
from core.settings import settings
from engine.account import user_secrets
from engine.account.step_up import has_secrets_window
from engine.agents import mcp_registry as registry
from engine.agents import mcp_servers
from engine.agents.mcp_probe import ProbeResult
from engine.agents.mcp_url_guard import McpUrlError, check_url
from schema.agents.mcp_servers import (
    MCP_HEADER_NAME_PATTERN,
    McpConfigChange,
    McpConfigError,
    McpConfigPreview,
    McpConfigVariable,
    McpConfigView,
)
from utils.json_lines import JsonSyntaxError, ParsedJson, parse_with_lines

logger = get_logger(__name__)

_STDIO_MESSAGE = "Local servers can't run in the cloud: use the server's remote URL."
_SERVER_FIELDS = frozenset({"type", "url", "serverUrl", "headers"})
_STDIO_FIELDS = frozenset({"command", "args", "env", "cwd", "envFile"})
_HTTP_TYPES = frozenset({"http", "streamable-http", "streamableHttp", "streamable_http"})
_VARIABLE = re.compile(r"^\$\{(?:(?:env|input):)?([A-Za-z_][A-Za-z0-9_.-]{0,63})\}$")
_BEARER = re.compile(r"^Bearer\s+(\S.*)$", re.IGNORECASE)
_HEADER_NAME = re.compile(MCP_HEADER_NAME_PATTERN)
_NAME_MAX = 80


# ---------------------------------------------------------------------------
# Render
# ---------------------------------------------------------------------------
def _variable_name(text: str) -> str:
    return re.sub(r"[^A-Z0-9]+", "_", text.upper()).strip("_") or "KEY"


def _expected_variables(row: UserMcpServerTable) -> list[tuple[str, str]]:
    """``(slot, variable)`` of a server's keys: ``token`` and/or ``header``."""
    out: list[tuple[str, str]] = []
    if row.auth_type == registry.AUTH_TOKEN:
        out.append(("token", registry.token_variable(row.server_id)))
    if row.auth_header:
        out.append(("header", registry.header_variable(row.server_id, row.auth_header)))
    return out


def _render_entry(row: UserMcpServerTable, entry: McpCatalogueEntryTable | None) -> dict[str, Any]:
    transport = registry.snapshot_of(row)["transport"]
    rendered: dict[str, Any] = {"type": "sse" if transport == "sse" else "http",
                                "url": registry.server_url(row, entry)}
    headers: dict[str, str] = {}
    for slot, variable in _expected_variables(row):
        if slot == "token":
            headers["Authorization"] = f"Bearer ${{{variable}}}"
        else:
            headers[str(row.auth_header)] = f"${{{variable}}}"
    if headers:
        rendered["headers"] = headers
    return rendered


def _render_key(row: UserMcpServerTable) -> str:
    return row.server_id if row.kind == registry.KIND_CATALOGUE else (row.display_name or row.server_id)


async def render(db: AsyncSession, user_id: str, session_id: str) -> McpConfigView:
    """``GET …/config``: the file, and its variables (hint and last use only in the window)."""
    window = await has_secrets_window(session_id)
    entries = await registry.catalogue(db)
    metas = {m.purpose: m for m in await user_secrets.list_meta(db, user_id=user_id, purpose_prefix=f"{registry.SCOPE}:")}
    servers: dict[str, Any] = {}
    variables: list[McpConfigVariable] = []
    for row in await registry.user_rows(db, user_id):
        entry = entries.get(row.catalogue_id or "")
        if registry.is_builtin(row, entry):
            continue
        servers[_render_key(row)] = _render_entry(row, entry)
        for _slot, variable in _expected_variables(row):
            meta = metas.get(registry.var_purpose(row.server_id, variable))
            variables.append(McpConfigVariable(
                name=variable, server_id=row.server_id, state="saved" if meta else "missing",
                hint=meta.hint if (meta and window) else None,
                last_used_at=registry.iso(meta.last_used_at) if (meta and window) else None,
            ))
    text = json.dumps({"mcpServers": servers}, indent=2, ensure_ascii=False)
    return McpConfigView(json_text=text, variables=variables)


# ---------------------------------------------------------------------------
# Parse an edited file
# ---------------------------------------------------------------------------
@dataclass
class Slot:
    """One credential of a server in the file: a variable reference or a pasted literal."""

    header: str | None          # None for the Authorization (token) slot
    reference: str | None = None
    literal: str | None = field(default=None, repr=False)


@dataclass
class Desired:
    """One server as the edited file wants it."""

    key: str
    line: int | None
    url: str
    transport: str
    catalogue_id: str | None
    token: Slot | None = None
    header: Slot | None = None
    server_id: str = ""
    existing: UserMcpServerTable | None = None
    renamed_from: str | None = None


@dataclass
class Plan:
    """The review of an edited file, and what Apply would do."""

    errors: list[McpConfigError] = field(default_factory=list)
    desired: list[Desired] = field(default_factory=list)
    removals: list[UserMcpServerTable] = field(default_factory=list)
    changes: list[McpConfigChange] = field(default_factory=list)
    needs_variables: list[str] = field(default_factory=list)
    secret_writes: bool = False


def _error(plan: Plan, parsed: ParsedJson | None, path: tuple, message: str) -> None:
    plan.errors.append(McpConfigError(line=parsed.line(path) if parsed else None, message=message))


def _slot_value(raw: Any) -> tuple[str | None, str | None] | None:
    """``(reference, literal)`` of a header value; None when it is not a usable string."""
    if not isinstance(raw, str) or not raw.strip() or len(raw) > 8192 or any(ch in raw for ch in "\r\n\x00"):
        return None
    match = _VARIABLE.match(raw.strip())
    if match:
        return _variable_name(match.group(1)), None
    if "${" in raw:
        return None
    return None, raw.strip()


def _parse_headers(plan: Plan, parsed: ParsedJson, path: tuple, raw: Any, desired: Desired) -> None:
    if not isinstance(raw, dict):
        _error(plan, parsed, path, f'"{desired.key}": "headers" must be an object of names and values.')
        return
    for name, value in raw.items():
        where = (*path, name)
        if not isinstance(name, str) or not _HEADER_NAME.match(name):
            _error(plan, parsed, where, f'"{desired.key}": a header name may use letters, digits and "-" only.')
            continue
        if name.lower() == "authorization":
            inner = _BEARER.match(value.strip()) if isinstance(value, str) else None
            parts = _slot_value(inner.group(1)) if inner else None
            if parts is None:
                _error(plan, parsed, where, f'"{desired.key}": Authorization must be "Bearer <key>" or "Bearer ${{VARIABLE}}".')
                continue
            desired.token = Slot(header=None, reference=parts[0], literal=parts[1])
            continue
        if desired.header is not None:
            _error(plan, parsed, where, f'"{desired.key}": only one custom header per server is supported.')
            continue
        parts = _slot_value(value)
        if parts is None:
            _error(plan, parsed, where, f'"{desired.key}": the value of "{name}" must be a key or "${{VARIABLE}}".')
            continue
        desired.header = Slot(header=name, reference=parts[0], literal=parts[1])


async def _parse_server(
    plan: Plan, parsed: ParsedJson, path: tuple, key: Any, raw: Any,
    vendors_by_url: dict[str, McpCatalogueEntryTable], builtin_ids: set[str],
) -> Desired | None:
    if not isinstance(key, str) or not key.strip() or len(key.strip()) > _NAME_MAX or any(ord(c) < 0x20 for c in key):
        _error(plan, parsed, path, f"A server name must be 1–{_NAME_MAX} characters.")
        return None
    name = key.strip()
    if name.lower() in builtin_ids:
        _error(plan, parsed, path, f'"{name}" is built into the app: switch it on or off in the list instead.')
        return None
    if not isinstance(raw, dict):
        _error(plan, parsed, path, f'"{name}" must be an object with a "url".')
        return None
    stdio = _STDIO_FIELDS & raw.keys() or raw.get("type") == "stdio"
    if stdio:
        _error(plan, parsed, path, f'"{name}": {_STDIO_MESSAGE}')
        return None
    unknown = sorted(str(k) for k in raw.keys() - _SERVER_FIELDS)
    if unknown:
        _error(plan, parsed, (*path, unknown[0]), f'"{name}": unknown field "{unknown[0][:40]}".')
        return None
    kind = raw.get("type", "http")
    if kind not in _HTTP_TYPES and kind != "sse":
        _error(plan, parsed, (*path, "type"), f'"{name}": type must be "http" or "sse".')
        return None
    if "url" in raw and "serverUrl" in raw:
        _error(plan, parsed, (*path, "serverUrl"), f'"{name}": give "url" or "serverUrl", not both.')
        return None
    url_field = "url" if "url" in raw else "serverUrl"
    url = raw.get(url_field)
    if not isinstance(url, str) or not url.strip():
        _error(plan, parsed, path, f'"{name}" needs a "url".')
        return None
    try:
        checked = await check_url(url)
    except McpUrlError as exc:
        _error(plan, parsed, (*path, url_field), f'"{name}": {exc.message}')
        return None
    vendor = vendors_by_url.get(checked.url.rstrip("/"))
    desired = Desired(
        key=name, line=parsed.line(path), url=vendor.url if vendor else checked.url,
        transport="sse" if kind == "sse" else "streamable_http", catalogue_id=vendor.id if vendor else None,
    )
    if "headers" in raw:
        _parse_headers(plan, parsed, (*path, "headers"), raw["headers"], desired)
    if vendor is not None and desired.header is not None:
        _error(plan, parsed, (*path, "headers"), f'"{name}": {vendor.display_name} takes an Authorization header only.')
        return None
    return desired


def _match(plan: Plan, parsed: ParsedJson, rows: list[UserMcpServerTable], builtin_ids: set[str]) -> None:
    """Pair each wanted server with the row it is (by catalogue id, id, name, then URL for a rename)."""
    by_id = {row.server_id: row for row in rows}
    remote = [row for row in rows if row.kind == registry.KIND_REMOTE]
    by_name = {(row.display_name or row.server_id).strip().lower(): row for row in remote}
    taken: set[str] = set()
    for desired in plan.desired:
        if desired.catalogue_id is not None:
            desired.server_id = desired.catalogue_id
            desired.existing = by_id.get(desired.catalogue_id)
        else:
            new_id = registry.remote_server_id(desired.key)
            row = by_name.get(desired.key.lower()) or (
                by_id.get(new_id) if by_id.get(new_id) is not None and by_id[new_id].kind == registry.KIND_REMOTE else None)
            desired.existing = row
            desired.server_id = row.server_id if row is not None else new_id
        if desired.existing is not None:
            taken.add(desired.existing.server_id)
    for desired in plan.desired:
        if desired.existing is None and desired.catalogue_id is None:
            candidates = [row for row in remote if row.server_id not in taken and (row.url or "") == desired.url]
            if len(candidates) == 1:
                desired.existing = candidates[0]
                desired.server_id = candidates[0].server_id
                desired.renamed_from = candidates[0].display_name or candidates[0].server_id
                taken.add(candidates[0].server_id)
    seen: dict[str, Desired] = {}
    for desired in plan.desired:
        clash = desired.server_id in seen or (
            desired.existing is None and desired.server_id in by_id and desired.server_id not in taken)
        if clash or registry.server_slug(desired.server_id) in registry.RESERVED_IDS:
            plan.errors.append(McpConfigError(
                line=desired.line, message=f'"{desired.key}": another server already has this name.'))
        seen[desired.server_id] = desired
    plan.removals = [row for row in rows if row.server_id not in taken and row.server_id not in builtin_ids]


def _slot_notes(
    plan: Plan, desired: Desired, slot: Slot | None, variable: str, saved: bool, provided: set[str], notes: list[str],
) -> None:
    """The review lines (and needed variables) of one credential slot."""
    if slot is None:
        if saved:
            notes.append(f"Removes the saved key ${{{variable}}}.")
            plan.secret_writes = True
        return
    if slot.literal is not None:
        notes.append(f"Saves the key pasted in the file as ${{{variable}}}; the file shows the variable from now on.")
        plan.secret_writes = True
        return
    reference = slot.reference or variable
    if reference in provided:
        notes.append(f"Saves the value you entered for ${{{reference}}}" + (
            f" as ${{{variable}}}." if reference != variable else "."))
        plan.secret_writes = True
    elif saved:
        if reference != variable:
            notes.append(f"${{{reference}}} is this server's saved key ${{{variable}}}.")
    else:
        notes.append(f"${{{reference}}} is not saved yet: enter its value, or the server is added as Key needed.")
        if reference not in plan.needs_variables:
            plan.needs_variables.append(reference)


def _review(plan: Plan, entries: dict[str, McpCatalogueEntryTable],
            metas: dict[str, user_secrets.UserSecretMeta], provided: set[str]) -> None:
    for desired in plan.desired:
        row = desired.existing
        notes: list[str] = []
        token_var = registry.token_variable(desired.server_id)
        token_saved = registry.var_purpose(desired.server_id, token_var) in metas if row is not None else False
        _slot_notes(plan, desired, desired.token, token_var, token_saved, provided, notes)
        old_header = row.auth_header if row is not None else None
        new_header = desired.header.header if desired.header is not None else None
        if old_header and old_header != new_header:
            variable = registry.header_variable(desired.server_id, old_header)
            if registry.var_purpose(desired.server_id, variable) in metas:
                notes.append(f"Removes the saved key ${{{variable}}}.")
                plan.secret_writes = True
        if desired.header is not None:
            variable = registry.header_variable(desired.server_id, desired.header.header or "")
            saved = row is not None and old_header == new_header and registry.var_purpose(desired.server_id, variable) in metas
            _slot_notes(plan, desired, desired.header, variable, saved, provided, notes)
        if row is None:
            vendor = entries.get(desired.catalogue_id or "")
            notes.insert(0, (f"Adds {vendor.display_name} from the catalogue." if vendor else "Adds this server.")
                         + " Its tools start off on every agent, with Ask first on.")
            if desired.token is None and desired.header is None:
                notes.append("Tested when applied; if it asks you to sign in, it is added as Connect needed.")
            plan.changes.append(McpConfigChange(server=desired.key, action="add", notes=notes))
            continue
        if desired.renamed_from:
            notes.insert(0, f'Renamed from "{desired.renamed_from}".')
        elif row.kind == registry.KIND_REMOTE and (row.display_name or "") != desired.key:
            notes.insert(0, f'Renamed from "{row.display_name or row.server_id}".')
        if row.kind == registry.KIND_REMOTE and (row.url or "") != desired.url:
            notes.insert(0, "Its URL changes: the server is tested again and its tools reviewed again.")
        if notes:
            plan.changes.append(McpConfigChange(server=desired.key, action="change", notes=notes))
    for row in plan.removals:
        notes = ["Removed, with its saved keys and its per-agent tool choices."]
        if any(purpose.startswith(registry.secret_prefix(row.server_id)) for purpose in metas):
            plan.secret_writes = True
            if row.auth_type == registry.AUTH_OAUTH:
                notes.append("Its sign-in is revoked at the provider.")
        plan.changes.append(McpConfigChange(server=_render_key(row), action="remove", notes=notes))


async def plan_config(db: AsyncSession, user_id: str, text: str, provided: set[str]) -> Plan:
    """Review ``text`` against the user's registry; nothing is stored."""
    plan = Plan()
    try:
        parsed = parse_with_lines(text)
    except JsonSyntaxError as exc:
        plan.errors.append(McpConfigError(line=exc.line, message=f"This is not valid JSON: {exc.message}."))
        return plan
    document = parsed.value
    if not isinstance(document, dict):
        plan.errors.append(McpConfigError(line=1, message='The file must be an object with "mcpServers".'))
        return plan
    for path in parsed.duplicates:
        _error(plan, parsed, path, f'"{str(path[-1])[:80]}" appears twice.')
    if "mcpServers" in document and "servers" in document:
        _error(plan, parsed, ("servers",), 'Use "mcpServers" or "servers", not both.')
        return plan
    root_key = "mcpServers" if "mcpServers" in document else "servers" if "servers" in document else None
    for extra in sorted(str(k) for k in document.keys() - {"mcpServers", "servers", "inputs"}):
        _error(plan, parsed, (extra,), f'Unknown field "{extra[:40]}".')
    if root_key is None:
        plan.errors.append(McpConfigError(line=1, message='The file needs an "mcpServers" object.'))
        return plan
    servers = document[root_key]
    if not isinstance(servers, dict):
        _error(plan, parsed, (root_key,), f'"{root_key}" must be an object of servers.')
        return plan

    entries = await registry.catalogue(db)
    rows = await registry.user_rows(db, user_id)
    builtin_ids = {row.server_id for row in rows if registry.is_builtin(row, entries.get(row.catalogue_id or ""))}
    builtin_ids |= {entry.id for entry in entries.values() if entry.kind == registry.ENTRY_BUILTIN}
    vendors_by_url = {
        (entry.url or "").rstrip("/"): entry for entry in entries.values()
        if entry.kind == registry.ENTRY_VENDOR and entry.url
    }
    builtin_rows = sum(1 for row in rows if row.server_id in builtin_ids)
    if len(servers) + builtin_rows > settings.mcp.max_servers_per_user:
        _error(plan, parsed, (root_key,), f"You can have up to {settings.mcp.max_servers_per_user} MCP servers.")
        return plan
    for key, raw in servers.items():
        desired = await _parse_server(plan, parsed, (root_key, key), key, raw, vendors_by_url, builtin_ids)
        if desired is not None:
            plan.desired.append(desired)
    if plan.errors:
        return plan
    _match(plan, parsed, rows, builtin_ids)
    if plan.errors:
        return plan
    metas = {m.purpose: m for m in await user_secrets.list_meta(db, user_id=user_id, purpose_prefix=f"{registry.SCOPE}:")}
    _review(plan, entries, metas, provided)
    return plan


async def preview(db: AsyncSession, user_id: str, text: str) -> McpConfigPreview:
    """``POST …/config/preview``: the review. Never echoes a key; stores nothing."""
    plan = await plan_config(db, user_id, text, provided=set())
    if plan.errors:
        return McpConfigPreview(errors=plan.errors)
    return McpConfigPreview(
        changes=plan.changes, needs_variables=plan.needs_variables,
        needs_step_up=plan.secret_writes or bool(plan.needs_variables),
    )


# ---------------------------------------------------------------------------
# Apply
# ---------------------------------------------------------------------------
def _slot_value_for(slot: Slot | None, variables: dict[str, str]) -> str | None:
    """The plaintext a slot brings in this apply (a pasted literal or an entered value)."""
    if slot is None:
        return None
    if slot.literal is not None:
        return slot.literal
    return variables.get(slot.reference or "") or None


async def _saved_value(db: AsyncSession, user_id: str, server_id: str, variable: str) -> str | None:
    return await user_secrets.read_for_call(
        db, user_id=user_id, purpose=registry.var_purpose(server_id, variable), reason="test")


async def _probe_headers(db: AsyncSession, user_id: str, desired: Desired, variables: dict[str, str]) -> dict[str, str] | None:
    """The headers to test a new or moved server with; None when a key it needs is missing."""
    headers: dict[str, str] = {}
    if desired.token is not None:
        value = _slot_value_for(desired.token, variables) or (
            await _saved_value(db, user_id, desired.server_id, registry.token_variable(desired.server_id))
            if desired.existing is not None else None)
        if not value:
            return None
        headers["Authorization"] = f"Bearer {value}"
    if desired.header is not None and desired.header.header:
        variable = registry.header_variable(desired.server_id, desired.header.header)
        value = _slot_value_for(desired.header, variables) or (
            await _saved_value(db, user_id, desired.server_id, variable) if desired.existing is not None else None)
        if not value:
            return None
        headers[desired.header.header] = value
    return headers


async def _write_slot(db: AsyncSession, user_id: str, server_id: str, variable: str,
                      slot: Slot | None, variables: dict[str, str]) -> None:
    value = _slot_value_for(slot, variables)
    if value:
        await user_secrets.put(db, user_id=user_id, purpose=registry.var_purpose(server_id, variable), value=value)


async def apply(
    db: AsyncSession, user_id: str, ctx: AuthContext, text: str, variables: dict[str, str]
) -> McpConfigView:
    """``PUT …/config``: apply the edited file in one transaction (nothing on any error)."""
    plan = await plan_config(db, user_id, text, provided={k for k, v in variables.items() if v})
    if plan.errors:
        first = plan.errors[0]
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail={
            "code": "invalid_config",
            "message": (f"Line {first.line}: " if first.line else "") + first.message,
            "errors": [error.model_dump() for error in plan.errors],
        })
    if plan.secret_writes:
        await mcp_servers.require_window(ctx)
    entries = await registry.catalogue(db)

    # Tests first (outside the transaction's writes, in parallel): new servers
    # and servers whose URL changes.
    to_probe: list[tuple[Desired, dict[str, str]]] = []
    try:
        for desired in plan.desired:
            moved = desired.existing is not None and desired.existing.kind == registry.KIND_REMOTE \
                and (desired.existing.url or "") != desired.url
            if desired.existing is None or moved:
                headers = await _probe_headers(db, user_id, desired, variables)
                if headers is not None and settings.mcp.enabled:
                    to_probe.append((desired, headers))
    except user_secrets.UserSecretsError as exc:
        raise exc.to_http() from exc
    results: dict[str, ProbeResult] = {}
    if to_probe:
        outcomes = await asyncio.gather(*(mcp_servers.probe_if_enabled(d.url, h) for d, h in to_probe))
        results = {d.server_id: r for (d, _), r in zip(to_probe, outcomes) if r is not None}

    added = changed = 0
    try:
        for row in plan.removals:
            await mcp_servers.delete_server(db, user_id, row, builtin=False)
        for desired in plan.desired:
            now = registry.utcnow()
            row = desired.existing
            entry = entries.get(desired.catalogue_id or "")
            result = results.get(desired.server_id)
            if row is None:
                row = UserMcpServerTable(
                    user_id=user_id, server_id=desired.server_id,
                    kind=registry.KIND_CATALOGUE if entry else registry.KIND_REMOTE,
                    catalogue_id=entry.id if entry else None,
                    display_name=entry.display_name if entry else desired.key,
                    url=None if entry else desired.url, enabled=True, trusted=False, health="unknown",
                    auth_type=registry.AUTH_NONE, installed_at=now, created_at=now, updated_at=now,
                )
                db.add(row)
                added += 1
            else:
                changed += 1
                if row.kind == registry.KIND_REMOTE:
                    row.display_name = desired.key
                    if (row.url or "") != desired.url:
                        row.url = desired.url
                        if result is None:
                            row.tools_snapshot, row.tools_hash, row.health = None, None, "unknown"
                row.updated_at = now
            await _apply_slots(db, user_id, row, desired, variables)
            row.auth_type = _auth_type(row, desired, entry, result)
            if result is not None:
                registry.record_probe(row, result, fresh=True)
        await db.commit()
    except user_secrets.UserSecretsError as exc:
        await db.rollback()
        raise exc.to_http() from exc
    logger.info("mcp_config_applied", "Applied an edited mcp.json", added=added, changed=changed,
                removed=len(plan.removals), user_ref=hash_identifier(user_id))
    return await render(db, user_id, ctx.id)


async def _apply_slots(db: AsyncSession, user_id: str, row: UserMcpServerTable, desired: Desired,
                       variables: dict[str, str]) -> None:
    """Save, keep or remove the server's keys as the file wants them."""
    token_var = registry.token_variable(row.server_id)
    if desired.token is None:
        await user_secrets.remove(db, user_id=user_id, purpose=registry.var_purpose(row.server_id, token_var))
    else:
        await _write_slot(db, user_id, row.server_id, token_var, desired.token, variables)
    new_header = desired.header.header if desired.header is not None else None
    if row.auth_header and row.auth_header != new_header:
        await user_secrets.remove(
            db, user_id=user_id,
            purpose=registry.var_purpose(row.server_id, registry.header_variable(row.server_id, row.auth_header)))
    row.auth_header = new_header
    if desired.header is not None and new_header:
        await _write_slot(db, user_id, row.server_id, registry.header_variable(row.server_id, new_header),
                          desired.header, variables)


def _auth_type(row: UserMcpServerTable, desired: Desired, entry: McpCatalogueEntryTable | None,
               result: ProbeResult | None) -> str:
    if desired.token is not None:
        return registry.AUTH_TOKEN
    if desired.header is not None:
        return registry.AUTH_HEADER
    if entry is not None:
        return entry.auth_type
    if row.auth_type == registry.AUTH_OAUTH or (result is not None and result.error_code == "oauth_required"):
        return registry.AUTH_OAUTH
    return registry.AUTH_NONE


__all__ = ["Plan", "apply", "plan_config", "preview", "render"]
