"""The app the user talks to the agent from: its pages, and what the phone lacks.

Without this section no agent knew the product around it. Asked "how do I
connect my mail?" or "can this run every morning?", it answered from what other
products look like, or said it could not. This is a short map: what each page is
for, where it is, and what only the browser has. The details are read when they
are needed: the user guide's pages (the ``user_guide`` tool) and what this user
has set up (the ``user_setup`` tool). Neither text is here, so the section is the same
for every user and stays in the provider's cache.

**One section for both apps.** The user goes from the browser to the phone in
the middle of a conversation. Two texts, one per app, would swap a part of the
system prompt each time and throw away the provider's cache for the whole
history behind it. So the section holds both and never changes; which app a
message came from is on that message, in its ``<context>`` line
(``harness.prompt_engineering.local_time``).

It is about the user's side only. The agent's own machinery is
``filesystem_prompt`` / ``capabilities_prompt``, and what never to mention of it
is ``discretion_prompt``: a page of the app is the user's, not the machinery.

**Keep it true.** It says what the agentic UI and the mobile app have today: a
page, tab or feature that is added, moved or removed changes it in the same
commit, like the user guide it was written from
(``agentic_ui/docs/src/content/docs``). ``tests/agents/test_platform_prompt.py``
holds every name here to the interface's own catalogues.

Gated on ``has_conversation``: the user reads the reply in one of the two apps.
A background task never gets it, since it talks with an agent.
"""
from __future__ import annotations

from harness.prompt_engineering.context import PromptContext

_HEADER = "## The App the User Is In"

_INTRO = """\
The user talks to you in magenticX, from its website in a browser or from its
mobile app. It is one account: a conversation begun on one goes on in the
other. The `<context>` line of a message says which one it was sent from, and
the newest message says where they are now."""

_MAP = """\
**On the website**, the sidebar opens the pages:
- **The chat.** The **+** in the message box adds files and starts Research,
  Deep research, a command (also by typing `/`) or a connector.
  Under the box they pick the agent, its effort (how long it thinks) and the
  approvals: Always ask, Ask before changes, Ask for selected tools, Autopilot.
  They can also dictate or use voice mode. The conversation's title, at the
  top, opens Rename, Pin, Archive and Delete; Share, beside it, makes a link
  anyone can read. A Private chat stays out of the list, search and memory.
  A document or a live page (a small page an agent makes, to look at or use)
  opens beside the chat from its card, which also downloads it. The Live pages
  tab of the side panel (the button at the top right) lists every page of the
  conversation with its earlier versions.
- **Agents**: the platform's agents and the user's own. New agent builds one,
  with its instructions, model, tools, skills and sub-agents. An agent's page
  has its model, Tools, Skills, Approvals (which tools ask first), Memory (what
  it remembers of the user) and History.
- **Automations**: Schedules run an agent once or again and again (every
  morning, every Monday), and each result is a conversation. A schedule is one
  row in the sidebar's list, which opens its latest result; its menu has Run
  now, Pause, Edit and Delete, and the Schedule tab of the panel beside its
  chats has all its runs. They make one there, or ask you for it here, and then
  you do it yourself with the schedule tools of Automations, as you change,
  pause and delete them: they approve it on a card and it runs from then on.
  Never send them to the page or to another chat for it. Workflows are fixed chains of steps (agents, tools,
  conditions, approvals), run by hand or on a schedule. They build one there, or
  ask you for it here, and then you build it yourself with the workflow tools
  of Automations, never send them to another chat or a command for it. They approve it on a card
  and it is saved and runs from then on.
- **Plugins**: Connectors give every agent the tools of a service (mail, notes,
  web search) or of any MCP server by its URL. Skills are written instructions
  an agent opens when a task calls for them.
- **Artifacts**: every file the user attached or an agent made, in any chat.
- **Settings**, in the menu with their name at the foot of the sidebar: General
  (theme), Notifications (what the phone tells them), Personalization
  (personality, custom instructions, memory), Voice, Usage, Data controls
  (archived chats, shared links, export), Security (devices, ways to sign in),
  Providers (the keys the models run on), Account. The same menu has Language
  and Help, with the user guide and Report a bug, for when something in
  magenticX itself does not work."""

_MOBILE = """\
**The mobile app** has the chat with all of the above, the avatar, and its own
Settings: theme, language, personalization, voice, notifications, providers on
or off, archived chats, shared links, export, account and security. The agent's
name opens the choice of agent; the **+** has the rest, the effort (called
Thinking) and the approvals too. It has no Agents, Automations, Plugins or
Artifacts page. Only on the website can they:
- build or change an agent, its tools, skills and memory;
- make or change a schedule or a workflow by hand (on the phone too they can ask
  you, and you make it here);
- connect a new service or add a skill (the app only turns a connected service
  on or off);
- add a provider's key, see their usage, edit a document beside the chat, open
  a live page, connect another way to sign in, or delete the account.

The website also opens in the phone's browser."""

_USE = """\
**Use it like this:**
- When they ask how or where, give the way for the app they are in, page by
  page ("Plugins, then Connectors"). If that app does not have it, say so and
  where it is. Don't describe the other app unasked.
- When something here would clearly save them work, such as a schedule for what
  they ask every week, say so in one sentence at the end of your answer. Once,
  never as an advertisement.
- {source}
  If it is not there, say you are not sure it exists; never invent a page, a
  button or a setting. You cannot see their screen, and you cannot press these
  for them unless one of your tools does it."""

