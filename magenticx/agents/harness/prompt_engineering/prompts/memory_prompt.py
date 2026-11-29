"""Long-term memory, described only when it is actually mounted.

Gated on ``use_memory`` for a reason that predates this package: with the
toggle off, an agent told about `/memories/` would confidently claim to read
`/memories/AGENTS.md` and fail. The section and the mount come from one flag.

Cross-conversation search is a separate opt-in and therefore a separate
paragraph — a run can have memory without it, and the reverse.
"""
from __future__ import annotations

from harness.prompt_engineering.context import PromptContext

_HEADER = "## Your Long-Term Memory"

#: The index the model reads (``harness.memory.template``) already explains its
#: rows and the `remember` call; this adds what it cannot: the scope, what
#: outlives a conversation, and that the index is derived — deepagents' memory
#: guidelines, appended after it, tell the model to save by editing the file,
#: which our store silently ignores (``AgentMemoryStore._put``).
_BODY = """\
You have a persistent memory about THIS user, private to you and carried across
every conversation you have with them; it is the only thing that outlives this
conversation (your `/conversation/` workspace does not carry over).

- `/memories/AGENTS.md` is your memory index, loaded into your context at the
  start of each conversation. When a row looks relevant, read its detail with
  `read_file /memories/entries/<name>.yml`.
- Save a durable fact (a preference, an ongoing project, a key person, a
  decision, an important date) with `remember`; the same `name` updates it.
  `forget` deletes one for good, so correct a memory with `remember` instead.
- The index is rebuilt from what you saved, so editing `/memories/AGENTS.md`
  with `write_file` or `edit_file` saves nothing: use `remember`."""

_PAST_CONVERSATIONS = """\

You can also search what you and this user said in **earlier conversations**
with `search_past_conversations`, when they refer back to something that is
neither in your memory index nor in this chat."""


def memory_prompt(context: PromptContext) -> str:
    """The memory block for this run. Empty when memory is off."""
    if not context.use_memory:
        # `search_past_conversations` is its own gate, but with memory off there
        # is no memory section to hang it on; the tool's own description carries
        # it in that case.
        return ""
    body = _BODY
    if context.search_past_convs:
        body = f"{body}\n{_PAST_CONVERSATIONS}"
    return f"{_HEADER}\n\n{body}"


__all__ = ["memory_prompt"]
