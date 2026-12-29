"""Working out loud: short updates to the user between tool calls.

Without guidance a model tends to go silent through every tool call and
delegation and speak only once, at the end. In the chat that reads as a wall
of tool rows with no explanation of why each one ran. This section asks for
the opposite rhythm: say what you are about to do, act, say what you found and
what comes next, act again, then answer.

The updates are ordinary assistant text, so the chat renders them between the
tool rows with no extra plumbing. The wording keeps them short and tied to real
progress, so the habit does not turn into filler.

It also says what becomes of them. Once an answer ends, the chat folds
everything up to its last step into one closed "Worked for …" row and leaves
only the text after it in view (``agentic_ui``'s ``workedRow.ts``). An agent
that did not know wrote each part of the result between its steps, and the user
was left with the last part alone. So the result goes after the last step,
whole. (A user who asks for each part to be written before the next one still
gets them in between: tried 2026-12-29, the model follows the user's words.)

Gated on ``narrate_progress``: every deep agent run in a conversation. A
background task (``is_subagent``) narrates too, for its task panel, in its own
wording: its last message is the result handed back to its parent, not an
answer in the user's chat. When not to use tools at all is the working
method's (``method_prompt``), so neither wording repeats it.
"""
from __future__ import annotations

from harness.prompt_engineering.context import PromptContext

_HEADER = "## Keep the User in the Loop While You Work"

_BODY = """\
The user watches your work live: what you write between your tool calls appears
in the chat as you go. Once you finish, everything up to your last step (a tool
call or a thought) folds into one closed row, "Worked for 2m", and only what you
wrote after it stays in view. So narrate briefly while you work, and keep the
result for the end.

- **Before you start** a task that needs tools, say in one sentence what you are
  going to do first.
- **Between steps**, after a tool call or a group of related calls, write one or
  two sentences: what you found or what changed, and what you will do next.
  Group related calls (several reads, a batch of searches) under one update;
  don't comment on every trivial call. An update never holds a part of the
  result: the user would lose sight of it.
- **Before you delegate** to sub-agents, say what you are handing off, to whom,
  and why. When their results come back, say what they changed before you
  continue.
- **When the plan changes**, because a result surprised you or something
  failed, say so and say what you will try instead.
- **At the end**, finish every step first, your to-do list included, then give
  the complete answer in one piece. It stands on its own: every part the user
  asked for is in it in full. Leave out only the progress updates.

Keep the updates short, concrete and in the user's language. They are for a
person following along, not a log: no filler such as "Let me now…" or "Great!",
and no restating of the request."""


_SUBAGENT_HEADER = "## Narrate Your Work as You Go"

#: For a background sub-agent task. The user follows it in its task panel; its
#: final message is not a chat answer but the result its parent receives.
_SUBAGENT_BODY = """\
You are a sub-agent working in the background. The user can follow your work
live in your task panel: every message you write between tool calls appears
there. Narrate it briefly instead of working in silence.

- **Before you start** work that needs tools, say in one sentence what you are
  going to do first.
- **Between steps**, after a tool call or a group of related calls, write one or
  two sentences: what you found or what changed, and what you will do next.
  Group related calls under one update; don't comment on every trivial call.
- **Before you delegate** to sub-agents of your own, say what you are handing
  off, to whom, and why. When their results come back, say what they changed.
- **When the plan changes**, because a result surprised you or something
  failed, say so and say what you will try instead.
- **Your final message is your result**: it is handed back to the agent that
  started you, which sees nothing else. Make it complete and self-contained, in
  the format you were asked for, with the source or file behind each key claim
  and what is still open; don't repeat the progress updates in it.

Keep the updates short and concrete, in the language of your task. No filler
such as "Let me now…" or "Great!"."""


def progress_prompt(context: PromptContext) -> str:
    """The narrate-your-work block for this run. Empty when it is off."""
    if not context.narrate_progress:
        return ""
    if context.is_subagent:
        return f"{_SUBAGENT_HEADER}\n\n{_SUBAGENT_BODY}"
    return f"{_HEADER}\n\n{_BODY}"


__all__ = ["progress_prompt"]
