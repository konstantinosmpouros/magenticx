"""Async sub-agents (plan 41): every sub-agent runs as a background task.

* ``token``        — the signed task-launch token: who is calling ``/ap``;
* ``specs``        — graph ids, tree paths, the ``AsyncSubAgent`` specs;
* ``client``       — the deepagents middleware, served in process;
* ``notification`` — the one place that knows the notification message shape;
* ``store``        — ``async_tasks`` / ``async_task_runs`` in ``agent_runtime``;
* ``events``       — the Redis streams the bridge reads;
* ``mail_store``   — ``async_task_messages``: the messages between a task and its
  parent (plan 56); ``mail`` — how one reads in a conversation;
* ``talk``         — the message and check-session tools, and the middleware that
  delivers;
* ``activity``     — what a task has done, read from its own conversation;
* ``current``      — the process-wide runner;
* ``metrics``      — the log-derived gauge and histogram;
* ``runner``       — ``TaskRunner``: runs, settles and wakes tasks, assembled from
  ``launch`` (tasks and runs), ``execution`` (a run, start to end),
  ``settlement`` (settle, wake the parent, what it reads),
  ``messaging`` (messages) and ``control`` (stop, resume, startup
  recovery), over ``run_state`` (the runs it keeps), ``run_context`` (a run's
  context, keys and MCP tools) and ``payloads`` (SSE frames, messages, ``TaskOut``).

Deliberately exports nothing: ``harness.abstractions.deep_agent.build`` and
``deep_agent.tasks`` import the light modules directly, and the runner (whose
``execution`` imports the agent registry) must never be pulled in by an import
of this package, or the two would cycle.
"""
