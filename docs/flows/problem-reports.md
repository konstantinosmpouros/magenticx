# Report a bug, and the oldest app that works

Two small things the product says and hears about itself, both in `dialogue_bridge`. A signed-in person can **report a bug** from the agentic UI or the mobile app: a few words and, if they want, one picture. It is kept in `problem_reports` and is not shown anywhere in the platform. And the bridge tells the mobile app **the oldest version that still works**, so an app that is too old can say so instead of failing. Whether a newer version is out, the app asks the store itself.

On the screen it is called **Report a bug**. The address, the table and the code say `problem`, because the mobile app is built on them.

Not the same as reporting a conversation or an answer (`conversation_reports`, [conversation-management](conversation-management.md)): that one is about what an agent said, and is tied to the conversation.

---

## Services Involved

```mermaid
flowchart LR
    APP["mobile app"] -->|"report, oldest version"| DB["dialogue_bridge"]
    WEB["agentic_ui"] -->|"report"| DB
    DB -->|"problem_reports"| PG["chat_postgres"]
```

---

## A report, from the form to the table

```mermaid
sequenceDiagram
    participant U as Person
    participant B as dialogue_bridge
    participant P as chat_postgres
    U->>B: POST /v1/problems/{user_id}
    B->>B: size, type, then the picture written anew
    B->>P: the report
    B-->>U: 201 {id}
```

## Sending

In the agentic UI there is one way in: the profile menu → Help → **Report a bug**.

`POST /v1/problems/{user_id}`, signed in (the browser's cookies or the app's bearer), with CSRF like every other change.

| Field | Rule |
| --- | --- |
| `words` | 1 to 2000 characters after trimming |
| `source` | `app` or `web` |
| `version` | At most 40 characters: the app's version, or the UI's own from `/version.txt` |
| `device` | At most 200 characters, in plain words: "Chrome 143, Windows 11" |
| `picture` | `null`, or `{name, mime, data}` with base64 `data`: PNG, JPEG or WebP, at most 5 MB decoded |

| Answer | When |
| --- | --- |
| 201 `{"id"}` | Kept |
| 413 | The picture is too large; known from the length of the base64, before it is decoded |
| 422 | Another type, broken data, more than 40 million pixels, a field too many |
| 429 + `Retry-After` | More than 10 in an hour by the same person |

The picture is opened with Pillow under a pixel limit, whatever type it claimed, and **written anew** as a WebP with its longest side at 2000 pixels. So no metadata (place, camera) and no bytes of the sender's own are kept, nor the file's name.

Nothing of the conversations is attached, and the form says so. The form also shows what goes along by itself.

## Where reports go

They are kept in `problem_reports` and are not shown anywhere in the platform. Only the sender gets their own back, in the data export.

## The oldest app that works

`GET /v1/app/release?platform=android|ios` answers `{"oldest": "0.1.0"}`, for anyone, signed in or not: an app that is too old may not be able to sign in. Limited by client IP (60 a minute), cached for an hour; an unknown platform is a 422. The values are in one file, `engine/product/oldest_app_version.toml`, one line per platform, checked when the bridge starts.

**Raising a line locks everyone with an older app out until they update.** It is the owner's own decision, never part of another change, and it takes a release of the bridge. First make sure that the version it names is in that platform's store.

---

## Sharp Edges and Operational Notes

- **Logs** say the report's id, its source and the sizes, never the words.
- **Deleting the account deletes its reports**, in the purge's last step and by cascade. They are in the data export: `account/problem_reports.ndjson`, and the pictures when files are included.
- **A report stays** until its sender's account goes.
- **An hour of cache.** After a release that raises the oldest version, a phone may take up to an hour to learn it.

---

## File Map

| Concern | File | Key symbols |
| --- | --- | --- |
| Routes | `magenticx/dialogue_bridge/router/product/problems.py`, `release.py` | `post_problem`, `get_app_release` |
| Logic | `engine/product/problems.py`, `release.py` | `report_problem`, `load_oldest_versions` |
| The oldest versions | `engine/product/oldest_app_version.toml` | |
| Contracts | `schema/product/problems.py`, `release.py` | `ProblemReportIn`, `ProblemReportCreated`, `AppReleaseOut` |
| Pictures | `utils/pictures.py` | `open_picture`, `write_webp` (the profile photo uses them too) |
| A picture's limits | `core/settings.py` | `ProblemReportSettings` |
| Table | `core/database/models.py`, migration `0111_problem_reports` | `ProblemReportTable` |
| The form | `magenticx/agentic_ui/src/features/reporting/components/ProblemReportDialog.tsx` | `useProblemReport`, `describeDevice` |
| Tests | `tests/dialogue_bridge/product/`, `tests/agentic_ui/problem-report.test.tsx` | |
