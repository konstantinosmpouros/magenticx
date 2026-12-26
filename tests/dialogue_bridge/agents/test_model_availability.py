"""The picker rule and blocking without fallback (plan 47 §3.3–3.5, §10 "Picker and blocking").

Pinned here:

* **the picker shows only models of active providers**: the ids the user's
  key listed, described by the catalogue, offered, newest first; an inactive
  or broken provider's models never appear; the builder's ``/catalog/models``
  follows the same rule;
* **saving** a custom agent or a workflow that names a model outside the
  offered set is ``422 model_provider_inactive``, before anything goes upstream;
* **deactivating blocks** runs, Try it trials, workflow runs and scheduled
  fires with ``409 provider_inactive`` (``provider_key_invalid`` when broken,
  ``428 provider_key_missing`` with nothing active), naming the providers and
  the agent, before any run row exists;
* **no fallback**: with another provider active, a blocked run sends nothing
  anywhere — no stream call, no credentials header;
* **platform agents**: a per-user override per slot (``PUT …/model``) changes
  the providers the run needs and rides the run context as ``model_overrides``;
  without an active provider for the default the agent is not runnable until
  the user picks.
"""
from __future__ import annotations

import asyncio
import json
from typing import Any

import httpx
import pytest
from fastapi import HTTPException
from sqlalchemy import func, select, update

import engine.automation.scheduled_tasks as scheduled_tasks
import engine.inference.runs.finish as run_finish
import engine.inference.runs.legs as run_legs
import engine.inference.runs.manager as run_manager
import engine.inference.runs.records as run_records
import engine.inference.runs.stream as run_stream
import engine.inference.start as inference_start
from core.auth.session import require_current_user
from core.database import (
    AgentTable,
    MessageTable,
    ScheduledTaskTable,
    UserAgentModelOverrideTable,
    WorkflowRunTable,
)
from engine.agents import model_availability
from engine.agents.trial_drafts import TrialAgent
from engine.automation.workflow_runs.starts import start_workflow_run
from engine.inference.runs.manager import inference_run_manager
from engine.inference.start import start_inference_flow
from schema import InferenceStartPayload, MessageIn, WorkflowOut

CATALOG = [
    {"spec": "openai:gpt-6", "provider": "openai", "model": "gpt-6", "name": "GPT-6", "context_window": 400000,
     "max_output": 128000, "reasoning": True, "effort_levels": ["low", "medium", "high"], "default_effort": "medium",
     "tool_calling": True, "inputs": ["text", "image"], "release_date": "2026-08-01", "offered": True},
    {"spec": "openai:gpt-5", "provider": "openai", "model": "gpt-5", "name": "GPT-5", "context_window": 400000,
     "reasoning": True, "effort_levels": ["minimal", "low"], "default_effort": "low", "tool_calling": True,
     "inputs": ["text"], "release_date": "2025-08-07", "offered": True},
    {"spec": "openai:text-embedding-3", "provider": "openai", "model": "text-embedding-3", "name": "Embeddings",
     "tool_calling": False, "offered": False},
    {"spec": "anthropic:claude-opus-5", "provider": "anthropic", "model": "claude-opus-5", "name": "Claude Opus 5",
     "context_window": 500000, "reasoning": True, "effort_levels": ["low", "high"], "tool_calling": True,
     "inputs": ["text", "pdf"], "release_date": "2026-10-01", "offered": True},
    {"spec": "google:gemini-4", "provider": "google", "model": "gemini-4", "name": "Gemini 4",
     "context_window": 1000000, "tool_calling": True, "offered": True},
]


@pytest.fixture
def catalog(agents_service):
    agents_service.on("GET", "/catalog/models", httpx.Response(200, json=CATALOG))
    return agents_service


def _slots(agents_service, user_id: str, slug: str, *slots: tuple[str, str]) -> None:
    agents_service.on("GET", f"/agents/{user_id}/{slug}/model-slots", httpx.Response(200, json=[
        {"slot": slot, "label": slot.title(), "default_spec": spec} for slot, spec in slots
    ]))


