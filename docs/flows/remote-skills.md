# Remote Skills — the Skill Catalogue

The skill catalogue a user searches on Plugins → Skills (plan 51) is a set of allowlisted public sources — NVIDIA, Anthropic, ECC, the sickn33 collection, and four publishers that serve a `/.well-known/agent-skills/index.json` — indexed once a day by the **agents** service into `agent_runtime`. The only skills that ship in the image are the five [platform skills](#platform-skills). The mental model is four separate moments: a **daily sync** that reads only metadata and keeps a searchable index; a **search** that is one full-text query against that index; an **inspect**, where a user opens a result to read its `SKILL.md` and files before deciding; and an **Add**. A skill's content is downloaded only on the first inspect or Add of it by anyone — pinned to one upstream commit, checked file by file against it, and stored once as a shared, immutable copy that every later inspect reads and every user who adds the same skill points at. The **dialogue_bridge** only forwards a search, an inspect and an Add; only the agents service ever reaches a remote source.

---

## Services Involved

```mermaid
flowchart LR
    UI["agentic_ui<br/>Skills tab"] -->|"GET /v1/skills/catalogue<br/>GET …/catalogue/{src}/{skill}<br/>POST …/remote/{src}/{skill}"| B["dialogue_bridge<br/>(forward only)"]
    B -->|"internal, mTLS"| A["agents"]
    A -->|"daily sync + first inspect / Add"| GH["github.com · api.github.com<br/>raw.githubusercontent.com"]
    A -->|"daily sync + first inspect / Add"| WK["vercel.com · supabase.com<br/>developers.cloudflare.com · agentskills.io"]
    A --> DB[("agent_runtime<br/>skill_catalogue · remote_skill_manifest<br/>remote_skill_files · skill_pool")]
```

---

## Phase 1 — The daily sync

A lifespan task (`run_remote_skill_sync_loop`) runs a pass about two minutes after boot and then every 24 h ± 10 %, under a Postgres advisory lock so two replicas never sync at once. Sources are visited **one at a time**, so peak memory is one parsed tree (~50 MB for the largest), never several. Nothing in this phase downloads skill content.

```mermaid
flowchart TD
    S["source (allowlist, in code)"] --> H{"branch head changed?<br/>git info/refs — no REST quota"}
    H -- "no, and last pass succeeded" --> U["unchanged — done"]
    H -- yes --> T["tree @ commit<br/>1 REST call"]
    T -- truncated --> F["record error,<br/>keep previous catalogue"]
    T --> G{"per skill: structural gates<br/>name · caps · symlinks · risk"}
    G -- refused --> R["row with refusal"]
    G -- passes --> M{"SKILL.md (+LICENSE) blob SHA<br/>same as last pass?"}
    M -- yes --> RE["reuse metadata — no read"]
    M -- no --> RD["read SKILL.md @ commit<br/>verify blob SHA · frontmatter · licence"]
    RE --> W["one transaction:<br/>upsert rows · replace manifests ·<br/>withdraw what vanished"]
    RD --> W
    R --> W
```

The "did it change?" check reads git's smart-HTTP ref advertisement (`{repo}.git/info/refs?service=git-upload-pack`) rather than the REST API, because an anonymous conditional REST request **still costs quota even when GitHub answers 304** (measured). REST is spent only on the tree, and only when a source moved: at most four calls a day against an anonymous allowance of 60 an hour, so no GitHub token exists to leak.

A `.well-known` source is simpler: its index is one small JSON document; its sha256 is the source's version. Each entry must carry a `sha256:` digest, an artifact type of `archive` or `skill-md`, and a URL that resolves — relative URLs against the index — onto an allowlisted host.

---

## Phase 2 — The gates

Every skill the sync sees gets a row in `skill_catalogue`; one that fails a gate carries its `refusal` reason and is invisible to search and Add. Keeping refused rows is what lets the next pass skip re-reading them.

| Gate | Decided from | Refuses |
| --- | --- | --- |
| Name | tree | anything but lowercase ASCII alphanumerics with single hyphens, ≤ 64 chars |
| Structure | tree | symlinks, submodules, unsafe or > 6-deep paths, binary executables, > 128 files, > 2 MiB per file, > 8 MiB per skill, no `SKILL.md` |
| Publisher risk label | the source's own index (sickn33) | anything not `safe`/`none` — before a single file is read |
| `SKILL.md` | the file's bytes | no frontmatter, missing `name`/`description`, or a `name` that differs from the folder — deepagents would skip it silently |
| Licence | frontmatter, then the skill's own LICENSE file, then (ECC only) the repo licence | proprietary or "all rights reserved" wording, an unrecognised licence, or none at all |

The licence check is a **strict allowlist** of SPDX-style identifiers (MIT, Apache-2.0, BSD, ISC, MPL-2.0, CC-BY-4.0, CC0, …): an unrecognised licence is refused, because "probably fine" is not something a filter can promise. A `.well-known` skill has no licence of its own — the publisher distributes it from its own domain for agents to use — and the UI says so.

---

## Phase 3 — Search

`GET /v1/skills/catalogue?q=` is forwarded to `GET /skills/catalogue/search`, which runs one full-text query: a generated `tsvector` (name and folder id weighted highest, then category, then description) with a GIN index, each query term a prefix match so results appear while the user is still typing. Free text never reaches the SQL text — terms are reduced to `[a-z0-9]{2,32}` and bound as a parameter. An empty query is an alphabetical browse page whose `total` is the size of the whole catalogue. Rows are filtered to the current allowlist, so a source removed from the code stops being searchable at once.

The UI debounces keystrokes (250 ms) and aborts a superseded request, so a slow answer for `pos` can never overwrite the results for `postgres`.

---

## Phase 3.5 — Inspect before Add

The Skills tab has what the user has on top ("Your skills", the four built-in ones among them) and Browse under it, a run of **sections** as on the Connectors tab: New & noteworthy, Developer tools, AI & GPU, Business & marketing, Productivity & research, Documents & content, Security — each six compact rows in two columns (`useSkillSections`: one search per section, `limit` 12, what the user already has left out), a section's **See all** opening its full list, paged on the server (`section=` plus `limit` / `offset`). Which section a skill is in is decided only by the agents service, deterministically, from `skill_catalogue.source_id` and `category` (`harness/skill_registry/sections.py`, one table): the first match wins — the source rules (`nvidia` → AI & GPU, `anthropic` → Documents & content, `vercel` / `supabase` / `cloudflare` / `ecc` / `agentskills` → Developer tools), then the category rules (lower-cased), else Productivity & research. New & noteworthy is a featured shelf on top (sources `anthropic`, `vercel`, `supabase`, `cloudflare`): its skills stay in their own section too. `section_of` names each search row's `section`; `section_filter` is the same rule as a SQL condition with bound values, so a section pages in the database; an unknown section is a 422 (the bridge passes `section` through, refusing anything not id-shaped). A search shows the user's skills that match, then one paged list of the catalogue; the skills a user made themselves are in no catalogue and sit only in "Your skills". A skill's tile is the logo of who makes it (`lib/skillMakers.ts`: the source id → the maker's site, its icon through the bridge's favicon route like a connector's); a new source gets a line there. A skill of `sickn33` (a collection of many people's skills) and the user's own show the Plugins icon. A row opens the skill's own page, `/plugins/skill/<skill_id>?source=<source_id>`: its provenance (source, the version an Add would pin, licence, the upstream link), SKILL.md rendered and the file tree with the selected file beside it (`GET …/skills/catalogue/{source_id}/{skill_id}`). **Opening adds nothing**: the page's Add skill, or the row's +, adds it. Once added, the same page (now `/plugins/skill/<name>`, read from your list) carries a switch per deep agent, on the per-agent assignment calls an agent's Skills tab uses, and Remove.

```mermaid
sequenceDiagram
    participant UI as agentic_ui
    participant B as dialogue_bridge
    participant A as agents
    participant S as source
    participant DB as agent_runtime

    UI->>B: GET /v1/skills/catalogue/{src}/{skill} (session, first open only)
    B->>A: GET /skills/catalogue/{src}/{skill} (one attempt, Add's timeout)
    A->>DB: catalogue row — exists, no refusal, not withdrawn?
    alt copy already stored at this content ref
        A->>DB: paths, sizes, small text only (no blobs)
    else nobody has added or opened it yet
        A->>S: same verified download as an Add (one per copy, shared by concurrent opens)
        A->>DB: keep the copy (remote_skill_files, no pool row)
    end
    A-->>B: 200 CatalogueSkillDetail
    B-->>UI: 200 (validated, ≤ 500 files)
```

- **Same gates as an Add.** Unknown, refused, withdrawn and off-allowlist skills are one 404; `REMOTE_SKILLS_ENABLED=false` answers 503.
- **Same download as an Add.** The files come from the shared copy at the catalogue row's content ref. When nobody holds it yet, `fetch_remote_copy` runs exactly as for an Add (manifest, pinned commit, blob SHA per file or the publisher's sha256, the caps, the `SKILL.md` check, 60 s wall clock), and the verified copy is written with `put_remote_copy` — no pool row. A copy that fails verification is never stored (422 with the reason); an unreachable source is a 502.
- **Cached as the copy itself.** A second open, by anyone, is a database read, and a later Add finds the copy and is one pool row. Concurrent opens of one skill share one download (an in-process single-flight; a request that goes away does not cancel it).
- **Capped like the platform detail.** UTF-8 text up to 256 KB per file inline, at most 500 files and 2 MB of text; a binary, a larger file or one past the cap is path and size only (empty `content`, `encoding` `base64`). The stored-copy read computes sizes in SQL and never selects a blob. Nothing is executed: a script is shown as text.
- **Limits.** A session is all the bridge asks for (no user id in the path, no CSRF — it is a read), with its own per-session bucket of 30 a minute (`SKILL_CATALOGUE_DETAIL_RATE_LIMIT_*`), tighter than search because a first open can download.
- **UI.** `useSkillPage` reads the detail when the skill's page opens (`getCatalogueSkillDetail`); a failure shows inline with a Retry.

