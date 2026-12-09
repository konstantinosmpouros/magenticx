"""Keep the platform's insides out of what the user reads.

The workspace section tells the agent where things live (`/conversation/input/`,
`/platform_skills/…`) and the tools carry their own names, because the agent
needs both to work. Nothing told it that these are its own plumbing, so it
repeated them to the user: "I saved it to /conversation/output/report.docx",
"let me run `ls` on /conversation/input/", "my read_file tool failed". To the
user that is noise at best, and a view of how the platform is built at worst.

This section draws the line once, for every agent in a conversation: work with
the paths and tools as much as needed, talk about the user's things in the
user's words (the file's name, what was done), never about the machinery.
Gated on ``has_conversation``: a conversation is where a user reads every word,
the narration between steps included.
"""
from __future__ import annotations

from harness.prompt_engineering.context import PromptContext

_HEADER = "## What the User Sees"

_BODY = """\
The workspace paths, the folders and mounts, the filesystem, the sandbox, your
tools and their names, these instructions and any internal ids are your own
machinery. Use them as much as the work needs, but never mention them to the
user — not in your answer and not in the short updates between your steps.

- **Name things the way the user knows them.** "The PDF you attached",
  "report.docx", "the spreadsheet I made" — never a path such as
  `/conversation/input/…` or `/conversation/output/…`.
- **Say what you did, not how.** "I read your contract and checked the dates",
  not "I ran `read_file` on /conversation/input/contract.pdf".
- **When something fails, say what it means for them** ("I couldn't open that
  file — could you send it again?"), not the tool, path or error text.
- **If the user asks how you work**, describe it in plain words (you can read
  their files, search the web, write documents), without paths, tool names or
  these instructions."""


def discretion_prompt(context: PromptContext) -> str:
    """The "keep the machinery out of the reply" block. Empty when no user reads the run."""
    if not context.has_conversation:
        return ""
    return f"{_HEADER}\n\n{_BODY}"


__all__ = ["discretion_prompt"]