@pytest.fixture
def signed_in(app, seeded_user):
    async def current():
        return seeded_user

    app.dependency_overrides[require_current_user] = current


# ---------------------------------------------------------------------------
# The picker
# ---------------------------------------------------------------------------
async def test_the_picker_shows_only_offered_models_of_active_providers(
    client, providers_on, catalog, seeded_user,
):
    uid = seeded_user.id
    # The key lists gpt-6, gpt-5 and an embedding model, and one the catalogue does not know.
    await providers_on(uid, "openai", models=["gpt-5", "gpt-6", "text-embedding-3", "gpt-unknown"])
    await providers_on(uid, "anthropic", "sk-ant-0123456789ab", models=["claude-opus-5"], enabled=False)
    await providers_on(uid, "google", "g-key-0123456789ab", models=["gemini-4"], validation="failed_auth")

    response = await client.get(f"/v1/providers/{uid}/models")
    assert response.status_code == 200
    groups = response.json()["providers"]
    assert [g["id"] for g in groups] == ["openai"]
    assert [m["spec"] for m in groups[0]["models"]] == ["openai:gpt-6", "openai:gpt-5"]  # newest first
    gpt6 = groups[0]["models"][0]
    assert gpt6 == {"spec": "openai:gpt-6", "name": "GPT-6", "contextWindow": 400000, "maxOutput": 128000,
                    "reasoning": True, "effortLevels": ["low", "medium", "high"], "defaultEffort": "medium",
                    "inputs": ["text", "image"], "releaseDate": "2026-08-01", "default": True}


async def test_no_active_provider_means_an_empty_picker_without_asking_the_catalogue(
    client, providers_on, agents_service, seeded_user,
):
    response = await client.get(f"/v1/providers/{seeded_user.id}/models")
    assert response.json() == {"providers": []}
    assert agents_service.calls == []


async def test_the_builder_model_list_follows_the_picker_rule(client, providers_on, catalog, signed_in, seeded_user):
    await providers_on(seeded_user.id, "anthropic", "sk-ant-0123456789ab", models=["claude-opus-5"])
    response = await client.get("/v1/catalog/models")
    assert response.json() == [
        {"id": "anthropic:claude-opus-5", "label": "Claude Opus 5", "default": True, "provider": "anthropic"},
    ]


# ---------------------------------------------------------------------------
# Save-time check
# ---------------------------------------------------------------------------
def _definition(main: str, sub: str | None = None) -> dict[str, Any]:
    spec: dict[str, Any] = {
        "id": "my-bot", "slug": "my-bot", "name": "My Bot", "version": "0.1.0", "type": "deep agent",
        "prompt": "./AGENT.md", "model": {"main": main},
    }
    if sub:
        spec["subagents"] = [{"name": "researcher", "description": "r", "prompt": "p", "model": sub}]
    return {"spec": spec, "files": [{"path": "AGENT.md", "content": "Be helpful.", "encoding": "utf-8"}]}


async def test_saving_an_agent_with_an_unoffered_model_is_422_before_upstream(
    client, providers_on, catalog, seeded_user,
):
    await providers_on(seeded_user.id, "openai", models=["gpt-6"])
    response = await client.post(f"/v1/agents/{seeded_user.id}/custom",
                                 json=_definition("openai:gpt-6", sub="anthropic:claude-opus-5"))
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert (detail["code"], detail["specs"], detail["providers"]) == (
        "model_provider_inactive", ["anthropic:claude-opus-5"], ["anthropic"])
    assert catalog.called("POST", f"/users/{seeded_user.id}/custom-agents") == []


