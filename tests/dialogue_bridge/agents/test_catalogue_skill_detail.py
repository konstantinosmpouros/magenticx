"""The bridge's catalogue preview: ``GET /v1/skills/catalogue/{source_id}/{skill_id}``.

Pinned here:

* the route needs a session (no CSRF: it is a read), has its own rate limit,
  and refuses malformed ids before anything is forwarded;
* it is one GET to the agents service with the internal headers and the Add's
  longer timeout — never retried, since a first open may be a download;
* the payload is validated into the public contract on the way out (unknown
  fields dropped, the file list bounded, bad encodings refused);
* upstream 404/422/502/503 reach the user with reviewed wording; anything else
  is a reviewed 502/503.
"""
from __future__ import annotations

import httpx
import pytest
from pydantic import ValidationError
from test_skills import FakeResponse, install_fake_client

import engine.agents.skills as skills_mod
from core.auth.session import require_current_user
from core.settings import settings
from engine.agents.skills import get_catalogue_skill_detail
from schema import CatalogueSkillDetail
from schema.agents.skills import CATALOGUE_SKILL_MAX_FILES

COMMIT = "c" * 40
ROW = {
    "source_id": "ecc",
    "source_label": "affaan-m/ECC",
    "skill_id": "postgres-patterns",
    "name": "postgres-patterns",
    "description": "Postgres patterns",
    "category": "database",
    "section": "developer",
    "licence": "MIT",
    "commit": COMMIT,
    "upstream_url": f"https://github.com/affaan-m/ECC/tree/{COMMIT}/skills/postgres-patterns",
}
FILES = [
    {"path": "SKILL.md", "content": "---\nname: postgres-patterns\n---\nBody", "encoding": "utf-8", "size": 34},
    {"path": "assets/logo.png", "content": "", "encoding": "base64", "size": 2048},
]
DETAIL = {**ROW, "content": FILES[0]["content"], "files": FILES}
URL = "/v1/skills/catalogue/ecc/postgres-patterns"


@pytest.fixture
def signed_in(app, seeded_user):
    async def override_current_user():
        return seeded_user

    app.dependency_overrides[require_current_user] = override_current_user
    yield
    app.dependency_overrides.pop(require_current_user, None)


# ---------------------------------------------------------------------------
# engine — the forwarding
# ---------------------------------------------------------------------------
async def test_the_detail_is_one_get_with_internal_headers_and_the_add_timeout(monkeypatch):
    calls: list = []
    install_fake_client(monkeypatch, lambda m, u, k: FakeResponse(json_data=DETAIL), calls)
    seen_timeouts: list = []
    real_factory = skills_mod.httpx.AsyncClient

    def factory(*args, **kwargs):
        seen_timeouts.append(kwargs.get("timeout"))
        return real_factory(*args, **kwargs)

    monkeypatch.setattr(skills_mod.httpx, "AsyncClient", factory)
    assert await get_catalogue_skill_detail(source_id="ecc", skill_id="postgres-patterns") == DETAIL
    assert len(calls) == 1
    method, url, kwargs = calls[0]
    assert method == "GET" and url.endswith("/skills/catalogue/ecc/postgres-patterns")
    assert kwargs["headers"]
    assert seen_timeouts == [settings.http.skills_remote_add_timeout]


@pytest.mark.parametrize(
    ("upstream", "expected", "wording"),
    [
        (404, 404, "no longer in the catalogue"),
        (502, 502, "could not be reached"),
        (503, 503, "not enabled"),
    ],
)
async def test_upstream_answers_are_mapped_to_reviewed_wording(monkeypatch, upstream, expected, wording):
    calls: list = []
    install_fake_client(
        monkeypatch, lambda m, u, k: FakeResponse(status_code=upstream, json_data={"detail": "internal"}), calls
    )
    with pytest.raises(Exception) as exc:
        await get_catalogue_skill_detail(source_id="ecc", skill_id="postgres-patterns")
    assert getattr(exc.value, "status_code", None) == expected
    assert wording in exc.value.detail
    assert len(calls) == 1                                # never retried


