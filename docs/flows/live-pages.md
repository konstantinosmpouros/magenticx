# Live Pages

A **live page** is a small website an agent makes in a conversation: photos with their story, a small dashboard, a calculator, a questionnaire. It is a folder, `/conversation/output/<slug>/`, with an `index.html` and the css, js, svg and images the agent wrote beside it. It opens next to the chat from its card and downloads as a ZIP. The user's uploads are never copied into it: the page points to them where they are, `../../input/<name>`, and that address works everywhere because the page keeps **one tree**, `output/<slug>/…` and `input/<name>`, where the agent writes it, where the browser loads it and in the ZIP. The agents service owns the page: its files, its versions and the check that it works. The dialogue_bridge owns the way to the user: it puts the agent's files and the user's uploads back together and serves them behind a strict sandbox, because the page is code written by a model from material nobody has reviewed.

---

## Services Involved

```mermaid
flowchart LR
    UI["agentic_ui<br/>card · sandboxed frame"] -->|"open · zip (session)"| NG["nginx"]
    UI -->|"/api/v1/pages/live/{token}/… (no cookie)"| NG
    NG --> BR["dialogue_bridge<br/>router/conversations/live_pages.py"]
    BR -->|"manifest · the agent's files, by hash"| AG["agents<br/>router/live_pages.py"]
    BR --> CP[("chat_db<br/>attachments · blobs")]
    AG --> PG[("agent_runtime<br/>conversation_page_versions · conversation_page_blobs<br/>conversation_file_blobs")]
    RUN["agent run<br/>start_page · present_page"] --> PG
    RUN -->|"PAGE_STARTED · PAGE_READY"| UI
```

---

## A Page — Full Sequence

The user uploads photos and asks for a page; the agent makes it, and the user opens it.

```mermaid
sequenceDiagram
    participant A as Agent run
    participant PG as agent_runtime
    participant UI as agentic_ui
    participant BR as dialogue_bridge
    participant AG as agents

    A->>A: start_page("naxos", "Naxos")
    A-->>UI: PAGE_STARTED {folder, title}
    Note over A: the tool returns the writing rules
    A->>PG: write_file /conversation/output/naxos/index.html, data.js, …
    A->>A: present_page("naxos", "Naxos"), or the run's end, reads html, css, js
    alt something would not work
        A-->>A: "The page is not shown yet. Fix this: …"
    else
        A->>PG: lock (conversation, branch, folder) → version n+1 with its manifest
        A-->>UI: PAGE_READY {versionId, version, files, inputs, totalBytes}
    end
    UI->>BR: POST /v1/pages/{uid}/{cid}/{versionId}/open (session, CSRF)
    BR->>AG: GET …/pages/{versionId} (manifest)
    BR-->>UI: {url: /api/v1/pages/live/{token}/output/naxos/index.html, expiresAt}
    UI->>BR: GET the url in a sandboxed frame, then each file the page asks for
    BR->>BR: token → conversation still the user's → path in the manifest?
    BR->>AG: GET …/pages/{versionId}/files/{sha256} for output/…
    BR->>BR: attachments → blobs for input/…, large photos made smaller
    BR-->>UI: the file, sandboxed
```

---

## Phase 1 — Making a page (`start_page`)

`start_page(folder, title)` puts the card in the answer before a file exists and **returns how a page is written**. The rules are the result of a call and not a part of the system prompt, so only the answers that make a page pay for them; the prompt only says that live pages exist and when one fits. The folder becomes a slug of Latin letters, digits and dashes, so the address is the same on disk, in the browser and in the ZIP. Called on a page that exists, it says which version the user has and how to change it; a change does not need it.

**Changing a page** happens in its own folder and makes its next version, presented or not (Phase 3). `edit_file` is for a small change; `write_file` **replaces** a whole file, which it does nowhere else in the conversation's files. It may only once the page has a version on this branch: from then on the versions keep every file they name, so nothing the user saw is lost. That is read from `conversation_page_versions` at each write (`ConversationFiles.page_state`), never remembered, since every approval resumes the run with new objects. Before the first `present_page` a second `write_file` is refused with "Change it with edit_file". Canvas documents (`.md`) and the uploads keep their own rules in a page's folder too, and when the versions cannot be read the write is refused.