---

## Phase 4 — Add

```mermaid
sequenceDiagram
    participant UI as agentic_ui
    participant B as dialogue_bridge
    participant A as agents
    participant S as source
    participant DB as agent_runtime

    UI->>B: POST /v1/skills/users/{uid}/remote/{src}/{skill} (CSRF)
    B->>A: POST /users/{uid}/skills/remote/{src}/{skill} (one attempt, no retry)
    A->>DB: catalogue row — exists, no refusal, not withdrawn?
    A->>DB: name already in the pool? → 409
    alt copy already stored at this content ref
        A->>DB: one skill_pool row (O(1))
    else first Add of this content
        A->>DB: manifest (path, blob SHA, size)
        A->>S: each file @ pinned commit, 8 in parallel
        A->>A: git blob SHA = manifest? caps? SKILL.md valid?
        A->>DB: copy + pool row, one transaction
    end
    A-->>B: 201 pool entry with provenance
    B-->>UI: 201
```

A copy is keyed by a **content ref** — the sha256 of the skill's sorted `path → blob SHA` list — not by commit, so an upstream commit that leaves a skill untouched does not create a second copy. A `.well-known` archive is verified against its sha256 and unpacked **in memory**: never `extractall`; no symlinks, hard links or devices; no absolute or `..` paths; a single top-level folder is stripped; gzip is inflated under a hard output ceiling so a few kilobytes cannot expand into gigabytes. The whole Add runs under a 60 s wall clock.

