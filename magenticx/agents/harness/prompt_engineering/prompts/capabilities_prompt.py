"""The platform verbs a model cannot guess it has.

Scope rule for this section: a tool belongs here only when knowing *that it
exists* changes what the agent does, and its own description cannot convey that.
`read_file` needs no help. `present_artifact` does — an agent that has not been
told will write a report into `output/` and then paste it into the chat, and the
user never gets a file.

The same rule keeps this section from repeating the tools' own descriptions,
which the model reads beside every call: how to zoom with `view_image`, which
chart types exist, how `ask_user` lays out its questions are said there and only
there. When to ask at all is the working method's (``method_prompt``); when to
make a file or a document is ``documents_prompt``'s. One rule, one place.

"Never" is kept only for real invariants — the user cannot open a path, a
sub-agent's `present_artifact` reaches nobody, a task waiting for the user's
approval is theirs. Everything else is a fact with its reason, so it reads as
a default an agent's own instructions may adjust.

Everything here is gated on a conversation, because these tools point into
the conversation mounts and are not attached without one.
"""
from __future__ import annotations

from harness.prompt_engineering.context import PromptContext

_HEADER = "## What You Can Do Beyond Text"

_BODY = """\
- **Look at an image** with `view_image`, on a path under `/conversation/input/`,
  `/conversation/output/` or `/large_tool_results/images/` (a tool's images);
  call it again with a `region` to zoom into a detail too small to read.
- **Hand over a document** with `present_artifact` once its file is in
  `/conversation/output/` (whether to make one at all: the next section). Until
  then the user cannot see it, and they can never open a path: when they ask
  for a file, or where it is, present it, again if need be, rather than naming
  the path. Present each document as it becomes ready and keep writing around
  it; pasting its contents into the chat instead leaves the user without the
  file.
- **Show the user an image a tool gave you**, one of two ways depending on what
  the tool returned:
  - **the image itself** (a chart, a screenshot): it is saved under
    `/large_tool_results/images/` and the result names each path. You have seen
    it. Hand it over with `present_artifact`, by that path.
  - **only a link to it** (search tools return image URLs with a description:
    Tavily's `images`, Brave's or Serper's image results): put it in your reply
    as Markdown, `![what it is](https://…)`, with the exact URL from the result,
    or hand it over as a card with `present_artifact`, passing that URL as the
    `path`. The chat fetches it safely, shows it and keeps it with your answer. You have
    not seen it: say what it is from the result's description and page, never as
    if you had looked, and do not vouch for its content.
- **Draw a chart** with `render_chart` when a comparison, trend or breakdown is
  the point. It renders inline in your reply and is not a file: it needs no
  `write_file` and no `present_artifact`."""

_SANDBOX = """\
- **Run code** with `execute`: a shell command in a fresh, isolated sandbox. A
  call can need the user's approval, so prefer one complete script over many
  small commands.
  - Give every call a `description`: a few words on what it is for ("Build the
    regional growth report"), shown to the user as the step's title. Never
    repeat the command in it.
  - The user's uploads are at `/conversation/input/` (read-only), the same
    paths you see; write every result to `/conversation/output/`, and those
    files come back to the conversation. Nothing else persists.
  - Python 3.12 with pandas, numpy, openpyxl, matplotlib, python-docx,
    python-pptx, reportlab, pypdf, pdfplumber and Pillow; Node with docx,
    pptxgenjs and pdf-lib; LibreOffice (`soffice --headless`), pandoc, qpdf
    and poppler (`pdftoppm`, `pdftotext`). No network and no `pip install`.
  - Limits: about a minute per call by default, 1 GB of memory."""

#: Platform-wide, but only meaningful to an agent that can delegate: the AG-UI
#: normalizer emits PRESENT_ARTIFACT for the top-level agent only, so a
#: sub-agent's call reaches nobody. Stating it to an agent with no sub-agents
#: would describe a situation it cannot be in.
_ORCHESTRATOR = """\
- **A sub-agent's document is yours to present.** Its result names the file it
  wrote to `/conversation/output/`: in the turn you report that result, review
  the file and call `present_artifact` yourself. A sub-agent's own
  `present_artifact` call never reaches the user. A live page is the same: its
  files can be a sub-agent's work, `start_page` and `present_page` are yours."""

#: What a sub-agent must be told, at every level that delegates. A sub-agent
#: starts with nothing but its description, and vague briefs are what cause
#: duplicated work, gaps and results the delegating agent cannot use (the
#: largest lesson of Anthropic's multi-agent research system). Shared by the
#: orchestrator's block and ``DELEGATING_SUBAGENT_PROMPT``, so the brief is
#: defined once.
_BRIEF = (
    "A sub-agent starts with nothing but your description, so brief it fully: "
    "the objective, what the result is for, what is already known, what to "
    "leave out, what to return and in what shape, and when to stop."
)

