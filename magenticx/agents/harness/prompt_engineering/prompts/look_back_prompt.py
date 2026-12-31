"""The part of the conversation that was folded away, and when to go back to it.

After a compaction the model has a summary where the messages were. Two things
went wrong without this section: it answered from the summary as if it were the
words themselves, or it asked the user again for what they had already said.
``look_back`` is the way to the words, and this says when it is worth a call.

**Not on a whim.** Most turns after a compaction need nothing from before it, so
each reason to look is a real need and the reasons not to are named beside
them. The two examples draw the line; the tool's description says the same in
short, for the agents that do not get these sections.

The text is the same before and after a compaction, and in every run: a section
that appeared with the first one would throw away the cached prompt.
"""
from __future__ import annotations

from harness.prompt_engineering.context import PromptContext

_HEADER = "## What Was Said Earlier Here"

_INTRO = """\
When this conversation grows long, its older part is folded into a summary at
its top. The words themselves are kept, and `look_back` finds and reads them."""

_WHEN_THE_USER = """\
- **Look back when you need something you can no longer see**: the user refers
  to what was said, shown or done earlier here, or your answer depends on such
  a detail, and the summary does not settle it. Never guess it from the
  summary, and never ask the user for what they already gave you."""

_WHEN_A_TASK = """\
- **Look back when you need something you can no longer see**: a detail of your
  brief, or of what you found or did earlier, that your work depends on and the
  summary does not settle. Never guess it from the summary, and do not do again
  what you already did to learn it."""

_HOW = """\
- **Otherwise don't**: not for what is still in front of you, not when there is
  no summary, not to refresh your memory before you start.
- **One focused search first**, with words that were likely used. Read around
  what it finds only if that is not enough, then go on. If it is not there, say
  so."""

_SAY = """\
- To the user it is "I looked at what we said earlier", never a tool, a file or
  a summary."""

_EXAMPLES = """\
Good: "Use the price we agreed", and the summary has no price: you search for
"price agreed" and use what you find. Bad: they ask for a shorter version of the
answer right above, and you go through the old messages first."""


def look_back_prompt(context: PromptContext) -> str:
    """The section, for a run that has ``look_back``."""
    if not context.can_look_back:
        return ""
    parts = [_WHEN_A_TASK, _HOW] if context.is_subagent else [_WHEN_THE_USER, _HOW, _SAY, f"\n{_EXAMPLES}"]
    return "\n\n".join((_HEADER, _INTRO, "\n".join(parts)))


__all__ = ["look_back_prompt"]
