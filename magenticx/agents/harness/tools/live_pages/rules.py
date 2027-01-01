"""How a live page is written: what ``start_page`` answers with.

It is the result of a call and not a part of the system prompt, so only the
answers that make a page pay for it. Each rule is a fact of where the page
runs (the bridge serves it sandboxed, with no network) or of how the user reads
it; ``present_page`` checks the ones it can.
"""
from __future__ import annotations

_RULES = """\
{state}
Write the page there with write_file, then show it with present_page("{folder}", …).

How it is built
- {root}index.html is the page. Beside it, in the same folder: css, js, svg and images you make.
- Only these files and the user's uploads exist for it. There is no network: no address of another site anywhere \
(no CDN, web fonts, maps, embedded videos, links to sites; write such an address as plain text), no fetch, no \
<iframe>. Libraries: write what you need yourself.
- Plain <script src="app.js"> at the end of the body, never type="module".
- Data goes in a script that sets a variable (data.js: `const DATA = {{…}};`), loaded before the one that uses it.

The user's uploads
- Point to them where they are: ../../input/<exact name>, percent-encoded (../../input/Photo%201.jpg). Never copy \
them. A file in a subfolder of the page needs one more ../
- Browsers show jpg, png, webp, gif, avif and svg.
- Photos: <img loading="lazy" decoding="async" width="…" height="…" alt="…">, with their real proportions.
- Of a spreadsheet, put in data.js only the numbers the page shows, never the whole sheet, and name the spreadsheet \
in present_page's `files`, so that it stands with the page's files.

How it looks
- Design it for its subject, as a designer would; a plain title over a column of equal white boxes is not a design. \
Decide first what the page is about in one glance (a photograph over the full width with the title on it, one large \
number, one question) and open with it.
- Take its colours from the subject (its photos, its brand, its mood): a background, a text colour, one strong accent, \
used with restraint. Give the type real contrast in size; system font stacks only, a serif one (Georgia, "Times New \
Roman", serif) is welcome for titles.
- Vary the sections: wide and narrow, picture and number, dense and calm. Pictures large. Few words, no text about how \
the page works.
- Numbers as pictures of themselves: bars, lines or rings in inline SVG or CSS, each with its value readable beside it, also \
the smallest one on a phone, the \
largest standing out.
- Controls are the page's own, not the browser's grey ones: big answers to tap, arrows on the photo, a swipe. Quiet \
motion (150 to 400 ms, transform and opacity), none under prefers-reduced-motion.

How it works
- From 360 px wide (a phone) to a full window; also as a small picture, so the top says what the page is.
- Everything works with the keyboard and has a visible focus. Fields have labels, pictures have alt text.
- One light look of its own, or both themes with prefers-color-scheme. Text in the user's language, `lang` set.
- It cannot keep anything between visits: localStorage and cookies fail, so do not call them.

A page with fields to fill in (a questionnaire, a form)
- No button for the answers by habit. Unless the user already said what they want, ask them before you write the page \
(ask_user, if you have it): no button, one that copies the answers, or one that puts them in the chat.
- Copying: navigator.clipboard.writeText(text) right in the click. It can be refused, so catch that and show the text \
in a readonly textarea, selected, to be copied by hand.
- Into the chat: parent.postMessage({{type: "magenticx:send-to-chat", text}}, "*") puts `text` in the user's message \
box; they send it themselves. Plain text, at most 4,000 characters, written so that it reads well as the user's own \
message.
- Say on the button what it does ("Copy my answers", "Put my answers in the chat")."""

_NEW = "The page's folder is {root}"
_STARTED = (
    "The page's folder is {root} and it already has {count} files the user has not seen yet: change those with edit_file."
)
_SHOWN = (
    "The page's folder is {root} and the user has version {version} of it. Change it there: edit_file for a small "
    "change, write_file for a whole new file (it replaces the old one), also when you redesign the page. That "
    "makes the next version of the same page, shown when you call present_page or finish; the user keeps the earlier "
    "one. Never make a second folder for the same page."
)


def writing_rules(folder: str, root: str, *, existing: int = 0, version: int | None = None) -> str:
    """The rules for the page in ``root``: new, with ``existing`` files, or already shown as ``version``."""
    state = _SHOWN if version else _STARTED if existing else _NEW
    state = state.format(root=root, count=existing, version=version)
    return _RULES.format(state=state, folder=folder, root=root)


__all__ = ["writing_rules"]
