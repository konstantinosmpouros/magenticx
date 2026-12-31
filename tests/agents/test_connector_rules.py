"""A reviewed connector's tool rules (plan 53): reads that run, guarded tools that always ask.

Pinned here:

* the bundle's ``read_tools`` / ``guarded_tools`` stamp the rule on the run's
  tools by the SERVER's names; a tool in both lists is guarded, any other tool
  has no rule;
* in every mode a guarded tool asks, Autopilot included; a reviewed read runs
  in "Ask before changes" and asks only in "Always ask"; every other MCP tool
  is decided as before, whatever its server's hints say;
* a workflow's Tool step, which cannot ask, neither lists nor calls a guarded tool.
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from harness.tools.approval_policy import ApprovalMode, Snapshot, build_policy
from schema.mcp_access import McpServerAccess
from utils.mcp_sessions import META_KEY, META_RULE, is_guarded, resolve_servers
from schema.mcp_access import McpAccessBundle


def _tool(name: str, rule: str | None = None, *, read_only: bool = False) -> SimpleNamespace:
    metadata = {META_KEY: f"gmail/{name}", "readOnlyHint": read_only, "destructiveHint": False}
    return SimpleNamespace(name=name, metadata={**metadata, **({META_RULE: rule} if rule else {})})


TOOLS = [
    _tool("search_threads", "read", read_only=True),
    _tool("create_draft"),
    _tool("claims_to_read", read_only=True),
    _tool("send_message", "guarded"),
]


@pytest.mark.parametrize(("mode", "asks"), [
    ("always_ask", {"search_threads", "create_draft", "claims_to_read", "send_message"}),
    ("ask_changes", {"create_draft", "claims_to_read", "send_message"}),
    ("ask_selected", {"create_draft", "send_message"}),
    ("autopilot", {"send_message"}),
    (None, {"send_message"}),
])
def test_what_asks_in_each_mode(mode, asks):
    policy = build_policy(TOOLS, builtin_names=[], author_gates={}, legacy_gated={}, context={"approval_mode": mode},
                          approvals={"gmail/create_draft": True})
    snapshot = Snapshot(mode=ApprovalMode.parse(mode), gates={"gmail/create_draft": True})
    assert {tool.name for tool in TOOLS if policy.decide(tool.name, snapshot)[0]} == asks


def test_no_choice_of_the_user_clears_a_guarded_tool():
    policy = build_policy(TOOLS, builtin_names=[], author_gates={}, legacy_gated={}, context={}, approvals={})
    snapshot = Snapshot(mode=ApprovalMode.ASK_SELECTED, gates={"gmail/send_message": False})
    assert policy.decide("send_message", snapshot) == (True, "guarded")


def test_allowed_for_the_chat_never_reaches_a_guarded_tool():
    context = {"approval_mode": "always_ask", "conversation_id": "c1",
               "chat_allowed_tools": ["gmail/send_message", "gmail/create_draft"]}
    policy = build_policy(TOOLS, builtin_names=[], author_gates={}, legacy_gated={}, context=context, approvals={})
    assert policy.decide("send_message", policy.start) == (True, "guarded")
    assert policy.decide("create_draft", policy.start) == (False, "allowed_in_chat")
    offers = {name: config["allowed_decisions"][4:]
              for name, config in policy.interrupt_on([tool.name for tool in TOOLS]).items()}
    assert offers["send_message"] == []
    assert offers["create_draft"] == ["allow_for_chat:gmail/create_draft"]


def test_the_bundle_carries_the_rules_and_an_older_bridges_carries_none():
    access = McpServerAccess(id="gmail", kind="catalogue", url="https://gmailmcp.googleapis.com/mcp/v1",
                             read_tools=["search_threads"], guarded_tools=["send_message"])
    [server] = resolve_servers(McpAccessBundle(servers=[access]))
    assert (server.read_tools, server.guarded_tools) == ({"search_threads"}, {"send_message"})
    [plain] = resolve_servers(McpAccessBundle(servers=[
        McpServerAccess(id="notion", kind="catalogue", url="https://mcp.notion.com/mcp")]))
    assert not plain.read_tools and not plain.guarded_tools


def test_only_a_guarded_tool_is_kept_out_of_tool_steps():
    assert [tool.name for tool in TOOLS if is_guarded(tool)] == ["send_message"]
    assert not is_guarded(SimpleNamespace(name="x", metadata=None))