| Key fact | Value / detail |
| --- | --- |
| Who has the tools | every deep agent that has `present_artifact`, sub-agents included; a sub-agent's card does not reach the chat, so the orchestrator presents |
| Approval | none in any mode (UX tools); writing the files follows the approval mode as always |
| Tool cards | none: both are card tools (`harness/agui/cards.py`) |
| Slug | `[a-z0-9][a-z0-9-]{0,62}`; a name with no Latin letter or digit is refused with a sentence |
| Failure | always a sentence, never an exception into the run |

---

## Phase 2 — Checking it (`present_page`)

A page has no network where it is shown, so a font from another site or a photo with a wrong name would silently not appear. The tool therefore reads the page as a browser would and refuses it with the exact list of what to fix. It does not ask the agent what the page uses: it finds out.

- **What the browser loads or opens** must lead to a file of the page or to an upload: `src`, `srcset`, `poster`, the `href` of links, stylesheets and SVG `image`/`use`, a meta refresh, CSS `url()` and `@import`. An address that is only text (a sentence, a comment, a string in a script) is left alone; `data:` and `#fragment` are fine.
- **Which uploads it uses**: those, plus every upload whose name stands anywhere in the page's text, as it is, percent-encoded, with HTML entities or with `\uXXXX` escapes. A script that builds the names from pieces (`"IMG_" + n + ".jpg"`) hides them; for that the agent lists them in `files`.

| Key fact | Value / detail |
| --- | --- |
| Refused | no `index.html`; a missing file; an address outside the folder and `input/`, or starting with `/`; another site; `type="module"`; `<iframe>`, `<object>`, `<embed>`, `<base>`; a form sent elsewhere; markup that never closes |
| Names | percent-decoded, NFC, capital and small letters count (the message gives the right spelling) |
| Limits | 200 files and 50 MB with the uploads used; 5 MB per text file |
| Reading | the standard library's `HTMLParser` in a worker thread; linear on hostile text (a never-closed opening is reported, not re-read) |

---

## Phase 3 — Versions

Every accepted `present_page` stores a row in `conversation_page_versions`: a **manifest** of paths, hashes and sizes, and the uploads by name, attachment id and hash. No byte is copied. The manifest and the number are taken in one transaction under an advisory lock on (conversation, branch, folder), so two presents at once never share a number; a file that changed since the check is noticed and the page is checked again. A page presented again unchanged keeps its version.

**A change is shown by itself.** For a page the user has on this branch the agent needs neither tool. Three places send the card's events and share one record per run, `PageCards`, so nothing is shown twice:

| When | What happens |
| --- | --- |
| the model starts a `write_file` or `edit_file` in the page's folder | the stream sends `PAGE_STARTED` with the latest title, before the call's own event, once the path is readable in the streamed arguments. Nothing when the card is open already; a later `start_page` folds into it |
| `present_page` | `PAGE_READY`, unless the answer's last card already shows this very version |
| the model has no more calls | a page whose files are not what its latest version names goes through the same check and `record()`, and `PAGE_READY` completes its card. The uploads that only `files` had named are kept. The agent writes its last words before this, so the result of its first successful change of the page says that the card shows the new version by itself. Problems go back to the agent **once per page and run**; if it still fails the run ends, and the card says it stopped |

The end also covers a page `start_page` opened and nobody presented, and what a command wrote (by `source_run_id` of the files). A change that was announced and then refused or undone completes the card with the version the user had. The record lives in the graph's state (`live_pages`), written after each model call and with each page tool's result, so a run that goes on after an approval or a question continues with the same cards. A sub-agent's writes open no card and are not presented when the orchestrator ends: it presents them, as before. A card the orchestrator itself left open is completed with them, unless a sub-agent is still working.

The card opens the version it was made for, forever: files are content-addressed, and `conversation_page_blobs` holds each blob a manifest names with a foreign key, so garbage collection cannot take it. The write log would not be enough: a fork copies only the latest write of each path, so an older page version there would lose its files with the source conversation.

