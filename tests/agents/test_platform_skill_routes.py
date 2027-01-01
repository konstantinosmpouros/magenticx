"""The platform skills' read-only routes (plan 44): what the Skills tab shows.

Pinned here:

* ``GET /skills/platform`` lists the shipped skills: the four document skills with the
  front-matter description, the licence their LICENSE.txt carries, the repo and
  commit ``SOURCE`` pins, a link to the folder upstream and a file count, and our own with no repo, commit or link;
* it is empty when the tier is off (setting or folder), never an error;
* ``GET /skills/platform/{name}`` returns the full SKILL.md text, 404s an
  unknown name, refuses a malformed one, and never reads outside the folder;
* the detail lists every shipped file sorted by path: text inline, a binary or
  oversized file by path and size only, at most 500 files and 2 MB of text,
  and never a file that resolves outside the skill folder;
* a SKILL.md the agent would skip is not listed;
* both routes are internal.
"""
from __future__ import annotations

import importlib

import pytest

COMMIT = "e4bb5d960d87126ff3b3a8af1a104b7db67560ba"


@pytest.fixture()
def settings(agents_service):
    return importlib.import_module("core.settings").settings


def _skill(root, name: str, *, description: str = "Does things", licence: str | None = "Apache License\nVersion 2.0, January 2004\n") -> None:
    folder = root / name
    (folder / "scripts").mkdir(parents=True)
    (folder / "SKILL.md").write_text(
        f"---\nname: {name}\ndescription: {description}\nlicense: Complete terms in LICENSE.txt\n---\n\n# {name}\n",
        encoding="utf-8",
    )
    if licence is not None:
        (folder / "LICENSE.txt").write_text(licence, encoding="utf-8")
    # newline="\n": the detail returns the bytes as shipped, CRLF-free on every OS.
    (folder / "scripts" / "run.py").write_text("print(1)\n", encoding="utf-8", newline="\n")
    (folder / "scripts" / "__pycache__").mkdir()
    (folder / "scripts" / "__pycache__" / "run.cpython-312.pyc").write_bytes(b"\0")


@pytest.fixture()
def platform_root(settings, monkeypatch, tmp_path):
    root = tmp_path / "platform_skills"
    root.mkdir()
    (root / "SOURCE").write_text(f"repo https://github.com/anthropics/skills\ncommit {COMMIT}\n", encoding="utf-8")
    monkeypatch.setattr(settings.filesystem, "platform_skills_root", root)
    monkeypatch.setattr(settings.filesystem, "platform_skills_enabled", True)
    return root


async def test_lists_the_shipped_document_skills(client, internal_headers):
    response = await client.get("/skills/platform", headers=internal_headers)
    assert response.status_code == 200
    rows = response.json()
    assert [row["name"] for row in rows] == ["docx", "pdf", "pptx", "workflows", "xlsx"]
    ours = next(row for row in rows if row["name"] == "workflows")
    assert ours["description"] and ours["file_count"] > 3
    assert (ours["licence"], ours["source_label"]) == ("MIT", "mAgenticX")
    assert (ours["source_repo"], ours["source_commit"], ours["upstream_url"]) == ("", "", None)
    for row in rows:
        if row is ours:
            continue
        assert row["description"]
        assert row["licence"] == "Apache-2.0"
        assert row["source_label"] == "anthropics/skills"
        assert row["source_repo"] == "https://github.com/anthropics/skills"
        assert len(row["source_commit"]) == 40
        assert row["upstream_url"] == f"https://github.com/anthropics/skills/tree/{row['source_commit']}/skills/{row['name']}"
        assert row["file_count"] >= 3  # SKILL.md, LICENSE.txt, CHANGES.md at least
        assert "content" not in row