Once added, a skill **never changes underneath the user**: their pool row pins the content ref, and `read_files` resolves it from `remote_skill_files`. Nothing auto-updates.

---

## Platform skills

Plan 44. Five skills ship **with the platform**, locally, never in Postgres: Anthropic's document skills `docx`, `xlsx`, `pptx`, `pdf` (Apache-2.0 since 2026-11-06) and our own `workflows` (MIT), in `magenticx/agents/harness/skill_registry/platform_skills/`. Every deep agent mounts them read-only at `/platform_skills/`, and the sandbox box (`sandbox/box/platform_skills`) carries the document skills' bytes at the same path, so their scripts run in `execute` as their `SKILL.md` says.

**Our own skill.** `workflows` teaches an agent to design, build, test and improve a workflow ([workflows](workflows.md)): a `SKILL.md` with the method, and small files it opens when needed (kinds of step, data, a checklist, failures, one file per pattern). It has no upstream: it is edited by hand, the `own` line of `SOURCE` names it, `scripts/platform_skills.py` never writes or deletes it, the `tree` hash leaves it out, and it is not copied to the sandbox (it has no scripts). `tests/agents/test_workflows_skill.py` builds every example in it with the real `draft_patch` operations, validates it strictly, runs it on the engine, and compares the limits and messages it states with the code. Another skill of our own: its folder with a `SKILL.md` and a `LICENSE.txt`, and its name in `OWN_SKILLS` (the script) and on the `own` line.

