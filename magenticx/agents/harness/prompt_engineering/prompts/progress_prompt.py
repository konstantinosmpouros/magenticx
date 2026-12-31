"""When the agent writes to the user between tool calls: hardly ever.

Without guidance a model tends to go silent through every tool call and
delegation and speak only once, at the end. In the chat that reads as a wall
of tool rows with no explanation of why each one ran. Told to speak after each
group of calls, it cut its work into many small rows with a sentence between
them, and the finished answer was long to read. So this section asks for one
sentence before the work and the answer after it, and names the only two things
worth a sentence in between.

The wording was measured on a small model (Claude Haiku 5.5). "Speak at the main
points" did not hold: it took each round of a search for a main point, and a
changed plan for each tool that failed. Saying how many texts a normal turn has
did hold, with examples of the sentences to leave out.

It also says what becomes of them. Everything the agent writes stays in view in
the finished answer; only its thoughts and tool calls fold, each
stretch of them into one short row ("Worked for 9s · 3 MCP tools",
``agentic_ui``'s ``workedRow.ts``). So the updates are part of what the user
reads, and each one ends a row: few and short, so that a row gathers a whole
part of the work, and the result once, whole, at the end, after the last
sub-agent has reported (``capabilities_prompt`` says how a turn goes until then).

Gated on ``narrate_progress``: every deep agent run in a conversation. A
background task (``is_subagent``) narrates too, for its task panel, in its own
wording: its last message is the result handed back to its parent, not an
answer in the user's chat. When not to use tools at all is the working
method's (``method_prompt``), so neither wording repeats it.
"""
from __future__ import annotations

from harness.prompt_engineering.context import PromptContext

_HEADER = "## When to Write Between Tool Calls"

#: The rule and its few exceptions, first in both wordings. The examples of what
#: to leave out are sentences small models wrote when the rule had none.
_QUIET = """\
**Make your tool calls without any text beside them.** Each text you write
between them breaks your work into one more piece. A normal turn has two texts:
one sentence before the first tool call, saying what you are going to do, and
the final answer, even when there are twenty tool calls between them. Only two
things are worth one more sentence in the middle:

- **You move on to a different kind of work:** the research is over and you start
  writing the document. Research is one kind of work until it ends, however many
  rounds it takes.
- **You hand work to a sub-agent:** what, and to whom.

Between two rounds of the same work write nothing. What you found so far, what
is confirmed, what is still missing, what you check next and which tool failed
are notes to yourself: keep them in your thinking and make the next call. Never
write sentences like "The first results show…", "X is confirmed, I still need Y",
"Sources disagree, so I'll check…" or "That search is down, so I'll use another"."""

_BODY = f"""\
The user watches the chat live, and every text you write stays in your finished
answer; your thoughts and tool calls fold into one short row between two texts.

{_QUIET}

**At the end**, finish every step first, your to-do list and your sub-agents
included, then give the complete answer in one piece, as the last thing you
write. It stands on its own: every part the user asked for is in it in full.

Write in the user's language, without filler such as "Let me now…" or "Great!"
and without restating the request."""


#: For a background sub-agent task. The user follows it in its task panel; its
#: final message is not a chat answer but the result its parent receives.
_SUBAGENT_BODY = f"""\
You are a sub-agent working in the background. The user can follow you live in
your task panel, where your texts appear and your thoughts and tool calls fold
into one short row between two of them.

{_QUIET}

**Your final message is your result**: it is handed back to the agent that
started you, which sees nothing else. Make it complete and self-contained, in
the format you were asked for, with the source or file behind each key claim
and what is still open.

Write in the language of your task, without filler such as "Let me now…"."""


def progress_prompt(context: PromptContext) -> str:
    """The narrate-your-work block for this run. Empty when it is off."""
    if not context.narrate_progress:
        return ""
    if context.is_subagent:
        return f"{_HEADER}\n\n{_SUBAGENT_BODY}"
    return f"{_HEADER}\n\n{_BODY}"


__all__ = ["progress_prompt"]