async def test_a_row_carries_the_front_matter_and_counts_real_files_only(client, internal_headers, platform_root):
    _skill(platform_root, "docx", description="Word files")
    rows = (await client.get("/skills/platform", headers=internal_headers)).json()
    assert rows == [{
        "name": "docx", "description": "Word files", "licence": "Apache-2.0",
        "source_label": "anthropics/skills", "source_repo": "https://github.com/anthropics/skills",
        "source_commit": COMMIT, "upstream_url": f"https://github.com/anthropics/skills/tree/{COMMIT}/skills/docx",
        "file_count": 3,  # SKILL.md, LICENSE.txt, scripts/run.py — not the .pyc
    }]


async def test_an_unrecognised_licence_reads_as_none(client, internal_headers, platform_root):
    _skill(platform_root, "docx", licence=None)
    _skill(platform_root, "pdf", licence="Some bespoke terms.")
    rows = (await client.get("/skills/platform", headers=internal_headers)).json()
    assert [row["licence"] for row in rows] == [None, None]


async def test_a_skill_md_the_agent_would_skip_is_not_listed(client, internal_headers, platform_root):
    _skill(platform_root, "docx")
    broken = platform_root / "pdf"
    broken.mkdir()
    (broken / "SKILL.md").write_text("no front matter here\n", encoding="utf-8")
    rows = (await client.get("/skills/platform", headers=internal_headers)).json()
    assert [row["name"] for row in rows] == ["docx"]
    assert (await client.get("/skills/platform/pdf", headers=internal_headers)).status_code == 404


@pytest.mark.parametrize("off", ["setting", "folder"])
async def test_the_list_is_empty_when_the_tier_is_off(client, internal_headers, settings, monkeypatch, tmp_path, off):
    if off == "setting":
        monkeypatch.setattr(settings.filesystem, "platform_skills_enabled", False)
    else:
        monkeypatch.setattr(settings.filesystem, "platform_skills_root", tmp_path / "missing")
    response = await client.get("/skills/platform", headers=internal_headers)
    assert response.status_code == 200 and response.json() == []
    assert (await client.get("/skills/platform/docx", headers=internal_headers)).status_code == 404


async def test_the_detail_returns_the_whole_skill_md(client, internal_headers):
    response = await client.get("/skills/platform/pdf", headers=internal_headers)
    assert response.status_code == 200
    body = response.json()
    assert body["name"] == "pdf" and body["licence"] == "Apache-2.0"
    assert body["content"].startswith("---\nname: pdf\n")
    assert "Platform notes (mAgenticX)" in body["content"]


async def test_the_detail_404s_an_unknown_skill_and_refuses_a_malformed_name(client, internal_headers):
    assert (await client.get("/skills/platform/odt", headers=internal_headers)).status_code == 404
    for bad in ("..%2FSOURCE", "PDF", "-pdf", "x" * 65):
        assert (await client.get(f"/skills/platform/{bad}", headers=internal_headers)).status_code in (404, 422), bad


async def test_the_detail_never_reads_outside_the_listed_skills(client, internal_headers, platform_root):
    _skill(platform_root, "docx")
    # A folder with a SKILL.md whose name does not match is not a listed skill.
    stray = platform_root / "other"
    stray.mkdir()
    (stray / "SKILL.md").write_text("---\nname: docx\ndescription: imposter\n---\n", encoding="utf-8")
    assert (await client.get("/skills/platform/other", headers=internal_headers)).status_code == 404
    rows = (await client.get("/skills/platform", headers=internal_headers)).json()
    assert [row["name"] for row in rows] == ["docx"]


# ------------------------------------------------------------- the detail's files
@pytest.fixture()
def listing(agents_service):
    module = importlib.import_module("harness.skill_registry.platform_listing")
    module._detail_files.cache_clear()
    yield module
    module._detail_files.cache_clear()