| Key fact | Value / detail |
| --- | --- |
| Branches | versions belong to a branch, like canvas versions; a fork gets those up to the fork point, numbers **and ids** kept (the copied answers' cards name them) |
| Read by | conversation + version id, no branch: the id comes from the card |
| Deleted | with the conversation (reap) and the account (purge); listed in the data export as `pages/pages.ndjson`, without the files |

---

## Phase 4 — Opening it: the live route

The frame a page runs in is sandboxed without `allow-same-origin`, so it sends no cookie and the address itself is the key. `POST …/open` checks the session, the CSRF token and the owner and returns an address with a token: an HMAC over user, conversation, version and expiry. `GET /v1/pages/live/{token}/{path}` checks the token in constant time, that the conversation is still that user's, and looks the path up in the manifest. No path is ever joined or resolved, and everything unknown, foreign or expired is the same 404.

What the page may do is decided by the headers, and **every** response of the route has them, a 404, a 429 and a crash too, because the outermost middleware sets them (`LivePageBoundary`). SVG and HTML may run script there, and that is safe only because of these headers.

| Key fact | Value / detail |
| --- | --- |
| Content-Security-Policy | `sandbox allow-scripts allow-forms; default-src 'none'; script-src/style-src 'self' 'unsafe-inline'; img-src/media-src 'self' data: blob:; font-src 'self' data:; connect-src, form-action, base-uri, frame-src 'none'; frame-ancestors 'self'` |
| Other headers | `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` (nothing), exact `Content-Type` by extension, `ETag`, `Cache-Control: private` with the token's life, but `no-cache` on the html, which carries our script and is asked for again each time (304 while it is the same) |
| Cookies | taken off the request before anything reads it, and off the response |
| Token life | 7 to 8 hours, ending on the hour, so opening it again soon gives the same address and the browser's copies count |
| Photos | jpg, png, webp over 400 KB go out as WebP, longest edge 1600 px, made on the way and never stored; animated or unreadable ones as they are |
| Video, audio | `Range` (one range) and `HEAD`; not for photos made smaller |
| Rate limits | `PAGE_OPEN`, `PAGE_LIVE` (per the token's user, else per IP; outside the general budget), `PAGE_ZIP` |
| Logs | the token and the file name are in none: the bridge logs `/v1/pages/live/[REDACTED]`, nginx logs nothing for this location |

**A page says when its code breaks.** The app cannot see into the sandbox, so each html file of the agent leaves this route with one fixed script first in its head (`page_script.py`). Its one part (`faults.py`) posts `{type: "magenticx:page-error", message, file, line}` to the parent for the first uncaught error, unhandled rejection, or script or stylesheet that did not load. `message` is one line of at most 200 characters, `file` the path in the page's folder; the page's address is taken out of both. Errors the page handles itself and `ResizeObserver loop` are left out. The script removes itself, leaves no name and adds no line break, so line numbers are those of the agent's file. For details of errors in the page's own files, `<script src>` tags get `crossorigin` on the way out and scripts carry `Access-Control-Allow-Origin: *`. The html is sent whole (no `Range`), and its `ETag` names the script too. The stored version, the ZIP and an html file the user uploaded are never changed.

---

## Phase 5 — Asking about the page on screen

The ask bar under an open page sends an ordinary user message with `pageAsk` beside its words: the version on screen, where in it the user is, and what they picked. The words alone are the message; the rest reaches the agent for that turn only.

**What the page tells.** The other part of the served script (`picking.py`) does nothing until the app asks or the user right-clicks. All messages are `magenticx:page-…`:

| Message | Way | What |
| --- | --- | --- |
| `pick {on}` | app → page | hovering outlines, the cursor is a crosshair; a click, a tap or Enter picks and never reaches the page; Esc leaves |
| `picked {by, at, file, section, inView, element}` | page → app | `by` is `pick` or `menu` (a right click), `at` its place in the frame |
| `pick-off` | page → app | Esc was pressed in the page |
| `press` | page → app | the page was pressed, scrolled or resized under the app's menu; the page takes the menu's outline away itself |
| `keep` / `clear` | app → page | the outline stays, and no more `press` / it goes |
| `where {id}`, `here {id, file, section, inView}` | both | where the user is now, when nothing is picked |

A right click picks only when the page does not handle it. The browser's own menu stays with Shift, in a text field, on selected text and for a long touch. A press on a part of a button, a link or an svg picks the whole.

`section` of a picked element is the nearest name a user would give its place: a few words right before it or before one of the boxes around it ("Category" over a row of buttons), or the name its group gives itself (`aria-labelledby`, `aria-label`), else the nearest heading, legend or group title above it. A neighbour item, a table cell or a field's own label is never taken. An element with no words of its own (the bar of a chart) gets the short text of the small box that stands for the same thing as its `label`, and none when that box holds several alike.

The outline is one element beside `<body>`, in the top layer and in a closed shadow root, there only while something is outlined.

**What the bridge does with it** (`engine/conversations/live_pages/ask.py`). A `send` or an `edit` loads the version's manifest for this user and conversation: folder, version and title are taken from there, and a file the page does not have is dropped. No such version is a 404 for a send; an edit keeps its words without the page. It is stored in `messages.page_ask`, so a retry and a fork keep it. It is refused (422) in a new conversation and on the plain message route, and while an answer is running (409), like a canvas edit. A share holds only the quote: title, and the element's kind, label and section.

**What the agent is told** (`harness/tools/live_pages/ask.py`, `utils/page_turn.py`). A note before the user's words: the page's folder, the version they see and, when it is newer, the one the files hold, then place and element between `<page_ask>` markers, and that the change is made there with `edit_file` and shown by itself. An invalid one is a 422 before the agent is built.

| Key fact | Value / detail |
| --- | --- |
| Trust | the page's own code can post the same messages with anything in them. The app, the bridge and the agents service each bound them, and the model gets them as data, one line each, unable to close the markers |
| Typed text | never told: of a field only its label and its author's attributes, and text around a field is read without it. What the page itself repeats elsewhere is page text |
| The address | taken out of every text by the script, and again by the bridge (`PageAskIn`) |

---

## Phase 6 — The ZIP

`GET …/zip` streams the same tree with the original uploads, plus `Open page.html` at the top, which only leads to the page. It opens by double click on any computer: the page has no modules and no `fetch`, which browsers refuse on files. A file that was deleted meanwhile is left out and named in `Missing files.txt`.

---

## Sharp Edges and Behavioral Notes

- **A button that answers the chat** — the page calls `parent.postMessage({type: "magenticx:send-to-chat", text}, "*")`. The text comes from untrusted code: it goes into the message box for the user to send, never straight to the agent.
- **A page with fields gets no button by habit** — the agent asks first what should happen with the answers: nothing, a button that copies them (`navigator.clipboard.writeText`, and the text selected when that is refused), or the message above.
- **Another page of the same folder starts anew** — a link inside the page loads another html file with a script of its own: the outline and the pick mode are gone with the first.
- **An open address works for whoever has it** — until it expires or the conversation is deleted, signing out included. That is why it is in no log of ours. The proxies in front of nginx have their own logs, which this does not reach.
- **Fonts need one more header** — a sandboxed page has no origin and a browser asks for fonts with CORS, so fonts carry `Access-Control-Allow-Origin: *`. So do scripts, for the details of their errors; the page still reads neither (`connect-src 'none'`).
- **Nothing is kept between visits** — `localStorage` and cookies throw in the sandbox; the writing rules say so.
- **A page opened in a tab of its own can navigate that tab** — the sandbox stops loading and sending, not a script changing its own address. Inside the app's frame, `frame-src` stops it.
- **Uploads in a fork** — a forked conversation has its own attachments under new ids while the manifest names the old ones; the bridge then finds the upload by name and hash in that conversation.
- **Manifests are kept in memory** — a version never changes, so the bridge keeps the last 256. The owner check runs on every request all the same.
- **The card opens before the change is certain** — waiting for an approval, or after an edit that failed, it says the page is being changed. The run's end puts it right.
- **A run that is stopped or fails presents nothing** — its changes stay in the files, and the next run that changes the page shows them too.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| The two tools | [magenticx/agents/harness/tools/live_pages/tool.py](../../magenticx/agents/harness/tools/live_pages/tool.py) | `build_start_page_tool`, `build_present_page_tool`, `page_folder` |
| Writing rules | [magenticx/agents/harness/tools/live_pages/rules.py](../../magenticx/agents/harness/tools/live_pages/rules.py) | `writing_rules` |
| The check and its limits | [magenticx/agents/harness/tools/live_pages/check.py](../../magenticx/agents/harness/tools/live_pages/check.py) | `check_page`, `file_kind` |
| Checking and storing, for the tool and the run's end | [magenticx/agents/harness/tools/live_pages/storing.py](../../magenticx/agents/harness/tools/live_pages/storing.py), [ending.py](../../magenticx/agents/harness/tools/live_pages/ending.py) | `store_page`, `finish_pages` |
| A change shows its card | [magenticx/agents/harness/conversation_files/page_cards.py](../../magenticx/agents/harness/conversation_files/page_cards.py), [middlewares/live_pages.py](../../magenticx/agents/harness/middlewares/live_pages.py), [agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py) | `PageCards`, `LivePagesMiddleware`, `_open_page_card` |
| Reading references | [magenticx/agents/harness/tools/live_pages/references.py](../../magenticx/agents/harness/tools/live_pages/references.py) | `references`, `resolve`, `mentions` |
| Events | [magenticx/agents/harness/agui/events.py](../../magenticx/agents/harness/agui/events.py) | `PageStartedEvent`, `PageReadyEvent` |
| Versions | [magenticx/agents/harness/conversation_files/pages.py](../../magenticx/agents/harness/conversation_files/pages.py) | `PageVersionStore`; the DDL, fork, reap and purge in `store.py` |
| Writing a shown page's files anew | [magenticx/agents/harness/conversation_files/backend.py](../../magenticx/agents/harness/conversation_files/backend.py) | `awrite`; `page_state` in `files.py` |
| Agents routes | [magenticx/agents/router/live_pages.py](../../magenticx/agents/router/live_pages.py) | manifest, one file by hash |
| Token, headers, log path | [magenticx/dialogue_bridge/core/security/live_pages.py](../../magenticx/dialogue_bridge/core/security/live_pages.py) | `LivePageBoundary`, `sign_page_token`, `read_page_token`, `loggable_path` |
| Bridge routes | [magenticx/dialogue_bridge/router/conversations/live_pages.py](../../magenticx/dialogue_bridge/router/conversations/live_pages.py) | open, live, zip |
| Serving | [magenticx/dialogue_bridge/engine/conversations/live_pages/](../../magenticx/dialogue_bridge/engine/conversations/live_pages/) | `serve.py`, `photos.py`, `uploads.py`, `archive.py`, `manifest.py` |
| The script in a served page | [magenticx/dialogue_bridge/engine/conversations/live_pages/page_script.py](../../magenticx/dialogue_bridge/engine/conversations/live_pages/page_script.py) | `with_page_script`; its parts in `faults.py` (errors) and `picking.py` (pointing) |
| A message about a page, bridge | [magenticx/dialogue_bridge/engine/conversations/live_pages/ask.py](../../magenticx/dialogue_bridge/engine/conversations/live_pages/ask.py), [schema/conversations/page_ask.py](../../magenticx/dialogue_bridge/schema/conversations/page_ask.py) | `settle_page_ask`, `page_ask_context`, `shared_page_ask`; `PageAskIn` |
| A message about a page, agents | [magenticx/agents/harness/tools/live_pages/ask.py](../../magenticx/agents/harness/tools/live_pages/ask.py), [utils/page_turn.py](../../magenticx/agents/utils/page_turn.py) | `render_page_ask`, `page_ask_note` |
| Edge | [magenticx/agentic_ui/nginx.conf.template](../../magenticx/agentic_ui/nginx.conf.template) | `location ^~ /api/v1/pages/live/` |
| Tests | [tests/agents/test_live_pages.py](../../tests/agents/test_live_pages.py), [tests/dialogue_bridge/conversations/test_live_pages.py](../../tests/dialogue_bridge/conversations/test_live_pages.py), `test_page_ask.py` beside each | — |

## In the agentic UI

**The card.** `PAGE_STARTED` and `PAGE_READY` fold into one `live_page` block per version (`features/inference/timeline.ts`), live and on replay alike. The same folder presented again is a new block. `LivePageCard` draws it:

| State | When | What it shows |
| --- | --- | --- |
| building | not ready, the run is live | on top the files as tabs, each with its lines; the newest lines of the code being written, and over their corner the page as far as it is written; over its foot a bar of glass with the title, the time, what is done now, and Stop |
| ready | ready, no later version | the same card in the same size: the sheet opens to the edges and the real page in small fades in; the bar stays, with what the page shows of the user's or how many files it has, download, and Open where Stop was. Pressing the card anywhere opens the page (one button under its content, `CommandCardSurface`'s `press`) |
| stopped | not ready, the run is over | "Stopped before the page was ready" |
| earlier | a later version is on this branch | one quiet row that opens its own version |
| plain | no `LivePagesContext` (a public share) | title and counts, no page, no actions |

**While it is written**, the tabs name its newest three files (two on a phone), each with its growing number of lines, several at once when the agent writes them side by side. Only the newest lines of code are drawn, without highlighting. A file that has not said its path yet is held back from the thoughts, so no row comes and goes under the card. **Stop** (a small round button, named "Stop") is the composer's Stop: it ends the whole answer.

**The page beside its code** (`features/chat/lib/pageSketch.ts`) is a drawing, not the page: nothing of the page runs or loads before it is ready. The pieces of `index.html` that are written so far (its top, up to six boxes, which of them have a title or a picture) and the colours its CSS gives them, variables followed. Only a plain colour is taken from the CSS, never an address. When nothing can be drawn (a page its script builds, a small change inside a file) the code has the whole width.

**The steps** (`features/chat/lib/livePageSteps.ts`), which the tabs open over the code, come from the answer's own tool calls between the two events: uploads looked at or read, files written in the page's folder. `TimelineSequence` leaves those calls out of the thoughts. Commands, and calls that failed or were refused, stay there. `start_page` and `present_page` send no tool events, so "Check the page" is inferred: nothing is being written and every file `index.html` names is there.

**The address** (`useLivePageAddress`) is asked for once per version and shared by the card and the panel. It lives in the query cache only: never in our URL, in storage or in a log. It is renewed 5 minutes before it expires. Only a path under `/api/v1/pages/live/` is ever put in a frame.

**The page in small** (`LivePagePreview`) is the page laid out 1280 px wide and scaled with a transform, in an inert `sandbox="allow-scripts"` frame. It loads within 320 px of the view and is dropped when far. At most 3 run at once.

**The panel** (`LivePagePanel`) stands in the canvas's place (`CanvasDock`), opened by `?page=<versionId>`. A page and a document never share the URL. The frame (`allow-scripts allow-forms`) stays mounted while the panel is resized, covers the chat or shows the files. The versions come from the cards of the branch on screen. Files lists the page's folder and the uploads it shows, with the ZIP at the foot.

**The side panel's Live pages tab** (`PagesTab`, rows from `branchPages` in `features/chat/lib/conversationPanel.ts`) lists the branch's pages, one row per folder, the one changed last first: the title, "3 files · Version 2", when its answer began. Under a page with more versions, "2 earlier versions" opens the list of them. A page being made is on top and says the card's live line; when it already has a version, its row opens that one. Everything is read from the messages the chat holds, and there is no endpoint. Opening a page from the tab takes the panel's place, at the width it has from its card, and then the page has a **back arrow**: it, Escape and the browser's Back return to the tab (`usePanelPage`), and the X leaves for the chat. A page opened from its card has no arrow. The Files tab does not list a page's own files: they are in `conversation_files`, and only a presented file becomes an attachment.

**Send to chat** (`usePageMessages`) hears only the panel's own frame (`event.source`; a sandboxed frame has no origin to compare), only `{type: "magenticx:send-to-chat", text}` with nothing more in it, and only just after the user pressed something. The text goes after what is in the message box and is never sent. Over 4,000 characters it is refused whole.

**A mistake in the page's code** (`LivePageTrouble`). The script the bridge adds to the page posts `{type: "magenticx:page-error", message, file, line}`. The panel hears it from its own frame only (`useFrameMessage`), and since the page can post the same with anything in it, each field that is not as agreed is unknown: one plain line, the message cut at 200 characters, the file at 80. The first error of a load shows a bar over the page's foot; later ones change nothing. **Ask to fix** adds a request to the message box the way Send to chat does, with what the page said (`lib/pageError.ts`; the browser's bare "Script error." is left out), and never sends it. Closed, the bar stays closed until the page is loaded again. The small page on the card never shows it.

### Sharp edges

- A page still open when its address is renewed (about 8 hours) loads again, and what was typed in it is gone.
- An HTTP error inside the frame cannot be seen from outside. "The page could not open" covers the open call only.
- Escape does not reach the app while the focus is inside the page.
- A page that reloads itself inside its frame is the same load for the bar: one that was closed stays closed until the page is opened again.