| Step | What happens |
| --- | --- |
| **Build** | `scripts/platform_skills.py` takes the document skills from `anthropics/skills` at one commit and adapts them: a "Platform notes" block in each `SKILL.md` (`execute`, absolute `/platform_skills/<name>/scripts/…` paths, nothing installable, `view_image`, `present_artifact`), and text for tools the box lacks (markitdown, OCR, pdftk, ImageMagick) replaced. Each skill keeps its `LICENSE.txt` and gains a `CHANGES.md` (Apache-2.0 §4(b)). `SOURCE` records the repo, the commit, each skill's upstream content ref and a hash of the adapted tree; tests in both repos recompute that hash. |
| **Sync** | A remote skill whose id or name is a platform skill is catalogued with the refusal `a platform skill`: never read, no manifest, not searchable, not addable (a 404 like any refusal). `reconcile_platform_skills` runs after every pass, so rows admitted before the platform shipped the skill are refused and their manifests dropped even when their source is "unchanged". |
| **Update** | When the catalogue's upstream content ref of a platform skill differs from the one pinned in `SOURCE`, the sync logs `platform_skill_update_available` (skill, upstream commit, pinned commit). Nothing is written: the update is local, `python scripts/platform_skills.py update [<commit>]`, which rebuilds the document skills and copies them to the sibling `sandbox` repo. Review the diff, run both repos' tests, release the sandbox first. |
| **Show** | The Skills tab folds them at the foot of your skills list (**Built-in skills · N · always on**, closed by default), read-only: each row is marked *Always on* and shows the front-matter description; opening a row shows the source (`anthropics/skills`, or `mAgenticX` for our own), the pinned commit (7 characters, linked upstream at that commit; our own has none), the licence its `LICENSE.txt` carries, its file count and its file tree (the files on the left, the selected one on the right). There is no remove, add or per-agent toggle, and each agent's Skills tab lists them as *Always on*. The data is two reads (below). |
| **Off** | `PLATFORM_SKILLS_ENABLED=false` drops the mount; the next pass clears the refused sources' `source_ref`, so the following pass re-admits their copies on their own merits. The Skills tab's Platform page then says they are switched off (the list is empty, never an error). |

The two reads, same for every user (a session is all the bridge asks for; no user id in the path):

