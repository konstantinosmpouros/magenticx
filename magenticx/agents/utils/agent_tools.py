"""Per-agent tool listing (Agents-tab business logic).

Two kinds of tool, one row shape:

* **builtin** — the prebuilt tools every deep agent has (``harness/tools/builtins.py``).
  Never enable/disable-able: the framework ones are constructed inside
  ``create_deep_agent`` where we cannot reach them, and the native ones are
  governed by the Personalization prefs. Their approval *is* configurable.
* **mcp** — the MCP tools the agent declares in ``agent.yaml``. Both axes
  configurable. The other MCP tools a user can switch on come from their own
  servers, which only the bridge knows (each user's registry), so they are not
  listed here. With MCP off on the deployment (``settings.mcp.enabled``) the
  declared ones are listed unavailable — the same
  ``available``/``unavailableReason`` a builtin without its sandbox gets.

This service reports the **baseline**: what exists, what the agent declares, and
what it gates before any user choice. The user's own choices live in ``chat_db``
and are overlaid by the bridge.

Only deep agents have this model; LangGraph agents return no rows.
"""
from __future__ import annotations

from typing import Dict, List, Optional, Set

from core.settings import settings
from harness.models import default_effort, supported_efforts
from harness.models.slots import ModelSlot
from harness.tools.approval_policy import category_from_hints
from harness.tools.builtins import BUILTIN_TOOLS, builtin_hitl_defaults, resolve_availability
from harness.tools.registry import NATIVE_TOOLS
from schema import AgentModelResponse, AgentToolRow
from utils.agents import resolve_agent_definition
from utils.mcp_tools import build_tool_cache_key


async def _resolve_for_user(agent_slug: str, user_id: str):
    """A platform agent, else one this user authored.

    Platform first is unambiguous: agent creation refuses a slug that collides
    with a platform agent (see ``plans/01-custom-agents-per-user.md``) — and it
    costs no round trip, since the platform lookup is an in-memory dict hit.
    """
    return (
        await resolve_agent_definition(agent_slug)
        or await resolve_agent_definition(agent_slug, user_id)
    )


def _is_deep(definition) -> bool:
    return (definition.manifest or {}).get("type") == "deep agent"


def baseline_gates(definition) -> Set[str]:
    """Tool names gated before the user has any say.

    Three policy layers: builtins that default to gated, the gates a code-defined
    agent class declares, and a spec-driven agent's ``agent.yaml`` ``hitl`` map.
    Keyed by **tool name**, matching ``interrupt_on``.

    Read from the agent *class*, never a built instance — building one needs a
    model and the full mount stack.
    """
    gates = set(builtin_hitl_defaults())
    cls = getattr(definition, "cls", None)
    if cls is not None:
        gates.update(n for n, on in (getattr(cls, "hitl_gates", None) or {}).items() if on)
    spec = getattr(definition, "spec", None)
    if spec is not None:
        gates.update(n for n, on in (spec.hitl or {}).items() if on)
    return gates


def _builtin_rows(gates: Set[str], *, use_memory: bool, search_past_convs: bool) -> List[AgentToolRow]:
    """Prebuilt rows, in roster order. Descriptions for native tools come from
    the registry, which owns them."""
    rows: List[AgentToolRow] = []
    for tool in BUILTIN_TOOLS:
        if not tool.listed:
            continue
        available, reason = resolve_availability(
            tool,
            use_memory=use_memory,
            search_past_convs=search_past_convs,
            has_conversation=True,
            sandbox_enabled=settings.filesystem.sandbox_execution_active,
        )
        native = NATIVE_TOOLS.get(tool.name)
        rows.append(
            AgentToolRow(
                key=tool.name,
                name=tool.name,
                description=tool.description or (native.description if native else ""),
                kind="builtin",
                group=tool.group,
                category=tool.category.value,
                declared=True,
                available=available,
                unavailableReason=reason,
                enabled=True,
                # An ungateable tool — a UX helper (`ask_user`, itself the pause;
                # `present_artifact`, `write_todos`, `render_chart`, the canvas
                # tools) — reports a fixed "off": locked, so no switch is offered.
                approval=tool.gateable and tool.name in gates,
                approvalLocked=tool.locked or not tool.gateable,
            )
        )
    return rows