async def test_publishing_a_workflow_with_an_unoffered_llm_model_is_422(
    client, providers_on, catalog, agents_service, seeded_user,
):
    """Plan 50: the draft may name any model (it never runs); Publish checks it,
    before the agents service is asked to make it live."""
    spec = {"version": 1, "name": "W", "nodes": [
        {"id": "t", "kind": "trigger.manual", "config": {}},
        {"id": "l", "kind": "llm", "config": {"model": "openai:gpt-6", "prompt": "hi"}},
    ], "edges": []}
    agents_service.on("GET", f"/workflows/{seeded_user.id}/wf-1", httpx.Response(200, json={
        "id": "wf-1", "name": "W", "description": "", "spec": None, "draft": spec, "draft_rev": 4,
        "latest_version_no": 0, "live_version_no": None,
    }))
    response = await client.post(f"/v1/workflows/{seeded_user.id}/wf-1/publish", json={"draftRev": 4})
    assert response.status_code == 422 and response.json()["detail"]["code"] == "model_provider_inactive"
    assert not agents_service.called("POST", f"/workflows/{seeded_user.id}/wf-1/publish")


def test_the_models_a_definition_and_a_workflow_name():
    definition = _definition("openai:gpt-6", sub="anthropic:claude-opus-5")
    definition["spec"]["subagents"][0]["subagents"] = [{"name": "checker", "description": "c", "prompt": "p"}]
    assert model_availability.definition_slots(definition) == [
        {"slot": "main", "label": "Main agent", "default_spec": "openai:gpt-6"},
        {"slot": "researcher", "label": "researcher", "default_spec": "anthropic:claude-opus-5"},
        # No model of its own: the main model (the spec's fallback).
        {"slot": "researcher/checker", "label": "checker", "default_spec": "openai:gpt-6"},
    ]
    assert model_availability.specs_providers(["openai:gpt-6", "endpoint:vllm:qwen3", "anthropic:x", None]) == [
        "openai", "anthropic", "endpoint:vllm"]
    workflow = {"nodes": [{"kind": "llm", "config": {"model": "google:gemini-4"}}, {"kind": "fetch", "config": {}}]}
    assert model_availability.workflow_specs(workflow) == ["google:gemini-4"]


# ---------------------------------------------------------------------------
# Blocking runs, trials, workflow runs and scheduled fires
# ---------------------------------------------------------------------------
def _payload(agent_id: str) -> InferenceStartPayload:
    return InferenceStartPayload(mode="new", agentId=agent_id, title="t", message=MessageIn(sender="user", content="go"))


@pytest.fixture
def agent_lookup(monkeypatch, seeded_agent):
    async def agent_by_id(agent_id):
        return seeded_agent if agent_id == seeded_agent.id else None

    monkeypatch.setattr(inference_start, "get_agent_by_id", agent_by_id)
    monkeypatch.setattr(run_manager, "get_agent_by_id", agent_by_id)


async def _runs(session_factory) -> int:
    async with session_factory() as db:
        return int(await db.scalar(select(func.count()).select_from(MessageTable)))


@pytest.mark.parametrize(("setup", "status_code", "code", "named"), [
    ({"enabled": False}, 409, "provider_inactive", ["openai"]),
    ({"validation": "failed_auth"}, 409, "provider_key_invalid", ["openai"]),
    (None, 428, "provider_key_missing", None),
])
async def test_a_run_is_blocked_before_any_row(
    providers_on, agents_service, agent_lookup, session_factory, seeded_user, seeded_agent,
    setup, status_code, code, named,
):
    _slots(agents_service, seeded_user.id, seeded_agent.slug, ("main", "openai:gpt-6"))
    if setup is not None:
        await providers_on(seeded_user.id, "openai", models=["gpt-6"], **setup)
    async with session_factory() as db:
        with pytest.raises(HTTPException) as blocked:
            await start_inference_flow(db=db, user=seeded_user, payload=_payload(seeded_agent.id))
    assert blocked.value.status_code == status_code
    detail = blocked.value.detail
    assert detail["code"] == code
    if named is not None:
        assert (detail["providers"], detail["agentId"]) == (named, seeded_agent.id)
    assert await _runs(session_factory) == 0
    # Nothing but the slots was asked: no title, no stream.
    assert [r.url.path for r in agents_service.calls] == [f"/agents/{seeded_user.id}/{seeded_agent.slug}/model-slots"]


