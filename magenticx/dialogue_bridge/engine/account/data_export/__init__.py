"""Export my data (plan 27) — everything a user owns, as one streamed zip.

This is the one operation in the product that reads a user's whole history at
once, on a box (Dennis) whose 24 GB is shared by every stack. So it is built as
a **pipe, not a pile**: read a page of rows or a slice of a file, put it in the
archive, send it, drop it. Nothing is ever held whole — not in memory, not on
disk — and the cost of an export does not grow with the size of the account.

* **Rows** come in keyset pages of ``EXPORT_PAGE_ROWS``, each page one short
  query on its own short session — no transaction or connection is held between
  pages, and every query walks an index in order (no sort, no temp file).
* **Attachment bytes** come in ``EXPORT_CHUNK_BYTES`` slices (``substring``),
  the same way attachment downloads already work.
* **Custom agents, skills, workflow definitions and live pages** live in the
  agents service; it streams its part as framed lines that are copied straight
  into the archive (under ``agents/``, ``skills/``, ``workflows/definitions/``
  and ``pages/``).
* **Citation sources** (plan 42) — the web pages a conversation's search tools
  returned, which its answers cite as ``[src:ID]`` — live in the agents
  service too, but per conversation; the bridge asks for them conversation by
  conversation, like every other ``conversations/*.ndjson`` part, and writes
  them as rows with their ``conversation_id``. Fail-open: an agents service
  that cannot answer leaves them out, and the manifest says so.
* **Model providers** (plan 47) — each one's id, derived state, dates and
  model count — and the per-agent model choices are exported with explicit
  column lists; the key is never among them (its hint is in the secrets part).
* **Stored secrets** (plan 46) are listed by ``engine.account.user_secrets``
  itself — purpose, hint, dates and daily use counts — so this module never
  names the secrets table, and no value, wrapped key or ciphertext is selected.
* **Workflow runs** (plan 38) are the user's own history — each run and every
  event the engine emitted for it — so they are exported, run by run.
* **The archive** is built by :class:`utils.zip_stream.ZipStream`, which never
  holds more than the bytes just written, and is sent as it is built.
  ``manifest.json`` is written last, and the zip's directory after it — a
  download cut short is therefore not a valid zip, never a quietly partial one.

What protects the service, given that rate limiting fails open:

* a durable **cooldown** on ``users.last_export_at``, claimed atomically when
  the download starts and handed back if it fails, so a dropped connection does
  not lock the user out for the whole window;
* at most ``EXPORT_MAX_CONCURRENT`` exports at once, one per user;
* a wall-clock ceiling; and a **one-time download token** minted by a
  CSRF-protected POST, so another site cannot start an export on the user's
  cookies.

Never exported: the value of any stored secret (or its ciphertext and wrapped
key), session or refresh tokens, CSRF secrets, share-link tokens and
their snapshots, raw chat-agent event logs, message embeddings, agent memories (the
user's choice), and the shared copies of remote skills (third-party content,
exported as references instead).

The package, one responsibility per module (callers import from the module;
this package re-exports nothing):

* ``columns`` — the exported columns, table by table.
* ``formats`` — JSON lines, UTC timestamps, archive paths.
* ``tokens`` — the one-time download token.
* ``limits`` — the cooldown, the slots, the pace, the status and the token issue.
* ``queries`` — the keyset-paged rows and attachment slices.
* ``archive`` — writing entries into the zip, the README, the manifest's bookkeeping.
* ``upstream`` — the agents service's parts (agents, skills, workflows, citation sources).
* ``stream`` — the download: start, stream, stall guard.
"""
