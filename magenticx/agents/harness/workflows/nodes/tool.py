"""``tool`` — call one native tool or one MCP tool with templated args.

The tool is referenced, never defined here: ``{"source": "mcp", "name":
"search_issues"}`` resolves against the MCP tools the run's owner may use,
opened the same way a chat run opens them (``open_mcp_sessions``, one session
per server, through the ``mcp_gateway`` egress proxy), with the owner's MCP
access bundle fetched from the bridge for this workflow run (``POST
/v1/internal/credentials``, held in memory for the call only); ``{"source":
"native", "name": …}`` against the native registry.

Only tools the owner can use without a conversation are reachable:

* MCP — the tools of the servers in the owner's own registry, by their full
  name (``gmail__send_message``, ``utils.mcp_tool_names``). There is no MCP
  catalogue to check a spec against, so the name is resolved when the step runs, and a missing one fails the step
  (``tool_unavailable``). **Choosing the tool is the permission to run it**: the
  step never asks, not even for one that always asks in a chat (sending a mail).
  A tool the user switched off, or a connector on Read only, is not in the bundle;
* native — :data:`WORKFLOW_NATIVE_TOOLS`. Native tools are built per run for a
  user, and most need a conversation (files, charts, artifacts, ``ask_user``)
  or are approval-gated writes (``forget``, ``create_skill``); a workflow has
  neither a conversation nor a per-call approval gate yet, so those stay out
  rather than run ungated. The ``approval`` node is the gate to put in front of
  a side effect.

The call streams as an ordinary tool call (``TOOL_CALL_START`` / ``ARGS`` /
``RESULT`` / ``END``) inside the node's bracket. Output: ``{"result": …}`` —
parsed JSON when the tool returned JSON text, else the text.
"""
from __future__ import annotations

import asyncio
import json
from collections.abc import Mapping
from typing import Any, ClassVar, Literal

from langchain_core.tools import ToolException
from pydantic import BaseModel, ConfigDict, Field

from harness.agui.emitter import send
from harness.tools.registry import NATIVE_TOOLS, NativeToolContext, resolve_native_tool
from harness.workflows.errors import NodeExecutionError
from harness.workflows.nodes.base import (
    ALL_ON_ERROR,
    NodeConfig,
    NodeContext,
    NodeResult,
    WorkflowNode,
)
from harness.workflows.output_shape import JsonSchema
from utils.mcp_access import fetch_background_mcp_access
from utils.mcp_approvals import NOBODY_TO_ASK
from utils.mcp_sessions import open_mcp_sessions
from utils.mcp_tool_names import full_name, tools_named

#: Native tools a workflow may call (see the module docstring for why so few).
WORKFLOW_NATIVE_TOOLS = frozenset({"search_past_conversations"})
DEFAULT_TIMEOUT_SECONDS = 60.0
MAX_TIMEOUT_SECONDS = 300.0
MAX_RESULT_BYTES = 1024 * 1024


class ToolRef(BaseModel):
    """Which tool."""

    model_config = ConfigDict(extra="forbid")

    source: Literal["native", "mcp"]
    name: str = Field(pattern=r"^[A-Za-z0-9_.:/-]{1,128}$")


class ToolConfig(NodeConfig):
    """The tool and its arguments."""

    tool: ToolRef = Field(json_schema_extra={"x-widget": "tool"})
    args: dict[str, Any] = Field(
        default_factory=dict,
        description="Tool arguments; templates allowed",
        json_schema_extra={"x-widget": "tool_args"},
    )


def _jsonable(value: Any) -> Any:
    """A JSON-safe copy (the output is checkpointed and streamed)."""
    return json.loads(json.dumps(value, ensure_ascii=False, default=str))


def normalize_result(result: Any) -> Any:
    """A tool's return value as data: JSON text parsed, MCP text blocks joined."""
    if isinstance(result, tuple) and len(result) == 2:
        result = result[0]  # (content, artifact)
    if isinstance(result, list) and result and all(
        isinstance(block, dict) and block.get("type") == "text" for block in result
    ):
        result = "\n".join(str(block.get("text", "")) for block in result)
    if isinstance(result, str):
        try:
            return json.loads(result)
        except ValueError:
            return result
    return _jsonable(result)


