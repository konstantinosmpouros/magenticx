"""The filesystem middleware every deep agent and sub-agent runs, as under deepagents 0.6.x.

deepagents 0.7 changed three things about its ``FilesystemMiddleware`` that
would change what a run can do, so every stack gets this one instead (passed
in a stack, it replaces deepagents' own by name):

* **No ``delete`` tool.** 0.7 adds a recursive ``delete``; a
  ``CompositeBackend`` always advertises it and ``StoreBackend`` honours it, so
  it would reach ``/memories/`` and ``/skills/``. It stays out until it is a
  deliberate, reviewed addition.
* **Uncapped ``grep``** — 0.7 caps it at 1000 matches by default.
* **The write-deny ladder with sandbox execution.** 0.7 refuses permission
  rules outside the mounted routes once the default backend can execute
  (``/reference{,/**}``, a read-only command's ``/**``), because a shell could
  bypass path rules on the same filesystem. Under 0.6.x the check never ran
  against our backend (a factory then). It stays off: the rules guard the
  agent's file tools on the routes, while ``execute`` is a locked approval gate
  at every depth and runs in the separate sandbox runner: the conversation's
  ``input/`` and ``output/`` travel with the call and only ``output/`` is
  written back (see :mod:`harness.filesystem.sandbox_backend`).

On top of that, ``execute`` takes an optional ``description``: a few words on
what the command is for, which the chat shows as the step's title. It is a
label for the user only and never reaches the shell (see
:meth:`PlatformFilesystemMiddleware._create_execute_tool`).
"""
from typing import Any

from deepagents import FilesystemPermission
from deepagents.middleware.filesystem import ExecuteSchema, FilesystemMiddleware, FilesystemState
from langchain.tools import ToolRuntime
from langchain_core.messages import ToolMessage
from langchain_core.tools import BaseTool
from pydantic import Field

#: The filesystem tools every agent and sub-agent is offered — the 0.6.x set.
FILESYSTEM_TOOLS: tuple[str, ...] = ("ls", "read_file", "write_file", "edit_file", "glob", "grep", "execute")


class DescribedExecuteSchema(ExecuteSchema):
    """deepagents' ``execute`` arguments plus an optional ``description`` for the chat.

    Optional, so a call without it (every call made before it existed, which
    old conversations replay) still validates.
    """

    description: str | None = Field(
        default=None,
        description=(
            "A few words on what this command is for, shown to the user as the step's title "
            "(e.g. 'Build the regional growth report'). Do not repeat the command."
        ),
    )


class PlatformFilesystemMiddleware(FilesystemMiddleware):
    """deepagents' filesystem middleware with the 0.6.x permission handling.

    Reports deepagents' own name, so ``create_deep_agent`` puts it in the
    stock middleware's slot instead of adding a second one.
    """

    @property
    def name(self) -> str:
        """deepagents' name, so name-based replacement swaps the stock one for this."""
        return FilesystemMiddleware.__name__

    def _set_permissions(self, permissions: list[FilesystemPermission] | None) -> None:
        """Keep the rules without 0.7's execution-backend scoping check (see module doc)."""
        self._permissions = list(permissions or [])

    def _create_execute_tool(self) -> BaseTool:
        """deepagents' ``execute`` with :class:`DescribedExecuteSchema` as its arguments.

        The stock tool is kept and called as is, so its name, description,
        timeout checks, ``[Command ... exit code N]`` line and large-output
        eviction stay deepagents' own; only the schema gains ``description``,
        which the wrappers drop before delegating, so it never reaches the
        backend. The HITL gate keys on the unchanged name ``execute``.
        """
        stock = super()._create_execute_tool()
        run, arun = stock.func, stock.coroutine

        def sync_execute(
            command: str,
            runtime: ToolRuntime[None, FilesystemState],
            timeout: int | None = None,
            description: str | None = None,
        ) -> ToolMessage:
            """Run deepagents' sync ``execute``; ``description`` is the chat's label only."""
            return run(command=command, runtime=runtime, timeout=timeout)

        async def async_execute(
            command: str,
            runtime: ToolRuntime[None, FilesystemState],
            timeout: int | None = None,  # noqa: ASYNC109 - forwarded to the stock tool
            description: str | None = None,
        ) -> ToolMessage:
            """Run deepagents' async ``execute``; ``description`` is the chat's label only."""
            return await arun(command=command, runtime=runtime, timeout=timeout)

        return stock.model_copy(
            update={"func": sync_execute, "coroutine": async_execute, "args_schema": DescribedExecuteSchema}
        )


def filesystem_middleware(backend: Any, permissions: list[FilesystemPermission]) -> PlatformFilesystemMiddleware:
    """The filesystem middleware of every stack: ``backend``, ``permissions``, the 0.6.x tools."""
    return PlatformFilesystemMiddleware(
        backend=backend,
        permissions=permissions,
        tools=list(FILESYSTEM_TOOLS),
        grep_max_count=None,
    )