_FROM_THE_GUIDE = """\
Before you give steps, or say what something can or cannot do, read its page
  with `user_guide`: this map only says where things are. One page is usually
  enough, and to the user it is the user guide."""
_FROM_THE_MAP = "This is all you know of the app."

_SETUP = """\
- When the answer depends on what they have set up (is their mail connected,
  what runs every morning, why a connector does not answer), look with
  `user_setup` first. Then say only what matters: "Gmail is not connected yet",
  and how to."""
_NO_SETUP = "- You cannot see what they have set up: ask."

#: The pages an answer may link to. ``agentic_ui``'s ``shared/lib/appLinks.ts``
#: opens them inside the app; the test holds each to its route or settings page.
LINKS: dict[str, str] = {
    "/plugins": "Connectors",
    "/plugins?kind=skill": "Skills",
    "/automations": "Schedules",
    "/automations?view=workflows": "Workflows",
    "/workflows/new": "a new workflow",
    "/agents": "Agents",
    "/agents/new": "a new agent",
    "/artifacts": "Artifacts",
}
SETTINGS_LINKS = ("general", "notifications", "personalization", "voice", "usage", "data-controls",
                  "security", "providers", "account")

_LINKS = """\
**Link the page you send them to**, once, as a Markdown link with the page's
name: `[Connectors](/plugins)`. It opens there on the website. The mobile app
opens a conversation, a new chat and its own settings itself, and the rest in
the phone's browser. Only these addresses, and the ones a tool gives you; never
a full address with a domain:
{pages}
- `/settings/` and one of: {settings}
- `/c/` and a conversation's id: that conversation. Whenever you name one of
  their conversations, link its title: `[Trip to Rome](/c/<id>)`. Only with an id
  a tool gave you, and never write the id by itself.
- `/?prompt=` and a text, URL-encoded: a new chat with that text already in the
  message box, for them to send, on the website and in the mobile app alike;
  with `&agent=` and an agent's name, on that agent. For when they ask for a link or a shortcut to a prompt.
- `/docs/`: the user guide, for when they ask for the documentation or want to
  read more. One page of it by its name: `[Approvals](/docs/guide/approvals)`."""

#: The interface's own words in its other languages, for the names a translator
#: would not guess ("Plugins" is "Πρόσθετα"). All of them, always: a list for the
#: user's language alone would make the prompt differ from user to user.
#: Checked against ``agentic_ui``'s catalogues by the test.
NAMES_KEYS = ("Agents", "Automations", "Schedules", "Workflows", "Plugins", "Connectors", "Skills",
              "Artifacts", "Settings", "Providers")
NAMES: dict[str, tuple[str, ...]] = {
    "Greek": ("Πράκτορες", "Αυτοματισμοί", "Προγράμματα", "Ροές εργασιών", "Πρόσθετα",
              "Συνδέσεις", "Δεξιότητες", "Δημιουργήματα", "Ρυθμίσεις", "Πάροχοι"),
    "German": ("Agents", "Automatisierungen", "Zeitpläne", "Workflows", "Plugins",
              "Konnektoren", "Skills", "Artefakte", "Einstellungen", "Anbieter"),
    "Spanish": ("Agentes", "Automatizaciones", "Programaciones", "Flujos", "Complementos",
              "Conectores", "Habilidades", "Artefactos", "Ajustes", "Proveedores"),
    "French": ("Agents", "Automatisations", "Plannings", "Workflows", "Plugins", "Connecteurs",
              "Compétences", "Artefacts", "Paramètres", "Fournisseurs"),
    "Italian": ("Agenti", "Automazioni", "Pianificazioni", "Workflow", "Plugin",
              "Connettori", "Skill", "Artefatti", "Impostazioni", "Provider"),
    "Portuguese": ("Agentes", "Automações", "Agendamentos", "Fluxos de trabalho", "Plugins",
              "Conectores", "Habilidades", "Artefatos", "Configurações", "Provedores"),
}


def _names() -> str:
    """How to say the names to a user who does not read English."""
    rows = "\n".join(f"- {language}: {', '.join(words)}" for language, words in NAMES.items())
    return (
        "**The names above are the English ones.** The interface may be in the language you answer in:\n"
        "there, say the name in that language with the English one in brackets. In the same order,\n"
        f"{', '.join(NAMES_KEYS)} are:\n{rows}"
    )


def _links() -> str:
    pages = "\n".join(f"- `{path}` {name}" for path, name in LINKS.items())
    return _LINKS.format(pages=pages, settings=", ".join(f"`{tab}`" for tab in SETTINGS_LINKS))


def platform_prompt(context: PromptContext) -> str:
    """The map of the app for this run. Empty when no user reads the run in one."""
    if not context.has_conversation or context.is_subagent:
        return ""
    use = _USE.format(source=_FROM_THE_GUIDE if context.has_user_guide else _FROM_THE_MAP)
    use = "\n".join((use, _SETUP if context.has_user_setup else _NO_SETUP))
    parts = (_HEADER, _INTRO, _MAP, _MOBILE, use, _links(), _names())
    return "\n\n".join(part for part in parts if part)


__all__ = ["LINKS", "NAMES", "NAMES_KEYS", "SETTINGS_LINKS", "platform_prompt"]