async def test_the_detail_lists_every_shipped_file_sorted_with_text_inline(client, internal_headers, platform_root, listing):
    _skill(platform_root, "docx")
    (platform_root / "docx" / "assets").mkdir()
    (platform_root / "docx" / "assets" / "logo.png").write_bytes(b"\x89PNG\r\n\x1a\n\xff\xfe")
    body = (await client.get("/skills/platform/docx", headers=internal_headers)).json()
    files = {item["path"]: item for item in body["files"]}
    assert [item["path"] for item in body["files"]] == [
        "LICENSE.txt", "SKILL.md", "assets/logo.png", "scripts/run.py",  # never the .pyc
    ]
    assert len(body["files"]) == body["file_count"]
    assert files["scripts/run.py"] == {"path": "scripts/run.py", "content": "print(1)\n", "encoding": "utf-8", "size": 9}
    assert files["SKILL.md"]["content"] == body["content"]
    # A binary carries its path and size only — the viewer's placeholder.
    assert files["assets/logo.png"] == {"path": "assets/logo.png", "content": "", "encoding": "base64", "size": 10}


async def test_a_text_file_over_the_per_file_limit_comes_without_its_text(client, internal_headers, platform_root, listing, monkeypatch):
    _skill(platform_root, "docx")
    (platform_root / "docx" / "big.xsd").write_text("x" * 65, encoding="utf-8")
    monkeypatch.setattr(listing, "_MAX_INLINE_FILE_BYTES", 64)
    files = {item["path"]: item for item in (await client.get("/skills/platform/docx", headers=internal_headers)).json()["files"]}
    assert files["big.xsd"] == {"path": "big.xsd", "content": "", "encoding": "base64", "size": 65}
    assert files["scripts/run.py"]["content"] == "print(1)\n"


async def test_the_file_and_content_caps_hold(client, internal_headers, platform_root, listing, monkeypatch):
    _skill(platform_root, "docx")
    for index in range(6):
        (platform_root / "docx" / f"ref_{index}.md").write_text("y" * 10, encoding="utf-8")
    monkeypatch.setattr(listing, "_MAX_DETAIL_FILES", 5)
    monkeypatch.setattr(listing, "_MAX_DETAIL_CONTENT_BYTES", 25)
    files = (await client.get("/skills/platform/docx", headers=internal_headers)).json()["files"]
    assert len(files) == 5
    assert sum(len(item["content"].encode("utf-8")) for item in files) <= 25
    # Past the content cap a file is still listed, by path and size only.
    withheld = [item for item in files if not item["content"]]
    assert withheld and all(item["encoding"] == "base64" and item["size"] > 0 for item in withheld)


async def test_a_file_resolving_outside_the_skill_folder_is_never_listed(client, internal_headers, platform_root, listing, tmp_path):
    _skill(platform_root, "docx")
    secret = tmp_path / "secret.txt"
    secret.write_text("do not read", encoding="utf-8")
    outside_dir = tmp_path / "outside"
    outside_dir.mkdir()
    (outside_dir / "loot.txt").write_text("do not read either", encoding="utf-8")
    try:
        (platform_root / "docx" / "escape.txt").symlink_to(secret)
        (platform_root / "docx" / "escape_dir").symlink_to(outside_dir, target_is_directory=True)
    except OSError:
        pytest.skip("this platform cannot create symlinks without privileges")
    body = (await client.get("/skills/platform/docx", headers=internal_headers)).json()
    paths = [item["path"] for item in body["files"]]
    assert "escape.txt" not in paths and not any(path.startswith("escape_dir/") for path in paths)
    assert all("do not read" not in item["content"] for item in body["files"])
    assert body["file_count"] == len(body["files"]) == 3


async def test_the_shipped_skills_return_their_whole_tree(client, internal_headers, listing):
    for name in ("docx", "pdf", "pptx", "workflows", "xlsx"):
        body = (await client.get(f"/skills/platform/{name}", headers=internal_headers)).json()
        paths = [item["path"] for item in body["files"]]
        assert paths == sorted(paths) and "SKILL.md" in paths
        assert len(paths) == body["file_count"] <= listing._MAX_DETAIL_FILES
        assert sum(len(item["content"].encode("utf-8")) for item in body["files"]) <= listing._MAX_DETAIL_CONTENT_BYTES


async def test_platform_routes_require_internal_caller(client):
    assert (await client.get("/skills/platform")).status_code == 403
    assert (await client.get("/skills/platform/pdf")).status_code == 403
