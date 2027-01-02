"""A conversation as a PDF, drawn by our own builder (no PDF library, no browser).

From the database to the file: ``export`` gathers what is needed in bounded
memory; ``scope`` picks the messages and joins them into turns, ``parts`` reads
what else an answer showed from its run's events; ``document`` lays the turns
out with ``blocks`` (Markdown, read by ``markdown`` and ``inline``), ``tables``,
``charts``, ``formulas`` and ``cards``; ``typeset`` makes lines, ``flow`` pages,
``canvas`` what is painted on one, ``writer`` the file. ``words`` are the
document's own words in each interface language.
"""