async def test_no_fallback_to_another_active_provider(
    providers_on, agents_service, agent_lookup, session_factory, seeded_user, seeded_agent,
):
    # Anthropic is on, but the user's own agent has a sub-agent on OpenAI, which is off.
    async with session_factory() as db:
        await db.execute(update(AgentTable).where(AgentTable.id == seeded_agent.id)
                         .values(owner_user_id=seeded_user.id))
        await db.commit()
    seeded_agent.owner_user_id = seeded_user.id
    await providers_on(seeded_user.id, "anthropic", "sk-ant-0123456789ab", models=["claude-opus-5"])
    await providers_on(seeded_user.id, "openai", models=["gpt-6"], enabled=False)
    _slots(agents_service, seeded_user.id, seeded_agent.slug,
           ("main", "anthropic:claude-opus-5"), ("researcher", "openai:gpt-6"))
    async with session_factory() as db:
        with pytest.raises(HTTPException) as blocked:
            await start_inference_flow(db=db, user=seeded_user, payload=_payload(seeded_agent.id))
    assert (blocked.value.status_code, blocked.value.detail["providers"]) == (409, ["openai"])
    assert not any(r.headers.get("x-provider-credentials") for r in agents_service.calls)
    assert not any(r.url.path.endswith("/stream") for r in agents_service.calls)


async def test_a_trial_is_blocked_on_its_drafts_own_models(providers_on, session_factory, seeded_user):
    await providers_on(seeded_user.id, "openai", models=["gpt-6"])
    draft = _definition("openai:gpt-6", sub="anthropic:claude-opus-5")
    stand_in = TrialAgent(slug="my-bot", name="My Bot", owner_user_id=seeded_user.id)
    async with session_factory() as db:
        with pytest.raises(HTTPException) as blocked:
            await model_availability.require_run_models(db, seeded_user.id, stand_in, definition=draft)
        assert blocked.value.detail["providers"] == ["anthropic"]
        # The same draft on OpenAI alone runs.
        await model_availability.require_run_models(db, seeded_user.id, stand_in, definition=_definition("openai:gpt-6"))


async def test_the_try_it_route_answers_409(client, providers_on, agents_service, session_factory, seeded_user):
    agents_service.on("POST", f"/users/{seeded_user.id}/custom-agents/validate",
                      httpx.Response(200, json={"valid": True, "errors": [], "issues": []}))
    await providers_on(seeded_user.id, "anthropic", "sk-ant-0123456789ab", models=["claude-opus-5"])
    response = await client.post(f"/v1/agents/{seeded_user.id}/custom/try", json={
        "agentId": None, "conversationId": None, "message": "hello", "draft": _definition("openai:gpt-6"),
        "approvals": {},
    })
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "provider_inactive"
    assert await _runs(session_factory) == 0


async def test_a_workflow_run_is_blocked_before_its_row(providers_on, session_factory, seeded_user):
    await providers_on(seeded_user.id, "openai", models=["gpt-6"], enabled=False)
    workflow = WorkflowOut.model_validate({
        "id": "wf-1", "name": "W", "description": "", "latestVersionNo": 1, "liveVersionNo": 1,
        "createdAt": "2026-12-01T00:00:00Z",
        "updatedAt": "2026-12-01T00:00:00Z",
        "spec": {"version": 1, "name": "W", "nodes": [{"id": "l", "kind": "llm", "config": {"model": "openai:gpt-6"}}]},
    })
    async with session_factory() as db:
        with pytest.raises(HTTPException) as blocked:
            await start_workflow_run(db, seeded_user.id, "wf-1", {}, workflow=workflow)
        assert (blocked.value.status_code, blocked.value.detail["code"]) == (409, "provider_inactive")
        assert await db.scalar(select(func.count()).select_from(WorkflowRunTable)) == 0


