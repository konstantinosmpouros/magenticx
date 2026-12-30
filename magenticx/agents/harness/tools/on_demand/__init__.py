"""Tools on demand: a fixed tool list, and everything else one step away (plan 59).

``names`` has the three tools' names and how a call through ``use_tool`` reads;
``catalogue`` what a run can reach; ``tools`` the three tools. Only the names
are here: the stream and the tool roster need them, and the catalogue imports
from what those are built on.
"""
from harness.tools.on_demand.names import (
    DISCOVER_TOOLS_NAME,
    LOAD_TOOLS_NAME,
    USE_TOOL_NAME,
    real_call,
    streamed_name,
)

__all__ = ["DISCOVER_TOOLS_NAME", "LOAD_TOOLS_NAME", "USE_TOOL_NAME", "real_call", "streamed_name"]
