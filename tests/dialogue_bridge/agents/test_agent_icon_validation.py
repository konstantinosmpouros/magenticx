"""An agent's icon is a Lucide name: refused on the user's write, coerced on read.

The UI looks an icon up by name and never renders the value, but it is still
user input that is stored and served back. A write from the browser whose icon
is not a name (an emoji, markup, a 65-character string) is a 422 and never
reaches the agents service. A row stored before the check is served as
``"bot"`` rather than failing the page that lists it.
"""

import json

import httpx
import pytest

from schema.agents.catalog import AgentPublic
from schema.agents.icons import DEFAULT_AGENT_ICON, check_agent_icon, coerce_agent_icon
from schema.agents.user_agents import CustomAgentDetail


def _custom_path(user_id: str, suffix: str = "") -> str:
    return f"/users/{user_id}/custom-agents{suffix}"


def _body(icon) -> dict:
    return {
        "spec": {"slug": "research-bot", "name": "Research Bot", "prompt": "./AGENT.md", "icon": icon},
        "files": [{"path": "AGENT.md", "content": "You are Research Bot.", "encoding": "utf-8", "size": None}],
    }


_SUMMARY = {
    "slug": "research-bot",
    "name": "Research Bot",
    "description": "",
    "icon": "banknote",
    "version": "1",
    "model": "openai:gpt-5",
    "tool_count": 0,
    "skill_count": 0,
    "subagent_count": 0,
}

BAD_ICONS = ["🤖", "a robot", "<svg>", "<svg onload=alert(1)>", "x" * 65, "church\nrm", 42, ["bot"]]


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("banknote", "banknote"),
        ("brain-circuit", "brain-circuit"),
        ("BrainCircuit", "BrainCircuit"),
        ("  church ", "church"),
        ("x" * 64, "x" * 64),
        ("", ""),
        (None, ""),
    ],
)
def test_a_name_is_accepted_trimmed(value, expected):
    assert check_agent_icon(value) == expected
    assert coerce_agent_icon(value) == expected


@pytest.mark.parametrize("value", BAD_ICONS)
def test_anything_else_is_refused_on_write_and_read_as_bot(value):
    with pytest.raises(ValueError):
        check_agent_icon(value)
    assert coerce_agent_icon(value) == DEFAULT_AGENT_ICON == "bot"


@pytest.mark.asyncio
@pytest.mark.parametrize("icon", ["🤖", "<svg>", "x" * 65])
async def test_a_create_with_a_bad_icon_is_a_422_before_upstream(client, agents_service, seeded_user, icon):
    response = await client.post(f"/v1/agents/{seeded_user.id}/custom", json=_body(icon))

    assert response.status_code == 422
    assert agents_service.called("POST", _custom_path(seeded_user.id)) == []


@pytest.mark.asyncio
async def test_an_update_validate_and_render_refuse_a_bad_icon_too(client, agents_service, seeded_user):
    user = seeded_user.id
    put = await client.put(f"/v1/agents/{user}/custom/some-agent", json=_body("🤖"))
    validate = await client.post(f"/v1/agents/{user}/custom/validate", json=_body("🤖"))
    render = await client.post(f"/v1/agents/{user}/custom/render", json=_body("🤖"))

    assert (put.status_code, validate.status_code, render.status_code) == (422, 422, 422)


@pytest.mark.asyncio
async def test_a_good_icon_is_forwarded_trimmed(client, agents_service, seeded_user):
    agents_service.on("POST", _custom_path(seeded_user.id), httpx.Response(201, json=_SUMMARY))

    response = await client.post(f"/v1/agents/{seeded_user.id}/custom", json=_body("  banknote "))

    assert response.status_code == 201, response.text
    assert response.json()["icon"] == "banknote"
    sent = agents_service.called("POST", _custom_path(seeded_user.id))[0]
    assert json.loads(sent.content)["spec"]["icon"] == "banknote"


def test_reads_coerce_a_stored_bad_icon_instead_of_failing():
    public = AgentPublic.model_validate(
        {"id": "a1", "name": "Old", "description": "", "icon": "🧠", "is_active": True}
    )
    assert public.icon == "bot"
    detail = CustomAgentDetail.model_validate(
        {"id": "a1", "slug": "old", "name": "Old", "icon": "<svg>"}
    )
    assert detail.icon == "bot"
    # A platform agent's PascalCase name is left alone.
    assert AgentPublic.model_validate(
        {"id": "p1", "name": "Omni", "description": "", "icon": "BrainCircuit", "is_active": True}
    ).icon == "BrainCircuit"
