"""The eval harness of building workflows in a chat (plan 50 §3.8.7, R11).

``cases/`` holds the requests, ``cases.py`` loads them, ``grader.py`` scores a
transcript (pure functions), ``judge.py`` holds the optional LLM judge,
``driver.py`` runs an ordinary agent in-process against a real store and
``run_eval.py`` is the command line. See ``README.md``.
"""
