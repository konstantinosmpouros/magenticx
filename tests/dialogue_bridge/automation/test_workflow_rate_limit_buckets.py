"""Plan 50 §5 / §9: every workflow route sits on its intended rate-limit bucket.

Read off the mounted app (each route's own dependencies), so a route moved to
another bucket — or a new route added with no limiter — fails here:

* builder (120/min, session-keyed): the catalog, tools, ``validate`` and the
  draft autosave;
* mutate (20/min): create, publish, discard changes, notify, save, discard, delete, restore,
  schedule pause/resume, pins set/clear, cancel — plus any new mutation;
* read (60/min): lists, one workflow / version / snapshot / run, pins, the
  live event stream;
* run (6/min): live and test runs and resume — and a test run also hits the
  5-active-runs-per-user cap before anything goes upstream;
* ``/workflow`` in chat: 10 builds per user per hour (``BuildLimiter``; its
  429 path is exercised in ``tests/dialogue_bridge/agents/test_command_agents.py``).

The table is exhaustive on purpose: a new ``/v1/workflows`` or
``/v1/workflow-runs`` route must be added here with its bucket.
"""
from __future__ import annotations

import inspect
from datetime import UTC, datetime

import pytest

import core.security.rate_limit as rate_limit
import engine.agents.command_agents as command_agents
from core.auth.session import require_csrf_protection
from core.database import WorkflowRunTable
from core.settings import settings

BUILDER = rate_limit.workflow_builder_rate_limit
MUTATE = rate_limit.workflow_mutate_rate_limit
READ = rate_limit.workflow_read_rate_limit
RUN = rate_limit.workflow_run_rate_limit
BUCKETS = {BUILDER: "builder", MUTATE: "mutate", READ: "read", RUN: "run"}

WF = "/v1/workflows"
ONE = f"{WF}/{{user_id}}/{{workflow_id}}"
RUNS = "/v1/workflow-runs/{user_id}/{run_id}"

EXPECTED = {
    ("GET", f"{WF}/catalog"): BUILDER,
    ("GET", f"{WF}/tools"): BUILDER,
    ("POST", f"{WF}/validate"): BUILDER,
    ("GET", f"{WF}/{{user_id}}"): READ,
    ("POST", f"{WF}/{{user_id}}"): MUTATE,
    ("GET", ONE): READ,
    ("DELETE", ONE): MUTATE,
    ("PUT", f"{ONE}/draft"): BUILDER,
    ("POST", f"{ONE}/publish"): MUTATE,
    ("POST", f"{ONE}/draft/reset"): MUTATE,
    ("PUT", f"{ONE}/notify"): MUTATE,
    ("POST", f"{ONE}/save"): MUTATE,
    ("POST", f"{ONE}/discard"): MUTATE,
    ("PUT", f"{ONE}/header-secrets"): MUTATE,
    ("DELETE", f"{ONE}/header-secrets"): MUTATE,
    ("GET", f"{ONE}/versions"): READ,
    ("GET", f"{ONE}/versions/{{version_no}}"): READ,
    ("POST", f"{ONE}/versions/{{version_no}}/restore"): MUTATE,
    ("POST", f"{ONE}/schedule/pause"): MUTATE,
    ("POST", f"{ONE}/schedule/resume"): MUTATE,
    ("POST", f"{ONE}/runs"): RUN,
    ("GET", f"{ONE}/runs"): READ,
    ("POST", f"{ONE}/test-runs"): RUN,
    ("GET", f"{ONE}/test-snapshots/{{snapshot_id}}"): READ,
    ("GET", f"{ONE}/pins"): READ,
    ("GET", f"{ONE}/pins/{{node_id}}"): READ,
    ("PUT", f"{ONE}/pins/{{node_id}}"): MUTATE,
    ("DELETE", f"{ONE}/pins/{{node_id}}"): MUTATE,
    ("GET", RUNS): READ,
    ("GET", f"{RUNS}/events/stream"): READ,
    ("POST", f"{RUNS}/resume"): RUN,
    ("POST", f"{RUNS}/cancel"): MUTATE,
}


