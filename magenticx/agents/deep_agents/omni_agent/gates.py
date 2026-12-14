"""Omni's always-gated tools: the calls that pause for the user's approval.

Kept out of the agent class so the Agents tab can read them (via the class's
``hitl_gates``) without building the agent.
"""

HITL_GATED_TOOLS: dict[str, bool] = {
    # Filesystem mutations — anything that writes to disk goes through approval.
    "write_file": True,
    "edit_file": True,
    # Code execution — arbitrary shell / python is always user-approved.
    "execute": True,
    # Subagent delegation — researcher / writer hand-offs require approval so
    # the user can see the prompt before a model spends tokens on it.
    "start_async_task": True,
}
