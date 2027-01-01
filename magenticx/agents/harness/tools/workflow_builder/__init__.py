"""Building workflows from a conversation: the built-in group Automations (plan 50 R10).

The agent the user talks to builds the workflow itself, tests its steps, and asks
once to save it and put it live:

* ``names``      the tools' names;
* ``tool``       the tools, which it registers as native tools when it loads;
* ``rules``      how to build, which ``build_workflow``'s result brings;
* ``session``    one answer's builds: the workflow so far, the limits, the card;
* ``options``    the tools, agents and models a step may use, read when asked for;
* ``ops``        the typed operations of ``draft_patch``;
* ``examples``   one filled-in config per step kind;
* ``step_tests`` the test of one step;
* ``approval``   what is checked before the user is asked, what they are shown, and
  saving what they approved;
* ``reviews``    those checks, as the approval policy takes them.

Nothing is re-exported: the tool roster and the approval policy need the names
alone, and must not load the workflow engine with them.
"""