def _workflow_routes(app) -> dict[tuple[str, str], list]:
    """(method, path) → the route's dependency callables, for every workflow route."""
    found: dict[tuple[str, str], list] = {}
    for route in app.routes:
        path = getattr(route, "path", "")
        if not (path.startswith(f"{WF}/") or path.startswith("/v1/workflow-runs/")):
            continue
        for method in getattr(route, "methods", ()) or ():
            if method in {"HEAD", "OPTIONS"}:
                continue
            found[(method, path)] = [d.call for d in route.dependant.dependencies]
    return found


def test_every_workflow_route_is_in_the_table(app):
    found = _workflow_routes(app)
    assert set(found) - set(EXPECTED) == set(), "new workflow route: add it to EXPECTED with its bucket"
    assert set(EXPECTED) - set(found) == set(), "route in EXPECTED no longer mounted"


def test_every_workflow_route_has_exactly_one_workflow_limiter(app):
    for key, deps in _workflow_routes(app).items():
        limiters = [d for d in deps if d in BUCKETS]
        assert len(limiters) == 1, f"{key}: {[BUCKETS[d] for d in limiters] or 'no limiter'}"


@pytest.mark.parametrize(
    ("key", "limiter"), list(EXPECTED.items()),
    ids=lambda v: " ".join(v) if isinstance(v, tuple) else BUCKETS.get(v, ""),
)
def test_route_sits_on_its_bucket(app, key, limiter):
    deps = _workflow_routes(app)[key]
    assert limiter in deps, f"{key} expected {BUCKETS[limiter]}"
    if key[0] != "GET":
        assert require_csrf_protection in deps, f"{key} is a mutation without CSRF"


@pytest.mark.parametrize(
    ("limiter", "name", "limit", "window"),
    [(BUILDER, "builder", 120, 60), (MUTATE, "mutate", 20, 60), (READ, "read", 60, 60), (RUN, "run", 6, 60)],
    ids=["builder", "mutate", "read", "run"],
)
def test_bucket_numbers_match_the_plan(limiter, name, limit, window):
    """The shipped defaults are the plan's; each limiter reads its own settings pair
    (the suite's conftest lifts the attempts through env, so compare to settings)."""
    fields = type(settings.rate_limit).model_fields
    assert (fields[f"workflow_{name}_max_attempts"].default, fields[f"workflow_{name}_window_seconds"].default) == (
        limit, window)
    closure = inspect.getclosurevars(limiter).nonlocals
    assert closure["scope"] == f"workflow-{name}"
    assert (closure["resolved"].limit, closure["resolved"].window) == (
        getattr(settings.rate_limit, f"workflow_{name}_max_attempts"),
        getattr(settings.rate_limit, f"workflow_{name}_window_seconds"),
    )


def test_run_caps_and_build_limit_match_the_plan():
    assert type(settings.workflows).model_fields["max_active_runs_per_user"].default == 5
    assert command_agents.BUILDS_PER_HOUR == 10
    assert command_agents._WINDOW_SECONDS == 3600


async def test_a_test_run_past_five_active_runs_is_429_before_any_upstream_call(
    client, agents_service, seeded_user, session_factory,
):
    now = datetime.now(UTC).replace(tzinfo=None)
    async with session_factory() as db:
        for i in range(settings.workflows.max_active_runs_per_user):
            db.add(WorkflowRunTable(
                user_id=seeded_user.id, workflow_id=f"wf-{i}", workflow_name="Flow", status="running",
                mode="live", version_no=1, trigger_kind="manual", inputs={}, thread_id=f"thread-{i}",
                event_count=0, started_at=now, created_at=now, updated_at=now,
            ))
        await db.commit()
    resp = await client.post(f"{WF}/{seeded_user.id}/wf-new/test-runs", json={"inputs": {}})
    assert resp.status_code == 429, resp.text
    assert not agents_service.calls