#: Why a declared MCP tool is unavailable when the deployment runs without MCP.
MCP_DISABLED_REASON = "MCP is not enabled on this deployment"
#: A declared MCP tool's category before any run: its server's hints are read
#: only when a run opens the session, and no hints counts as destructive.
_DECLARED_MCP_CATEGORY = category_from_hints(None, None).value


def _mcp_rows(definition, gates: Set[str]) -> List[AgentToolRow]:
    """The MCP tools the agent declares, sorted by server then name.

    Nothing describes them before a run (there is no MCP catalogue here), so a
    row carries its key and name only. With MCP off the declared tools stay
    listed — the agent keeps them, for a deployment that has MCP — but
    unavailable, so nobody mistakes them for tools this run will get.
    """
    mcp_enabled = settings.mcp.enabled
    rows: Dict[str, AgentToolRow] = {}
    spec = getattr(definition, "spec", None)
    for ref in getattr(spec, "tools", None) or []:
        if getattr(ref, "native", None):
            continue
        key = build_tool_cache_key(ref.server_id or "", ref.tool_name or "")
        name = ref.tool_name or key
        rows[key] = AgentToolRow(
            key=key,
            name=name,
            description="",
            kind="mcp",
            group=ref.server_id or "mcp",
            category=_DECLARED_MCP_CATEGORY,
            declared=True,
            available=mcp_enabled,
            unavailableReason=None if mcp_enabled else MCP_DISABLED_REASON,
            enabled=True,
            approval=name in gates,
            approvalLocked=False,
        )
    return sorted(rows.values(), key=lambda r: (r.group.lower(), r.name.lower()))


async def list_agent_tools(
    user_id: str,
    agent_slug: str,
    *,
    use_memory: bool = True,
    search_past_convs: bool = False,
) -> Optional[List[AgentToolRow]]:
    """Every tool this agent can have, or ``None`` when the agent is unknown.

    ``use_memory`` / ``search_past_convs`` are the caller's preferences; they
    decide whether two native builtins are present for this user, and are passed
    in because this service does not own them.
    """
    definition = await _resolve_for_user(agent_slug, user_id)
    if definition is None:
        return None
    if not _is_deep(definition):
        return []

    gates = baseline_gates(definition)
    return _builtin_rows(
        gates, use_memory=use_memory, search_past_convs=search_past_convs
    ) + _mcp_rows(definition, gates)


def _main_model_spec(definition) -> str | None:
    """A deep agent's main ``provider:model``: its spec's (YAML), else its class's."""
    spec = getattr(definition, "spec", None)
    main = getattr(getattr(spec, "model", None), "main", None)
    if isinstance(main, str) and main:
        return main
    cls = getattr(definition, "cls", None)
    hook = getattr(cls, "main_model_spec", None)
    value = hook() if callable(hook) else None
    return value if isinstance(value, str) and value else None


async def agent_model_info(user_id: str, agent_slug: str) -> AgentModelResponse | None:
    """The agent's main model and the efforts it accepts, or ``None`` when the agent is unknown.

    Only a deep agent gets efforts: the effort rides its middleware, which a
    LangGraph agent's own chains never pass through.
    """
    definition = await _resolve_for_user(agent_slug, user_id)
    if definition is None:
        return None
    if not _is_deep(definition):
        return AgentModelResponse(agentSlug=agent_slug)
    model = _main_model_spec(definition)
    return AgentModelResponse(
        agentSlug=agent_slug,
        model=model,
        efforts=list(supported_efforts(model)),
        defaultEffort=default_effort(model),
    )


async def agent_model_slots(user_id: str, agent_slug: str) -> list[ModelSlot] | None:
    """Every model slot of the agent's tree before any user override (plan 47 §5), or ``None`` when unknown.

    Read from an instance built with no run (no tools, no keys): a slot's
    default never depends on either. An agent that builds no model from a
    slot (a LangGraph agent wiring its own chains) has none.
    """
    definition = await _resolve_for_user(agent_slug, user_id)
    if definition is None:
        return None
    return definition.build(config=None).model_slots()