async def test_a_failed_verification_passes_its_reason_through(monkeypatch):
    reason = "This skill failed verification (checksum mismatch) and cannot be shown."
    install_fake_client(
        monkeypatch, lambda m, u, k: FakeResponse(status_code=422, json_data={"detail": reason})
    )
    with pytest.raises(Exception) as exc:
        await get_catalogue_skill_detail(source_id="ecc", skill_id="postgres-patterns")
    assert exc.value.status_code == 422 and exc.value.detail == reason


async def test_other_failures_are_reviewed_502_or_503(monkeypatch):
    install_fake_client(monkeypatch, lambda m, u, k: FakeResponse(json_data=["not", "a", "dict"]))
    with pytest.raises(Exception) as exc:
        await get_catalogue_skill_detail(source_id="ecc", skill_id="x")
    assert exc.value.status_code == 502

    install_fake_client(monkeypatch, lambda m, u, k: FakeResponse(status_code=500))
    with pytest.raises(Exception) as exc:
        await get_catalogue_skill_detail(source_id="ecc", skill_id="x")
    assert exc.value.status_code == 502

    install_fake_client(
        monkeypatch,
        lambda m, u, k: httpx.ConnectError("down", request=httpx.Request("GET", "http://agents.test")),
    )
    with pytest.raises(Exception) as exc:
        await get_catalogue_skill_detail(source_id="ecc", skill_id="x")
    assert exc.value.status_code == 503


# ---------------------------------------------------------------------------
# routes — the HTTP edge
# ---------------------------------------------------------------------------
async def test_the_route_requires_a_session(client):
    assert (await client.get(URL)).status_code in (401, 403)


async def test_the_route_serves_the_public_contract(client, signed_in, monkeypatch):
    upstream = {
        **DETAIL,
        "internal": "dropped",
        "files": [{**FILES[0], "sha256": "dropped"}, FILES[1]],
    }
    install_fake_client(monkeypatch, lambda m, u, k: FakeResponse(json_data=upstream))
    response = await client.get(URL)
    assert response.status_code == 200
    assert response.json() == DETAIL


async def test_the_route_refuses_malformed_ids_without_forwarding(client, signed_in, monkeypatch):
    calls: list = []
    install_fake_client(monkeypatch, lambda m, u, k: FakeResponse(json_data=DETAIL), calls)
    for bad in ("ECC/x", "ecc/Has-Caps", "ecc/-lead", "ecc/a_b", "ecc/" + "a" * 65, "ecc/x%2F..%2Fy"):
        assert (await client.get(f"/v1/skills/catalogue/{bad}")).status_code in (404, 422), bad
    assert calls == []


async def test_an_unknown_skill_is_a_404(client, signed_in, monkeypatch):
    install_fake_client(monkeypatch, lambda m, u, k: FakeResponse(status_code=404))
    assert (await client.get(URL)).status_code == 404


def test_the_public_contract_bounds_the_file_list():
    too_many = [{"path": f"f{i}.md"} for i in range(CATALOGUE_SKILL_MAX_FILES + 1)]
    with pytest.raises(ValidationError):
        CatalogueSkillDetail.model_validate({**ROW, "files": too_many})
    with pytest.raises(ValidationError):
        CatalogueSkillDetail.model_validate({**ROW, "files": [{"path": "a", "encoding": "latin-1"}]})
    with pytest.raises(ValidationError):
        CatalogueSkillDetail.model_validate({"source_id": "ecc"})   # identity fields required


def test_the_route_is_registered_with_its_own_rate_limit(app):
    routes = {getattr(r, "path", ""): r for r in app.routes}
    detail = routes["/v1/skills/catalogue/{source_id}/{skill_id}"]
    names = {getattr(dep.call, "__qualname__", "") for dep in detail.dependant.dependencies}
    assert any("rate_limit" in name or "_dependency" in name for name in names)
    assert skills_mod._AGENTS_CATALOGUE_DETAIL_ENDPOINT.endswith("/skills/catalogue")