async def test_a_scheduled_fire_records_provider_inactive(
    providers_on, agents_service, agent_lookup, session_factory, seeded_user, seeded_agent, monkeypatch,
):
    await providers_on(seeded_user.id, "openai", models=["gpt-6"], enabled=False)
    _slots(agents_service, seeded_user.id, seeded_agent.slug, ("main", "openai:gpt-6"))
    monkeypatch.setattr(scheduled_tasks, "SessionLocal", session_factory)

    monkeypatch.setattr(scheduled_tasks, "get_agent_by_id", agent_lookup_fn(seeded_agent))
    async with session_factory() as db:
        task = ScheduledTaskTable(user_id=seeded_user.id, agent_id=seeded_agent.id, title="Daily", prompt="go",
                                  schedule_kind="interval", schedule_spec={"interval_seconds": 3600},
                                  timezone="UTC", status="active", target_mode="fresh")
        db.add(task)
        await db.commit()
        task_id = task.id
    outcome = await scheduled_tasks.fire_scheduled_task(task_id)
    async with session_factory() as db:
        row = await db.get(ScheduledTaskTable, task_id)
    assert row.last_run_status == "failed"
    assert row.last_error.startswith("provider_inactive: ")
    assert "provider_inactive" in str(outcome)


def agent_lookup_fn(agent):
    async def by_id(agent_id):
        return agent if agent_id == agent.id else None

    return by_id


# ---------------------------------------------------------------------------
# Platform agents: the per-user, per-slot choice
# ---------------------------------------------------------------------------
async def test_a_custom_agent_without_an_active_default_is_not_runnable_until_a_pick(
    client, providers_on, catalog, seeded_user, seeded_agent, session_factory,
):
    async with session_factory() as db:
        await db.execute(update(AgentTable).where(AgentTable.id == seeded_agent.id)
                         .values(owner_user_id=seeded_user.id))
        await db.commit()
    uid, slug = seeded_user.id, seeded_agent.slug
    await providers_on(uid, "anthropic", "sk-ant-0123456789ab", models=["claude-opus-5"])
    _slots(catalog, uid, slug, ("main", "openai:gpt-6"), ("summarizer", "openai:gpt-5"))
    catalog.on("GET", f"/agents/{uid}/{slug}/model", httpx.Response(200, json={
        "agentSlug": slug, "model": "openai:gpt-6", "efforts": ["low", "medium", "high"], "defaultEffort": "medium"}))

    before = (await client.get(f"/v1/agents/{uid}/{seeded_agent.id}/model")).json()
    assert before["runnable"] is False
    assert [(s["slot"], s["available"], s["reason"]) for s in before["slots"]] == [
        ("main", False, "provider_inactive"), ("summarizer", False, "provider_inactive")]

    # An inactive provider's model is refused.
    refused = await client.put(f"/v1/agents/{uid}/{seeded_agent.id}/model", json={"slots": {"main": "openai:gpt-6"}})
    assert refused.status_code == 422 and refused.json()["detail"]["code"] == "model_provider_inactive"

    # "Use this model for all": every slot on Claude.
    picked = await client.put(f"/v1/agents/{uid}/{seeded_agent.id}/model", json={"all": "anthropic:claude-opus-5"})
    assert picked.status_code == 200
    body = picked.json()
    assert body["runnable"] is True
    assert [(s["slot"], s["spec"], s["effectiveSpec"], s["provider"]) for s in body["slots"]] == [
        ("main", "anthropic:claude-opus-5", "anthropic:claude-opus-5", "anthropic"),
        ("summarizer", "anthropic:claude-opus-5", "anthropic:claude-opus-5", "anthropic")]
    # The composer's effort picker now describes the model the user runs.
    assert (body["model"], body["efforts"], body["defaultEffort"]) == (
        "anthropic:claude-opus-5", ["low", "high"], None)

    # Back to default for one slot.
    back = await client.put(f"/v1/agents/{uid}/{seeded_agent.id}/model", json={"slots": {"summarizer": None}})
    assert [s["spec"] for s in back.json()["slots"]] == ["anthropic:claude-opus-5", None]


async def test_an_unknown_slot_is_refused(client, providers_on, catalog, seeded_user, seeded_agent):
    _slots(catalog, seeded_user.id, seeded_agent.slug, ("main", "openai:gpt-6"))
    response = await client.put(f"/v1/agents/{seeded_user.id}/{seeded_agent.id}/model",
                                json={"slots": {"nope": None}})
    assert response.status_code == 422