class ToolNode(WorkflowNode):
    """One tool call."""

    kind = "tool"
    label = "Tool"
    group = "tools"
    description = "Calls one MCP tool or allowed native tool with the given arguments."
    Config = ToolConfig
    supports_retry = True
    on_error_modes = ALL_ON_ERROR
    supports_disabled = True
    default_timeout_seconds = DEFAULT_TIMEOUT_SECONDS
    max_timeout_seconds = MAX_TIMEOUT_SECONDS
    output_fields: ClassVar[dict[str, JsonSchema]] = {"result": {"description": "What the tool returned: parsed JSON, or text."}}
    output_payload = "result"
    output_note = "What the tool returned is under `result`: nodes.<id>.output.result, or nodes.<id>.output.result.<field>."

    def validate_semantics(self) -> list[tuple[str, str]]:
        ref = self.config.tool
        # An MCP tool is resolved when the step runs (``_call_mcp``): only the
        # owner's servers, opened for the run, know which tools exist.
        if ref.source == "native" and ref.name not in WORKFLOW_NATIVE_TOOLS:
            allowed = ", ".join(sorted(WORKFLOW_NATIVE_TOOLS))
            return [("tool.name", f"Native tool '{ref.name}' cannot be used in a workflow (allowed: {allowed}).")]
        return []

    async def run(self, state: Mapping[str, Any], ctx: NodeContext) -> NodeResult:
        cfg: ToolConfig = ctx.config
        name = cfg.tool.name
        call_id = f"{ctx.run.run_id}:{ctx.execution_id}"
        send(ctx.writer, [ctx.emitter.tool_call_start(call_id, name), ctx.emitter.tool_call_args(call_id, cfg.args)])
        try:
            async with asyncio.timeout(ctx.timeout_seconds):
                if cfg.tool.source == "native":
                    raw = await self._call_native(name, cfg.args, ctx)
                else:
                    raw = await self._call_mcp(name, cfg.args, ctx)
            result = normalize_result(raw)
            if len(json.dumps(result, ensure_ascii=False).encode("utf-8")) > MAX_RESULT_BYTES:
                raise NodeExecutionError("The tool result is larger than 1 MiB.", code="tool_too_large")
        except TimeoutError as exc:
            self._fail(call_id, ctx)
            raise NodeExecutionError("The tool call timed out.", code="tool_timeout") from exc
        except NodeExecutionError:
            self._fail(call_id, ctx)
            raise
        except Exception as exc:
            # Tool implementations raise anything; the run sees one safe reason.
            self._fail(call_id, ctx)
            raise NodeExecutionError(f"The tool call failed ({type(exc).__name__}).", code="tool_failed") from exc
        output = result if isinstance(result, (str, dict)) else json.dumps(result)
        send(ctx.writer, [ctx.emitter.tool_call_result(call_id, output), ctx.emitter.tool_call_end(call_id)])
        return NodeResult(output={"result": result})

    @staticmethod
    def _fail(call_id: str, ctx: NodeContext) -> None:
        send(ctx.writer, [ctx.emitter.tool_call_result(call_id, "The tool call failed.", error=True),
                          ctx.emitter.tool_call_end(call_id)])

    @staticmethod
    async def _call_native(name: str, args: dict[str, Any], ctx: NodeContext) -> Any:
        # Re-checked at run time: the spec was validated against this list, but
        # the list is the authority, not the stored spec.
        if name not in WORKFLOW_NATIVE_TOOLS or name not in NATIVE_TOOLS:
            raise NodeExecutionError(f"Native tool '{name}' is not available to workflows.", code="tool_unavailable")
        tool = resolve_native_tool(
            name,
            NativeToolContext(
                user_id=ctx.run.owner_user_id,
                agent_slug=f"workflow:{ctx.run.workflow_id}",
                conversation_id=None,
                use_memory=False,
                search_past_convs=True,
                run_id=ctx.run.run_id,
                thread_id=ctx.run.thread_id,
                interactive=False,
            ),
        )
        if tool is None:
            raise NodeExecutionError(f"Native tool '{name}' is not available to this run.", code="tool_unavailable")
        return await tool.ainvoke(args)

    @staticmethod
    async def _call_mcp(name: str, args: dict[str, Any], ctx: NodeContext) -> Any:
        """Open the owner's MCP sessions for this one call and invoke ``name``."""
        bundle = await fetch_background_mcp_access(
            user_id=ctx.run.owner_user_id, workflow_run_id=ctx.run.run_id
        )
        async with open_mcp_sessions(bundle, owner=ctx.run.owner_user_id) as mcp_tools:
            if not mcp_tools.available:
                raise NodeExecutionError("No MCP server is available.", code="tool_unavailable")
            # A step saved before full names were kept may hold what its tool was called in a run then.
            found = tools_named(mcp_tools.tools, name)
            if len(found) > 1:
                found = [tool for tool in found if tool.name == name != full_name(tool)] or found
            if not found:
                raise NodeExecutionError(f"MCP tool '{name}' is not available to this run.", code="tool_unavailable")
            if len(found) > 1:
                raise NodeExecutionError(f"More than one connector has a tool '{name}'. Choose the step's tool again.",
                                         code="tool_ambiguous")
            try:
                return await found[0].ainvoke(args)
            except ToolException as exc:
                if NOBODY_TO_ASK not in str(exc):
                    raise
                # The service's question, not ours: nobody but the user may answer it.
                raise NodeExecutionError(
                    f"The service asks the user itself before '{name}', and nobody can answer while a workflow runs. "
                    "It was not done.", code="service_asks",
                ) from exc
