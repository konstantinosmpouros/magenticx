"""Model-backed evaluations of the agents service (run by hand, on the owner's go-ahead).

Nothing in here calls a model or a database in the normal ``pytest tests/agents``
run: each eval's own ``conftest.py`` skips its runner test unless its opt-in
variable is set. Pure helpers (case loading, grading) are tested from the
normal suite.
"""
