"""What a slash command is, and how one is read from its ``COMMAND.md``.

A command file is YAML frontmatter plus a Markdown body — the same shape as a
skill's ``SKILL.md``, so one format serves built-in commands and (later) skills
that opt in. For a ``prompt`` command the body is the instruction the model
receives; an ``action`` runs in the app and has no body.

An ``agent`` command (plan 50 §3.8) hands that one turn to another agent,
named in ``agent:`` (``/workflow`` → ``workflow-builder-v1``); its body is the
turn's instruction, exactly as for a prompt command. It is the one kind that
changes who answers, and only to the agent its own file names — the turn still
cannot gain a capability that agent does not have. It may also say how often
one user may start it (``runs-per-hour``, the bridge's limit; 10 when absent),
how long its run may wait on the user (``pause-minutes``: past it the bridge
cancels the paused run; no limit when absent), when a run counts against that
limit (``counts-on``: ``turn`` — every turn on the agent, the default — or
``start``: only when the agent reports its work really started, plan 06's
research) and require a web search server
(``requires: [web_search]``, the only requirement an agent command takes —
plan 06: ``/research``).

```markdown
---
name: code-review
description: Review code without changing anything
kind: prompt
argument-hint: "[what to review]"
requires: []
read-only: true
---
Review the code the user points at…
```
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Literal

import yaml

CommandKind = Literal["action", "prompt", "agent"]
#: When an agent command's run counts against its hourly limit.
CountsOn = Literal["turn", "start"]

#: What a command may require of the agent it runs on. Each maps to a fact the
#: catalog can check: a deep agent (a filesystem and the platform tools), the
#: memory tools (``use_memory``), the past-conversation search
#: (``search_past_convs``), a web search server among the user's MCP servers
#: (``web_search``; plan 06).
Requirement = Literal["deep_agent", "memory", "past_conversations", "web_search"]
_REQUIREMENTS: frozenset[str] = frozenset({"deep_agent", "memory", "past_conversations", "web_search"})
#: The only requirement an ``agent`` command may state (its agent brings the rest).
_AGENT_REQUIREMENTS: frozenset[str] = frozenset({"web_search"})

#: A command name: what follows the ``/``. Lowercase words joined by hyphens.
NAME_PATTERN = re.compile(r"^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$")
_MAX_NAME = 40
_MAX_DESCRIPTION = 160
_MAX_HINT = 60
_MAX_BODY = 8_000

#: The agent an ``agent`` command hands its turn to: a platform agent's slug.
AGENT_SLUG_PATTERN = re.compile(r"^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$")
_MAX_AGENT_SLUG = 64

#: Bounds of an agent command's own limits (``runs-per-hour``, ``pause-minutes``).
MAX_RUNS_PER_HOUR = 100
MAX_PAUSE_MINUTES = 24 * 60

_FRONTMATTER = re.compile(r"\A---\s*\n(.*?)\n---\s*\n?(.*)\Z", re.DOTALL)


class CommandFileError(ValueError):
    """A ``COMMAND.md`` that cannot be a command — raised at load, never at run time."""


@dataclass(frozen=True)
class CommandSpec:
    """One slash command, as the catalog lists it and a run applies it.

    ``read_only`` makes the turn unable to write files (a deny rule over the
    whole filesystem, added to the agent's own) — a command can only ever take
    capabilities away, never add any. ``agent`` is set only on an ``agent``
    command: the slug of the platform agent that answers its turn.
    """

    name: str
    description: str
    kind: CommandKind
    instruction: str = ""
    argument_hint: str = ""
    requires: frozenset[Requirement] = field(default_factory=frozenset)
    read_only: bool = False
    source: str = "builtin"
    agent: str = ""
    #: Runs one user may start per hour (``agent`` commands; ``None`` = the bridge's default).
    runs_per_hour: int | None = None
    #: Longest wait on the user before the bridge cancels the run (``agent`` commands; ``None`` = none).
    pause_minutes: int | None = None
    #: When a run counts against ``runs_per_hour``: every turn, or only the start the agent reports.
    counts_on: CountsOn = "turn"


def _text(meta: dict, key: str, limit: int, *, required: bool = False) -> str:
    value = meta.get(key, "")
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise CommandFileError(f"'{key}' must be text.")
    value = " ".join(value.split())
    if required and not value:
        raise CommandFileError(f"'{key}' is required.")
    if len(value) > limit:
        raise CommandFileError(f"'{key}' is longer than {limit} characters.")
    return value


def _bounded_int(meta: dict, key: str, limit: int) -> int | None:
    """An optional whole number between 1 and ``limit``; ``None`` when the key is absent."""
    value = meta.get(key)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= limit:
        raise CommandFileError(f"'{key}' must be a whole number from 1 to {limit}.")
    return value


def parse_command_md(text: str, *, source: str = "builtin") -> CommandSpec:
    """Read one ``COMMAND.md``. Strict: an unknown kind, requirement or key is an error,
    so a typo can never silently turn a command into a different one."""
    match = _FRONTMATTER.match(text or "")
    if not match:
        raise CommandFileError("Missing the '---' frontmatter block.")
    try:
        meta = yaml.safe_load(match.group(1)) or {}
    except yaml.YAMLError as exc:
        raise CommandFileError(f"Invalid frontmatter: {exc}") from exc
    if not isinstance(meta, dict):
        raise CommandFileError("The frontmatter must be a mapping.")
    unknown = set(meta) - {
        "name", "description", "kind", "argument-hint", "requires", "read-only", "agent",
        "runs-per-hour", "pause-minutes", "counts-on",
    }
    if unknown:
        raise CommandFileError(f"Unknown keys: {', '.join(sorted(unknown))}.")

    name = _text(meta, "name", _MAX_NAME, required=True)
    if not NAME_PATTERN.match(name):
        raise CommandFileError(f"'{name}' is not a command name (lowercase words joined by hyphens).")
    kind = meta.get("kind")
    if kind not in ("action", "prompt", "agent"):
        raise CommandFileError("'kind' must be 'action', 'prompt' or 'agent'.")
    requires = meta.get("requires") or []
    if not isinstance(requires, list) or not set(requires) <= _REQUIREMENTS:
        raise CommandFileError(f"'requires' may only list: {', '.join(sorted(_REQUIREMENTS))}.")
    read_only = meta.get("read-only", False)
    if not isinstance(read_only, bool):
        raise CommandFileError("'read-only' must be true or false.")

    agent = meta.get("agent", "")
    if kind == "agent":
        # The one kind that changes who answers: it must name exactly one
        # platform agent, and it takes nothing away or adds nothing on top of
        # that agent's own tools (no 'requires', no 'read-only').
        if not isinstance(agent, str) or not AGENT_SLUG_PATTERN.match(agent) or len(agent) > _MAX_AGENT_SLUG:
            raise CommandFileError("An agent command names its agent's slug in 'agent'.")
        if not set(requires) <= _AGENT_REQUIREMENTS or read_only:
            raise CommandFileError("An agent command may only require 'web_search', and takes no 'read-only'.")
    elif agent:
        raise CommandFileError("Only an agent command names an 'agent'.")
    runs_per_hour = _bounded_int(meta, "runs-per-hour", MAX_RUNS_PER_HOUR)
    pause_minutes = _bounded_int(meta, "pause-minutes", MAX_PAUSE_MINUTES)
    counts_on = meta.get("counts-on", "turn")
    if counts_on not in ("turn", "start"):
        raise CommandFileError("'counts-on' must be 'turn' or 'start'.")
    if kind != "agent" and (runs_per_hour is not None or pause_minutes is not None or "counts-on" in meta):
        raise CommandFileError("Only an agent command sets 'runs-per-hour', 'pause-minutes' or 'counts-on'.")

    instruction = match.group(2).strip()
    if kind in ("prompt", "agent") and not instruction:
        raise CommandFileError(f"A{'n' if kind == 'agent' else ''} {kind} command needs its instruction as the body.")
    if kind == "action" and (instruction or read_only):
        raise CommandFileError("An action runs in the app: no body, no 'read-only'.")
    if len(instruction) > _MAX_BODY:
        raise CommandFileError(f"The instruction is longer than {_MAX_BODY} characters.")

    return CommandSpec(
        name=name,
        description=_text(meta, "description", _MAX_DESCRIPTION, required=True),
        kind=kind,
        instruction=instruction,
        argument_hint=_text(meta, "argument-hint", _MAX_HINT),
        requires=frozenset(requires),
        read_only=read_only,
        source=source,
        agent=agent if kind == "agent" else "",
        runs_per_hour=runs_per_hour,
        pause_minutes=pause_minutes,
        counts_on=counts_on,
    )