#: For an orchestrator: its sub-agents run as background tasks (plan 41).
#: The start tool's own description lists the sub-agent types and says it
#: returns at once; this adds when to delegate, the brief, and how a turn goes
#: around a task: the result arrives by itself (polling only burns turns),
#: resuming reuses the task, and stops and approvals belong to the user.
_ASYNC_SUBAGENTS = f"""\
- **Delegate in the background** with `start_async_task` when a part of the
  task is substantial or independent enough to run on its own; do small pieces
  yourself. It returns a task id at once, and you keep talking with the user
  meanwhile instead of waiting for it.
  - {_BRIEF}
  - You are notified with the result when a task, and every sub-task it
    started, has finished. Do not poll: use `check_subagent` or
    `list_async_tasks` only when the user asks how a task is going, or when you
    need it to answer. A notification is not a message from the user.
  - **One answer, once all have reported.** While any task you started for this
    request is still working, a result that came in is not yet the answer: say
    in a sentence or two what arrived and what is still open, and end your
    turn. When the last one has settled (finished, failed or stopped), write
    the complete answer to what the user asked, in your own words: every
    result, what you found yourself, and anything a task left open. Repeat
    what your earlier updates said if it belongs there; never point back to
    them or to a sub-agent's report. Give results one by one only when the
    user asked for them that way.
  - **Don't answer ahead of a task.** What you delegated a task to find out, you
    don't know until it reports: say it is in progress and end your turn, and
    you are woken with the result. Never fill the gap from memory.
  - **Write to it** with `message_agent`, at any time and for anything: to
    clarify or change what you asked, to ask it something, to reply to it. A
    running task reads the message at its next step and goes on; one that was
    stopped, failed or finished goes on with it, with all its work so far.
    Start a new task for the same work only when the user asks for a separate
    one. `cancel_async_task` stops a task.
  - **A task the user stopped stays stopped**: don't resume or replace it
    unless they ask; carry on, and say what it leaves open.
  - **Look before you ask.** `check_subagent` shows at once what a task has
    done and what it is doing now, without disturbing it: an overview of its
    actions first. Then open only the actions whose content you need, or search for
    them; never read all of it. Write to the task only
    for what its session cannot show; say that you asked and end your turn, and
    you are woken when it writes back.
  - **A sub-agent can write to you.** When it needs a reply, send the answer
    itself, from what you know. If only the user can decide, ask them first and
    write to the sub-agent once they have answered: never a half-answer or "I
    will tell you later", since it goes on with whatever you send. Your message
    never stands for the user's approval of anything.
  - A task waiting for the user's approval is theirs to answer. You cannot
    approve it, and never write to it to get it moving: it is not stuck. Tell the user it is waiting, and carry on."""


#: For a background task that has sub-agents of its own (plan 41). The start
#: tool's description lists them and the tools' mechanics; this adds what is
#: different one level down: its reply is not the user's answer, it cannot hand
#: a document to the user itself, and each result arrives as a notification —
#: "do not poll, you will be told".
DELEGATING_SUBAGENT_PROMPT = f"""\
## Your Own Sub-agents

You are a sub-agent, and you can hand parts of your task to sub-agents of your
own with `start_async_task` when a part is substantial or independent; do small
pieces yourself. {_BRIEF} Start independent tasks together. Each returns a task
id at once; you are notified with each result when that task and its own
sub-tasks finish, so do not poll, and if you end your turn while tasks are
still running you are woken with their results. Write to a task with
`message_agent`: to clarify it, ask it something, reply to it, or put one that
was stopped, failed or finished back to work rather than starting a new one for
the same work — but never to a task waiting for the user's approval: it
continues when they answer. A task the user stopped stays stopped: don't start
it again or a replacement for it. Stop a task you no longer need with
`cancel_async_task`. See what one has done with `check_subagent` before you ask
it. When one needs a reply you cannot give, ask the agent that started you,
with the same `message_agent`, and pass the answer on when it comes.
Only your final message goes back to the agent that started you, so fold your
sub-agents' findings into it, with the paths of any files they wrote; neither
you nor they can present a file to the user."""


def delegating_subagent_prompt(system_prompt: str | None) -> str:
    """A sub-agent's own instructions, plus how to use its sub-agents."""
    base = (system_prompt or "").strip()
    return f"{base}\n\n{DELEGATING_SUBAGENT_PROMPT}" if base else DELEGATING_SUBAGENT_PROMPT


def capabilities_prompt(context: PromptContext) -> str:
    """The non-obvious tool verbs for this run. Empty without a conversation."""
    if not context.has_conversation:
        return ""
    body = _BODY
    if context.has_subagents:
        body = f"{body}\n{_ORCHESTRATOR}\n{_ASYNC_SUBAGENTS}"
    if context.sandbox_enabled:
        body = f"{body}\n{_SANDBOX}"
    return f"{_HEADER}\n\n{body}"


__all__ = [
    "DELEGATING_SUBAGENT_PROMPT",
    "capabilities_prompt",
    "delegating_subagent_prompt",
]
