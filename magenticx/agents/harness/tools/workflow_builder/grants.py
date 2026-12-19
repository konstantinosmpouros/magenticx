"""What the user already allowed the Workflow builder to change, per conversation (plan 50 R10).

Changing a workflow the user saved asks them first (``workflow_open``'s approval
gate). The answer is remembered **for that conversation and that workflow only**,
so the builder is not asked again on every follow-up:

* kept in this process's **memory**, never stored: a restart, another replica or
  :data:`GRANT_TTL_SECONDS` without use simply asks again (it fails closed);
* keyed by the owner, the conversation and the workflow id — all three come from
  the run context and the store, never from the model — so an approval for one
  workflow says nothing about another, and nothing about another conversation
  or user;
* bounded (:data:`MAX_CONVERSATIONS`, :data:`MAX_WORKFLOWS_PER_CONVERSATION`);
* written only by ``workflow_open`` after the user approved that very call (or a
  grant they gave earlier), and read by the gate (to skip the question) and by
  the edit tools (to refuse a change nobody allowed).
"""
from __future__ import annotations

import threading
import time
from collections import OrderedDict
from collections.abc import Callable

#: A grant not used for this long is forgotten (the user is asked again).
GRANT_TTL_SECONDS = 8 * 60 * 60.0
#: Conversations with grants kept in memory (the least recently used go first).
MAX_CONVERSATIONS = 512
#: Workflows one conversation may have allowed at a time (the oldest go first).
MAX_WORKFLOWS_PER_CONVERSATION = 50


class WorkflowGrants:
    """An in-memory, bounded, expiring set of ``(owner, conversation, workflow)`` grants.

    Thread-safe: the approval gate's ``when`` predicate is a sync hook that the graph may
    run on a worker thread while the tools change grants on the event loop.
    """

    def __init__(self, *, clock: Callable[[], float] = time.monotonic, ttl: float = GRANT_TTL_SECONDS) -> None:
        self._clock = clock
        self._ttl = ttl
        self._lock = threading.Lock()
        # (owner, conversation) -> {workflow_id: last used}, both levels in least-recently-used order.
        self._by_conversation: OrderedDict[tuple[str, str], OrderedDict[str, float]] = OrderedDict()

    def grant(self, owner: str, conversation: str, workflow_id: str) -> None:
        """Remember that ``owner`` allowed the builder of ``conversation`` to change ``workflow_id``."""
        if not (owner and conversation and workflow_id):
            return
        key = (str(owner), str(conversation))
        with self._lock:
            workflows = self._by_conversation.setdefault(key, OrderedDict())
            workflows[str(workflow_id)] = self._clock()
            workflows.move_to_end(str(workflow_id))
            while len(workflows) > MAX_WORKFLOWS_PER_CONVERSATION:
                workflows.popitem(last=False)
            self._by_conversation.move_to_end(key)
            while len(self._by_conversation) > MAX_CONVERSATIONS:
                self._by_conversation.popitem(last=False)

    def granted(self, owner: str, conversation: str, workflow_id: object) -> bool:
        """Whether this exact owner / conversation / workflow was allowed (and the grant has not expired).

        A use renews the grant; an expired one is dropped.
        """
        if not (owner and conversation and isinstance(workflow_id, str) and workflow_id):
            return False
        key = (str(owner), str(conversation))
        with self._lock:
            workflows = self._by_conversation.get(key)
            if workflows is None:
                return False
            stamp = workflows.get(workflow_id)
            if stamp is None:
                return False
            now = self._clock()
            if now - stamp > self._ttl:
                del workflows[workflow_id]
                if not workflows:
                    del self._by_conversation[key]
                return False
            workflows[workflow_id] = now
            workflows.move_to_end(workflow_id)
            self._by_conversation.move_to_end(key)
            return True

    def revoke(self, owner: str, conversation: str, workflow_id: str) -> None:
        """Forget one grant (tests; nothing in the product revokes before the TTL)."""
        key = (str(owner), str(conversation))
        with self._lock:
            workflows = self._by_conversation.get(key)
            if workflows is not None:
                workflows.pop(str(workflow_id), None)
                if not workflows:
                    del self._by_conversation[key]

    def clear(self) -> None:
        """Forget every grant (tests)."""
        with self._lock:
            self._by_conversation.clear()


#: The process-wide grants (the builder's tools and its gate share them).
GRANTS = WorkflowGrants()

__all__ = [
    "GRANTS",
    "GRANT_TTL_SECONDS",
    "MAX_CONVERSATIONS",
    "MAX_WORKFLOWS_PER_CONVERSATION",
    "WorkflowGrants",
]
