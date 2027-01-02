"""The oldest version of the mobile app that still works: open to all, and a wrong file stops the bridge."""
from __future__ import annotations

import pytest

import engine.product.release as release
from engine.product.release import VERSIONS_FILE, load_oldest_versions
from schema import OldestAppVersions


@pytest.mark.parametrize("platform", ["android", "ios"])
async def test_anybody_is_told_the_oldest_version_of_their_platform(app, client, monkeypatch, platform):
    # Nothing of the suite's stand-ins for a session: this one needs none.
    app.dependency_overrides.clear()
    monkeypatch.setattr(release, "OLDEST_VERSIONS", OldestAppVersions(android="1.2.3", ios="4.5.6"))
    answer = await client.get("/v1/app/release", params={"platform": platform})
    assert answer.status_code == 200, answer.text
    assert answer.json() == {"oldest": {"android": "1.2.3", "ios": "4.5.6"}[platform]}
    assert answer.headers["cache-control"] == "public, max-age=3600"
    assert answer.headers["x-ratelimit-limit"] == "60"


@pytest.mark.parametrize("query", [{"platform": "windows"}, {}])
async def test_an_unknown_platform_is_refused_and_not_cached(client, query):
    answer = await client.get("/v1/app/release", params=query)
    assert answer.status_code == 422 and "cache-control" not in answer.headers


def test_the_file_in_the_repository_is_right():
    assert load_oldest_versions(VERSIONS_FILE) == release.OLDEST_VERSIONS


@pytest.mark.parametrize("text", [
    'android = "1.0"\nios = "1.0.0"',            # not x.y.z
    'android = "v1.0.0"\nios = "1.0.0"',
    'android = "1.0.0-beta"\nios = "1.0.0"',
    'android = "01.0.0"\nios = "1.0.0"',
    'android = "1.0.0"',                          # a platform missing
    'android = "1.0.0"\nios = "1.0.0"\nweb = "1.0.0"',
    'android = 1.0.0',                            # no TOML
])
def test_a_wrong_file_stops_the_bridge_and_is_named(tmp_path, text):
    path = tmp_path / "oldest_app_version.toml"
    path.write_text(text, encoding="utf-8")
    with pytest.raises(RuntimeError, match="oldest_app_version.toml is wrong"):
        load_oldest_versions(path)


def test_a_missing_file_stops_the_bridge(tmp_path):
    with pytest.raises(RuntimeError, match="is wrong"):
        load_oldest_versions(tmp_path / "gone.toml")
