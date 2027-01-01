"""Live pages: serving a small website an agent made, to the user it made it for.

The page itself, its versions and the files the agent wrote are in the agents
service; the uploads it uses are here. This package puts the two back together
as one tree (``output/<folder>/…`` and ``input/<name>``), read from the
version's manifest and nothing else.

* ``manifest`` — the version's manifest, and the agent's own files, from the
  agents service.
* ``uploads`` — the user's uploads a manifest names.
* ``link`` — the address a page opens at.
* ``serve`` — one file of an open page (the public live route).
* ``photos`` — a large photo made smaller on its way out.
* ``archive`` — the whole page as a ZIP.

The security border is ``core/security/live_pages.py``.
"""
