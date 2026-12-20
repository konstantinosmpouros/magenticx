"""Async sub-agents (plan 41): every sub-agent runs as a background task.

* ``token``        — the signed task-launch token: who is calling ``/ap``;
* ``specs``        — graph ids, tree paths, the ``AsyncSubAgent`` specs;
* ``client``       — the deepagents middleware, served in process;
* ``notification`` — the one place that knows the notification message shape;
* ``store``        — ``async_tasks`` / ``async_task_runs`` in ``agent_runtime``;
* ``events``       — the Redis streams the bridge reads;
* ``metrics``      — the log-derived gauge and histogram;
* ``runner``       — ``TaskRunner``: runs, settles and wakes tasks, assembled from
  ``launch`` (tasks and runs), ``execution`` (a run, start to end),
  ``settlement`` (settle, wake the parent, what it reads) and ``control``
  (stop, resume, startup recovery), over ``run_state`` (the runs it keeps),
  ``run_context`` (a run's context, keys and MCP tools) and ``payloads``
  (SSE frames, messages, ``TaskOut``).

Deliberately exports nothing: ``harness.abstractions.deep_agent_build`` and
``deep_agent_tasks`` import the light modules directly, and the runner (whose
``execution`` imports the agent registry) must never be pulled in by an import
of this package, or the two would cycle.
"""
