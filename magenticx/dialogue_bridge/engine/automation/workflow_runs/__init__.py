"""Workflow runs (plan 38, step 1): start, persist, fan out, resume, cancel.

A workflow run is its own entity — a ``workflow_runs`` row and every AG-UI
event the engine emitted, in order, in ``workflow_run_events`` — so the UI can
show a run list, a graph + timeline of node executions and each execution's
details, for history and live alike.

How a run goes (one **leg** = one streaming call to the agents service):

1. :func:`start_workflow_run` checks the workflow upstream (ownership, name,
   latest version), enforces the caps and inserts the row ``queued``. The
   unique partial index ``uq_workflow_runs_one_live`` makes "one live run per
   workflow per user" hold even under racing starts (the loser gets a 409).
2. :class:`WorkflowRunManager` runs the leg in the background: a reader task
   consumes ``POST /workflows/runs/stream`` (SSE) into a bounded queue; the
   writer assigns each event the next ``seq``, buffers it, and persists the
   buffer in one short transaction every ``WORKFLOW_RUN_PERSIST_BATCH`` events
   or ``WORKFLOW_RUN_PERSIST_INTERVAL_MS``, **then** publishes it to the run's
   Redis stream. Persist-before-publish is what makes the event stream
   gap-free: anything a live viewer sees in Redis is already in the database.
3. The leg ends: ``RUN_ERROR`` → ``failed``; the HITL interrupt → ``waiting``
   (the agents stream has ended; nothing is held in memory, so a waiting run
   survives a bridge restart); ``RUN_FINISHED`` → ``succeeded``; a stream that
   just stops → ``failed``.
4. :func:`resume_workflow_run` flips ``waiting`` → ``running`` (compare-and-set,
   so two answers cannot both win) and starts a new leg on the same
   ``thread_id`` with the decision.

Every status write is a compare-and-set on the status the writer expects, and
every persist batch re-checks that the row is still ``running`` in the same
transaction. That is how a cancel or the watchdog — possibly on another replica
— stops a leg: the leg's next write finds the row no longer running and stops.

Test runs (plan 50 §3.4, R7) are runs too (``mode = 'test'``), started by
:func:`start_workflow_test_run`: they execute an immutable **snapshot** of the
draft (``test_snapshot_id``; ``version_no`` null) with the workflow's pinned
outputs, may enter at / stop after a step (``start_at`` / ``stop_at``) or
continue a finished run from a step (``forked_from_run_id``), and never write
kept variables (the engine's rule). They hold their **own** one-in-flight slot
per workflow — the unique index is on ``(user_id, workflow_id, mode)`` — so a
test never blocks a scheduled fire or "Run now", and a live run never blocks a
test; the per-user active cap counts both. Runs are pruned per workflow **and
mode**, so test runs never push live history out. Only live runs are a
workflow's ``lastRun``.

The watchdog (:func:`run_workflow_watchdog`) fails a leg that has persisted
nothing for ``WORKFLOW_RUN_STREAM_IDLE_TIMEOUT_SECONDS`` and expires a
``waiting`` run after ``WORKFLOW_APPROVAL_TTL_HOURS``.

Plan 50 R9. Every leg sends the spec's ``agent`` steps resolved for the
owner (``agent_steps``, :mod:`engine.automation.workflow_agents`), and their
models' providers join the leg's keys. A **live** run that ends
``succeeded`` or ``failed`` hands its id to
:func:`engine.automation.workflow_triggers.schedule_dependents`, which starts
the workflows waiting on it (``trigger_kind = 'workflow'``,
``triggered_by_run_id``); such a run's first leg carries the source run as
``trigger_source``. Test and cancelled runs fire nothing.

The package, one responsibility per module (callers import from the module;
this package re-exports nothing):

* ``state`` — statuses, markers, the live event log.
* ``queries`` — owner-scoped reads, caps, pruning.
* ``transitions`` — compare-and-set status writes and their announcement.
* ``events`` — an engine event as a stored row and a wire frame.
* ``leg_request`` — the request body of one leg.
* ``starts`` — start (live and test), resume, cancel, delete.
* ``upstream`` — a leg's inputs and the streamed read from the agents service.
* ``manager`` — :class:`WorkflowRunManager`, the background leg.
* ``live_stream`` — a run's event stream for the UI (history + live tail).
* ``watchdog`` — the watchdog and the startup cleanup.
"""