async def test_an_override_moves_the_run_to_its_provider_and_rides_the_context(
    providers_on, agents_service, agent_lookup, session_factory, seeded_user, seeded_agent, monkeypatch,
):
    uid, slug = seeded_user.id, seeded_agent.slug
    await providers_on(uid, "anthropic", "sk-ant-0123456789ab", models=["claude-opus-5"])
    _slots(agents_service, uid, slug, ("main", "openai:gpt-6"))
    async with session_factory() as db:
        db.add(UserAgentModelOverrideTable(user_id=uid, agent_slug=slug, slot="main",
                                           model_spec="anthropic:claude-opus-5"))
        await db.commit()
    bodies: list[dict[str, Any]] = []
    headers: list[dict[str, Any]] = []

    def stream(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        headers.append(json.loads(request.headers["x-provider-credentials"]))
        return httpx.Response(200, text="", headers={"content-type": "text/event-stream"})

    agents_service.on("POST", f"/agents/{slug}/stream", stream)
    for module in (run_finish, run_manager, run_legs, run_records, run_stream):
        monkeypatch.setattr(module, "SessionLocal", session_factory)
    async with session_factory() as db:
        response = await start_inference_flow(db=db, user=seeded_user, payload=_payload(seeded_agent.id))
    inference_run_manager.launch(response.message.id)
    task = inference_run_manager._tasks.get(response.message.id)
    if task is not None:
        await asyncio.wait_for(task, timeout=5)
    [body] = bodies
    assert body["config"]["context"]["model_overrides"] == {"main": "anthropic:claude-opus-5"}
    # Only the provider the effective tree needs; OpenAI (the default's) is never sent.
    assert headers == [{"anthropic": "sk-ant-0123456789ab"}]


# ---------------------------------------------------------------------------
# Claude by default, while Anthropic is on
# ---------------------------------------------------------------------------
HAIKU = model_availability.PREFERRED_DEFAULT_MODEL
CLAUDE_CATALOG = [
    *CATALOG,
    {"spec": HAIKU, "provider": "anthropic", "model": HAIKU.split(":")[1], "name": "Claude Haiku",
     "context_window": 1000000, "effort_levels": ["low", "medium"], "default_effort": "medium",
     "tool_calling": True, "release_date": "2026-09-01", "offered": True},
]


@pytest.fixture
def claude_catalog(agents_service):
    agents_service.on("GET", "/catalog/models", httpx.Response(200, json=CLAUDE_CATALOG))
    return agents_service


@pytest.mark.parametrize(("listed", "default"), [
    (["claude-opus-5", "claude-haiku-5-5"], HAIKU),
    (["claude-opus-5"], "anthropic:claude-opus-5"),  # the key does not offer the preferred one
    ([], "openai:gpt-6"),  # Anthropic is on but lists nothing we offer
    (None, "openai:gpt-6"),  # Anthropic is off
])
async def test_the_picker_marks_one_default_claude_when_anthropic_is_on(
    client, providers_on, claude_catalog, seeded_user, listed, default,
):
    await providers_on(seeded_user.id, "openai", models=["gpt-5", "gpt-6"])
    if listed is None:
        await providers_on(seeded_user.id, "anthropic", "sk-ant-0123456789ab", models=["claude-haiku-5-5"], enabled=False)
    else:
        await providers_on(seeded_user.id, "anthropic", "sk-ant-0123456789ab", models=listed)
    groups = (await client.get(f"/v1/providers/{seeded_user.id}/models")).json()["providers"]
    assert [m["spec"] for g in groups for m in g["models"] if m["default"]] == [default]


async def test_a_platform_agent_runs_on_claude_and_sends_it(
    client, providers_on, claude_catalog, session_factory, seeded_user, seeded_agent,
):
    uid, slug = seeded_user.id, seeded_agent.slug
    await providers_on(uid, "openai", models=["gpt-6"])
    await providers_on(uid, "anthropic", "sk-ant-0123456789ab", models=["claude-opus-5", "claude-haiku-5-5"])
    _slots(claude_catalog, uid, slug, ("main", "openai:gpt-6"), ("researcher", "openai:gpt-6"))
    claude_catalog.on("GET", f"/agents/{uid}/{slug}/model", httpx.Response(200, json={
        "agentSlug": slug, "model": "openai:gpt-6", "efforts": ["high"], "defaultEffort": "high"}))
    async with session_factory() as db:
        models = await model_availability.resolve_run_models(db, uid, seeded_agent)
        assert (models.providers, models.overrides) == (("anthropic",), {"main": HAIKU, "researcher": HAIKU})
        assert await model_availability.main_model_spec(db, uid, seeded_agent) == HAIKU
        # The user's own choice stays on top, for its slot alone.
        db.add(UserAgentModelOverrideTable(user_id=uid, agent_slug=slug, slot="main", model_spec="openai:gpt-6"))
        await db.commit()
        models = await model_availability.resolve_run_models(db, uid, seeded_agent)
    assert models.overrides == {"main": "openai:gpt-6", "researcher": HAIKU}

    await client.put(f"/v1/agents/{uid}/{seeded_agent.id}/model", json={"all": None})
    body = (await client.get(f"/v1/agents/{uid}/{seeded_agent.id}/model")).json()
    assert [(s["defaultSpec"], s["spec"], s["available"]) for s in body["slots"]] == [(HAIKU, None, True)] * 2
    # The composer's efforts are the model's the user runs.
    assert (body["model"], body["efforts"], body["defaultEffort"]) == (HAIKU, ["low", "medium"], "medium")


async def test_a_helper_follows_the_choice_made_for_the_sub_agent_above_it(
    providers_on, claude_catalog, session_factory, seeded_user, seeded_agent,
):
    uid, slug = seeded_user.id, seeded_agent.slug
    await providers_on(uid, "openai", models=["gpt-6"])
    await providers_on(uid, "anthropic", "sk-ant-0123456789ab", models=["claude-haiku-5-5"])
    _slots(claude_catalog, uid, slug, *((s, "openai:gpt-6") for s in (
        "main", "researcher", "researcher/helper", "researcher/helper/sub-helper", "writer/helper")))
    async with session_factory() as db:
        db.add(UserAgentModelOverrideTable(user_id=uid, agent_slug=slug, slot="researcher", model_spec="openai:gpt-6"))
        await db.commit()
        models = await model_availability.resolve_run_models(db, uid, seeded_agent)
    assert models.overrides == {
        "main": HAIKU, "researcher": "openai:gpt-6", "researcher/helper": "openai:gpt-6",
        "researcher/helper/sub-helper": "openai:gpt-6", "writer/helper": HAIKU}


async def test_without_anthropic_a_platform_agent_keeps_its_own_default(
    providers_on, agents_service, session_factory, seeded_user, seeded_agent,
):
    await providers_on(seeded_user.id, "openai", models=["gpt-6"])
    _slots(agents_service, seeded_user.id, seeded_agent.slug, ("main", "openai:gpt-6"))
    async with session_factory() as db:
        models = await model_availability.resolve_run_models(db, seeded_user.id, seeded_agent)
    # Nothing sent, and the catalogue is not even asked.
    assert (models.providers, models.overrides) == (("openai",), {})


async def test_a_custom_agent_keeps_the_models_it_was_saved_with(
    providers_on, claude_catalog, session_factory, seeded_user,
):
    await providers_on(seeded_user.id, "openai", models=["gpt-6"])
    await providers_on(seeded_user.id, "anthropic", "sk-ant-0123456789ab", models=["claude-haiku-5-5"])
    _slots(claude_catalog, seeded_user.id, "my-bot", ("main", "openai:gpt-6"))
    mine = TrialAgent(slug="my-bot", name="My Bot", owner_user_id=seeded_user.id)
    async with session_factory() as db:
        models = await model_availability.resolve_run_models(db, seeded_user.id, mine)
    assert (models.providers, models.overrides) == (("openai",), {})