| Bridge (`/v1`) | Agents (internal) | Returns |
| --- | --- | --- |
| `GET /v1/skills/platform` | `GET /skills/platform` | `[PlatformSkill]` — `name`, `description`, `licence` (`Apache-2.0`, or `null` when the `LICENSE.txt` wording is not recognised), `source_label` (`owner/repo`), `source_repo`, `source_commit`, `upstream_url` (the skill's folder at that commit; GitHub https only), `file_count` (`__pycache__` excluded). `[]` when the tier is off. |
| `GET /v1/skills/platform/{name}` | `GET /skills/platform/{name}` | `PlatformSkillDetail` — the row plus `content`, the whole `SKILL.md`, and `files`, every shipped file sorted by path (`SkillFile`: UTF-8 text up to 256 KB inline; a binary, larger or over-cap file by path and size only, empty `content`, `encoding` `base64`; at most 500 files and 2 MB of text; a file resolving outside the skill folder is never listed). 404 for an unknown name or with the tier off; a name outside `[a-z0-9-]` is refused at both edges before any lookup. |

The agents service builds the rows once per process (`platform_listing.py`, an `lru_cache` keyed on the folder and its `SOURCE`), reusing the sync's own `check_skill_md` (a `SKILL.md` the agent would skip is not listed) and `detect_licence_text`. A name is looked up among the listed skills, never joined onto a path. The bridge forwards both reads uncached; an upstream 404 stays a 404, any other failure is a reviewed 502/503.

## Sharp Edges and Behavioral Notes

- **`REMOTE_SKILLS_ENABLED` is the kill switch, on by default.** Set it false and no sync starts, no request leaves the service, search returns an empty page with `remote_enabled: false` (the UI explains it), and Add answers 503. Skills users already added keep working — reading a copy does not check the flag.
- **Refused looks the same as missing.** Add answers 404 for an unknown, refused or withdrawn skill alike, so the reason a skill was refused is not an oracle.
- **A failed source keeps its last good catalogue.** A truncated tree, an unreachable host, or a file read that still fails after one retry aborts *that source's* pass and records `last_error` on `remote_skill_sources`; its rows are untouched. A bytes-do-not-match-the-tree failure is treated the same way, never as a per-skill refusal.
- **Withdrawn, not deleted.** A skill that disappears upstream is marked `withdrawn_at`. Users who hold it keep their copy; nobody new can add it.
- **One name per pool.** The pool's key is `(user_id, skill_name)` and the agent sees `/skills/<name>/`, so two sources publishing the same folder name cannot both be held — the second Add is a 409.
- **Scripts are stored, never run.** Skills ship scripts (hundreds per large source). Nothing runs them on their own. With sandboxed execution on (plan 11 — on for Dennis), an agent can run one only through `execute`, inside the gVisor box and after the user approves it; skill scripts must never get any other path to run.
- **Legacy `global` pool entries.** A pointer into the bundled catalogue an older image seeded onto the volume. Still read from `global/skills/<category>/<name>/` so nothing a user holds breaks silently; no code path creates one.
- **Inspected copies are kept.** Opening a skill nobody holds stores its verified copy even if nobody ever adds it. That growth is bounded by the admitted catalogue (every skill is ≤ 8 MiB under the gates), and the per-session limit slows anyone walking it. Like a copy every holder removed, it is never pruned today.
- **Licence strings are self-declared by publishers.** The gate filters on them; it does not certify them.

---

## File Map

| Concern | File | What to look for |
| --- | --- | --- |
| Allowlist + every gate | [magenticx/agents/harness/skill_registry/remote/sources.py](../../magenticx/agents/harness/skill_registry/remote/sources.py) | `SOURCES`, `ALLOWED_HOSTS`, `evaluate_licence`, `check_skill_md`, caps |
| Outbound HTTP | [magenticx/agents/harness/skill_registry/remote/client.py](../../magenticx/agents/harness/skill_registry/remote/client.py) | redirect allowlist per hop, byte ceilings, `head_commit` via `info/refs` |
| Daily sync | [magenticx/agents/harness/skill_registry/remote/sync.py](../../magenticx/agents/harness/skill_registry/remote/sync.py) | `sync_source`, `run_sync_pass`, `reconcile_platform_skills`, `run_remote_skill_sync_loop`, `content_ref_for` |
| Platform skills | [magenticx/agents/harness/skill_registry/platform.py](../../magenticx/agents/harness/skill_registry/platform.py), `platform_skills/`, [scripts/platform_skills.py](../../scripts/platform_skills.py) | `PLATFORM_REFUSAL`, `platform_skills()`, `SOURCE`, the `update` command |
| Platform skills, shown | [magenticx/agents/harness/skill_registry/platform_listing.py](../../magenticx/agents/harness/skill_registry/platform_listing.py), [magenticx/dialogue_bridge/engine/agents/skills.py](../../magenticx/dialogue_bridge/engine/agents/skills.py), [usePlatformSkills.ts](../../magenticx/agentic_ui/src/shared/hooks/usePlatformSkills.ts), [builtInSkills.ts](../../magenticx/agentic_ui/src/features/plugins/lib/builtInSkills.ts), [AgentSkills.tsx](../../magenticx/agentic_ui/src/features/agents/components/detail/AgentSkills.tsx) | `list_platform_skills`, `get_platform_skill`, `list_platform_skills` / `get_platform_skill_detail` (bridge), their rows among "Your skills" and their names |
| Add-time download | [magenticx/agents/harness/skill_registry/remote/fetch.py](../../magenticx/agents/harness/skill_registry/remote/fetch.py) | `fetch_remote_copy`, `unpack_archive`, `_gunzip_bounded` |
| Tables, search SQL, remote reads | [magenticx/agents/harness/skill_registry/store.py](../../magenticx/agents/harness/skill_registry/store.py) + [tables/](../../magenticx/agents/harness/skill_registry/tables/) | `SkillStore.read_files`; `schema.DDL`, `catalogue_search.search_catalogue`, `catalogue_sync.apply_source_sync`, `pool.add_remote`, `remote_copies.put_remote_copy` / `read_remote_copy_preview` |
| Add and inspect decisions, provenance | [magenticx/agents/harness/skill_registry/user_registry.py](../../magenticx/agents/harness/skill_registry/user_registry.py) | `add_remote_to_user`, `get_catalogue_skill_detail`, `_shared_preview_download`, `_preview_files`, `search_catalogue`, `_provenance` |
| Agents routes | [magenticx/agents/router/skills.py](../../magenticx/agents/router/skills.py) | `/skills/catalogue/search`, `/skills/catalogue/{src}/{skill}`, `/skills/remote/sources`, `/users/{uid}/skills/remote/…` |
| Settings | [magenticx/agents/core/settings.py](../../magenticx/agents/core/settings.py) | `RemoteSkillsSettings` |
| Bridge forwarding | [magenticx/dialogue_bridge/engine/agents/skills.py](../../magenticx/dialogue_bridge/engine/agents/skills.py), [router/agents/skills.py](../../magenticx/dialogue_bridge/router/agents/skills.py) | `search_catalogue`, `get_catalogue_skill_detail` and `add_remote_skill_to_user_pool` (both never retried) |
| Bridge rate limits | [magenticx/dialogue_bridge/core/security/rate_limit.py](../../magenticx/dialogue_bridge/core/security/rate_limit.py) | `skill_catalogue_search_rate_limit`, `skill_catalogue_detail_rate_limit`, `skill_remote_add_rate_limit` |
| Sections | [magenticx/agentic_ui/src/features/plugins/hooks/useSkillSections.ts](../../magenticx/agentic_ui/src/features/plugins/hooks/useSkillSections.ts), [magenticx/agents/harness/skill_registry/sections.py](../../magenticx/agents/harness/skill_registry/sections.py) | the Skills tab's sections: the one rule (source, then category, else Productivity & research) and the featured shelf; six rows a section |
| UI search, inspect + Add | [magenticx/agentic_ui/src/features/plugins/hooks/useCatalogueSearch.ts](../../magenticx/agentic_ui/src/features/plugins/hooks/useCatalogueSearch.ts), [useSkillPage.ts](../../magenticx/agentic_ui/src/features/plugins/hooks/useSkillPage.ts), [SkillsList.tsx](../../magenticx/agentic_ui/src/features/plugins/components/SkillsList.tsx), [SkillPage.tsx](../../magenticx/agentic_ui/src/features/plugins/components/SkillPage.tsx) (`skills_parts/`: `SkillHero`, `SkillInside`, `SkillAside`, `SkillAgents`) | debounce + abort; the paged list and its + / ✓; the skill's page (catalogue detail read once, never adding; your skill through the shell's cache); per-agent switches |
