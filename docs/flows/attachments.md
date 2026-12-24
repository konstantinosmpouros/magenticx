# Attachments

Attachments are binary files uploaded alongside chat messages. They are stored as raw bytes directly in PostgreSQL (not on disk or in object storage), with each attachment owning exactly one blob row containing its data. The upload path encodes files as base64 in the HTTP request body; the backend decodes and persists them. Download streams the blob back in 512KB chunks with HTTP byte-range support. Preview is handled client-side for most types (PDF, code, text, and Excel workbooks, drawn as a spreadsheet). Word documents (`.docx`), Excel workbooks the browser cannot parse, and PowerPoint decks (`.ppt`/`.pptx`) are first rendered to PDF in the sandbox box (`…/preview.pdf`, plan 44 Phase 4.5) and shown in the app's own PDF viewer; when that is not possible they fall back to Microsoft's free Office Online Viewer via a short-lived HMAC-signed token. Attachments are not indexed for RAG retrieval — they are chat artifacts only.

---

## Services Involved

```mermaid
flowchart LR
    Browser["Browser"] -->|"base64 in message body"| nginx["nginx :8050<br/>(50MB max body)"]
    nginx --> bridge["dialogue_bridge :8002"]
    bridge -->|"INSERT blob + attachment"| pg[("chat_postgres<br/>attachments + blobs")]
    bridge -->|"stream blob (download/preview)"| pg
    bridge -->|"HMAC token"| viewer["Microsoft Office<br/>Online Viewer<br/>(Word, Excel, PowerPoint)"]
```

---

## Full Sequence — Upload, Render, Download

```mermaid
sequenceDiagram
    participant B as Browser
    participant D as dialogue_bridge
    participant PG as chat_postgres

    B->>B: FileReader.readAsDataURL(file)
    B->>B: validate size + count limits
    B->>D: POST /v1/messages/{userId}/{convId}<br/>{ attachments: [{ name, mime, dataB64, size }] }
    D->>D: base64.b64decode(dataB64)
    D->>PG: INSERT blobs (data=raw_bytes)
    D->>PG: INSERT attachments (message_id, file_name, mime_type, size_bytes, blob_id)
    PG-->>D: attachment rows
    D-->>B: MessageOut { attachments: [{ id, name, mime, size, blobId, data? }] }

    Note over B: User clicks preview
    B->>D: GET /v1/attachments/preview/{userId}/{convId}/{msgId}/{blobId}
    D->>PG: SELECT blobs WHERE id=?
    PG-->>D: raw bytes
    D-->>B: streamed bytes (Content-Disposition: inline)

    Note over B: User clicks download
    B->>D: GET /v1/attachments/download/{userId}/{convId}/{msgId}/{blobId}
    D-->>B: streamed bytes (Content-Disposition: attachment)
```

---

## Phase 1 — Database Tables

Attachments and blobs are separate tables with a strict one-to-one relationship. The split exists so attachment metadata can be queried without loading large binary payloads.

### attachments

| Column | Type | Constraints | Description |
| --- | --- | --- | --- |
| `id` | String (UUID) | PK | Row identifier |
| `message_id` | String (FK) | → `messages.id` CASCADE; INDEXED | Owning message |
| `file_name` | String | NOT NULL | User-facing filename |
| `mime_type` | String | NOT NULL | Content-Type string |
| `size_bytes` | Integer | Nullable | File size; computed from blob if null |
| `blob_id` | String (FK) | → `blobs.id` CASCADE; INDEXED | Reference to binary data |
| `origin` | String | NOT NULL, default `upload` | `upload` (the user attached it), `generated` (the agent wrote it), `remote_image` (a picture from another site the answer shows, saved on it — see [Images an answer shows](#images-an-answer-shows-origin--remote_image)) |
| `source_url` | String(2048) | Nullable; unique per `message_id` for `origin = 'remote_image'` (`uq_attachments_remote_image_url`, migration `0061`) | The URL a `remote_image` row was fetched from, exactly as the answer wrote it; NULL for every other origin |
| `created_at` | DateTime | `now()`; INDEXED | — |
| `updated_at` | DateTime | `now()` | — |

### blobs

| Column | Type | Constraints | Description |
| --- | --- | --- | --- |
| `id` | String (UUID) | PK | Row identifier |
| `data` | LargeBinary | NOT NULL | Raw binary file content |
| `created_at` | DateTime | `now()` | — |

**Cascade chain:** deleting a message cascades to its attachments; deleting an attachment cascades (via ORM `delete-orphan`) to its blob. Deleting a conversation cascades through messages → attachments → blobs. No orphaned blobs are possible through normal API usage.

**No deduplication:** every upload creates a new blob row, even if the binary content is identical to an existing one. Content hashing is not performed.

---

## Phase 2 — Upload Flow

Files never hit a file system. The entire path is in-memory: browser → base64 string in JSON → decoded bytes → database.

Files are picked from the composer's "+" menu (**Upload files**, `ComposerPlusMenu`), with Ctrl/Cmd+U or Alt/Option+A (only while the composer can take files — elsewhere Ctrl+U stays the browser's), or pasted; all of them reach the same hidden `<input type="file">` and `handleFileUpload`. See [slash-commands § The Composer](slash-commands.md#the-composer) for the menu.

### Client-Side Validation

`uploadGuards.ts` enforces limits before any network call:

| Limit | Value | Note |
| --- | --- | --- |
| Per-file size | 25 MB | Raw bytes |
| Total per message | 25 MB | Raw bytes across all files |
| Max files per message | 10 | Hard limit |
| Max pending (before send) | 5 | UX limit, not enforced server-side |
| Proxy body limit | ~50 MB | After base64 inflation (~33% overhead); nginx `client_max_body_size 50m` |

If any limit is breached, the send is blocked with a toast and no request is made.

### Encoding

```typescript
// handlers/attachments.ts
const reader = new FileReader();
reader.readAsDataURL(file);  // produces "data:mime/type;base64,<payload>"
const dataB64 = result.split(",")[1];  // strip the data URL prefix
```

The base64 payload is sent as part of the standard message creation request body — there is no separate upload endpoint.

### Server-Side Persistence

```python
# engine/conversations/conversations.py — init_attachments()
for item in items:
    raw = base64.b64decode(item.dataB64, validate=True)
    blob = BlobTable(data=raw)
    attach = AttachmentTable(
        message_id=message_id,
        file_name=item.name,
        mime_type=item.mime,
        size_bytes=item.size or len(raw),
        blob=blob,
    )
    db.add(attach)
# flushed atomically with the parent message INSERT
```

The `validate=True` flag on `b64decode` causes an immediate error on malformed input rather than silent truncation.

---

## Phase 3 — Download and Preview Endpoints

The session-authenticated endpoints validate the requesting user via the `validate_userId` dependency. Access is limited to the conversation owner.

### `GET /v1/attachments/download/{userId}/{convId}/{msgId}/{blobId}`

Streams the blob with `Content-Disposition: attachment`. Supports the HTTP `Range` header for partial content (206 responses), enabling resume-capable downloads and media seeking. Data is streamed in 512KB chunks to avoid loading large blobs entirely into memory.

### `GET /v1/attachments/preview/{userId}/{convId}/{msgId}/{blobId}`

Same as download but `Content-Disposition: inline`, for the UI's in-browser renderers: the UI `fetch()`es the bytes and renders them from a `blob:` URL (PDF viewer, text), it never navigates to this URL. So the response carries `Content-Security-Policy: sandbox; default-src 'none'` (opened directly as a page it runs and loads nothing on the app origin), and a type a browser would execute (`ACTIVE_CONTENT_MIMES`: HTML, XHTML, SVG, JavaScript, XML) is served as `attachment` even here, since the stored MIME is the uploader's word or derived from an agent's file name. Images are refused (they come through the batch `/images` route).

### `GET /v1/attachments/preview-token/{userId}/{convId}/{msgId}/{blobId}`

Issues a short-lived (60-second) HMAC-SHA256 signed token bound to a specific `blobId` **and its MIME type**. The token is URL-safe base64 and encodes the blob ID, MIME type, expiry timestamp, and signature. A token is issued **only for Office documents** — resolved by file extension (`docx`, `xlsx`, `xlsm`, `ppt`, `pptx`), falling back to a stored MIME that is already canonical; any other type returns `415`. (Extension-first because browsers frequently report a non-canonical upload MIME — `octet-stream`/`x-zip` — for OOXML files.) Used by the frontend to construct a Microsoft Office Online Viewer URL for Word, Excel, and PowerPoint previews.

### `GET /v1/attachments/public/{token}`

No session authentication required — token validation only. Validates the HMAC token, looks up the blob by the embedded `blobId`, and returns the bytes **under the MIME bound into the token** (re-checked against the Office allowlist), never the stored MIME. This endpoint is intentionally public so that Microsoft's viewer servers can fetch the document from outside the user's session. Responses carry `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and a locked-down `Content-Security-Policy` (`default-src 'none'; sandbox;`) so a blob can never render as executable HTML on the app origin.

| Property | Value |
| --- | --- |
| Token TTL | 60 seconds |
| Signature | HMAC-SHA256 using `SESSION_TOKEN_SECRET` |
| MIME allowlist | Token issued only for Office documents — resolved by extension (`docx`/`xlsx`/`xlsm`/`ppt`/`pptx`) or a canonical stored MIME, else `415`; the canonical MIME is signed into the token and re-checked on serve |
| Response hardening | `X-Content-Type-Options: nosniff` + `Content-Security-Policy: default-src 'none'; sandbox;` — blob can't render as HTML on the app origin |
| No-session scope | Token validates ownership transitively — only tokens issued for blobs the user owns can be generated |

### `GET /v1/attachments/images/{userId}`

Returns a paginated list of all image attachments for a user across all conversations (an answer's saved remote images excepted — they are not the user's images). Each item includes `dataB64` (base64-encoded image data) for inline embedding. Used by the image gallery feature in the UI.

### `GET /v1/attachments/files/{userId}` — the Artifacts page (plan 44)

Every file of the user's across conversations, **metadata only** (never a byte of content): uploads (`kind=input`, `origin = "upload"`) and the files agents presented (`kind=output`, `origin = "generated"`). The page opens a file through the routes above with the ids each row carries, so every read still goes through their per-file ownership check.

| Query param | Meaning |
| --- | --- |
| `kind` | `input` \| `output`; absent = both |
| `type` | `pdf` \| `doc` \| `sheet` \| `slides` \| `image` \| `text` \| `other` — derived from the MIME type, else the extension, first matching rule wins (`text/csv` is a sheet); the SQL filter applies the same ordered rules, so a filter never disagrees with a row's label |
| `q` | case-insensitive filename substring (≤ 200 chars; `%` / `_` are literal) |
| `cursor` / `limit` | opaque keyset cursor on (`created_at`, `id`), newest first; `limit` 1–100, default 30. A malformed cursor is a `400` |

Response `UserFilesPage{items, nextCursor}`; each `UserFileOut` carries `attachmentId`, `blobId`, `fileName`, `mime`, `size`, `kind`, `type`, `conversationId`, `conversationTitle`, `messageId`, `createdAt`, `presented`, `title`, `summary`, `sourcePath` (the presented virtual path, which canvas document a `.md` output opens; null for uploads and older rows).

Left out on purpose: other users' files, **private (incognito) chats and "Try it" trials** (every list in the app hides them), an answer's **saved remote images** (`origin = "remote_image"`, pictures from other sites, not files of the user's — the workspace search's file hits leave them out too), and rows without a blob. Deleted conversations and messages drop out by themselves — deletes are hard, and attachments cascade. Archived chats are included. Auth: `validate_userId`, then `files_list_rate_limit` (120/60 per user). The query walks `conversations.user_id` → `messages.conversation_id` → `attachments.message_id`, all indexed; no new index or migration.

### `GET /v1/attachments/thumbnail/{userId}/{attachmentId}` — Artifacts card previews

What a card or row of the Artifacts page shows for a file, rendered by the bridge so the browser never downloads the whole file for a preview (`engine/conversations/thumbnails.py`). Owner-checked like `/download`: `validate_userId`, then the attachment → message → conversation → `user_id` join; another user's attachment and an unknown id are the same `404`. Then `thumbnail_rate_limit` (its own bucket, 600/60 s per user, after auth).

| Query param | Meaning |
| --- | --- |
| `kind` | `image` (default) \| `text` \| `grid` |
| `w` | `image` only: the thumbnail's longest edge, default 480. Clamped to 64–960 and rounded up to a multiple of 32, so few distinct sizes exist; the UI asks 480 for a grid card, 96 for a list row, 320 for a chat tile |

- **`kind=image`** — only PNG, JPEG, WebP and GIF (its first frame). By metadata first: a stored MIME or extension of SVG is a `415` whatever the other says (an SVG can carry script; the route never rasterises one), and neither a raster MIME nor a raster extension is a `415`. Then by bytes: Pillow is told to try only those four parsers, so anything else — an SVG or a BMP renamed `.png` — is a `415` too. Bombs: the read from the database is capped at `ATTACHMENT_THUMBNAIL_MAX_SOURCE_BYTES` (25 MiB; one byte past it is read, so a stored size that understates the blob is still a `413`); the pixel count is checked from the header before a pixel is decoded (`ATTACHMENT_THUMBNAIL_MAX_PIXELS`, 40 MP → `413`), and the same number is Pillow's process-wide `MAX_IMAGE_PIXELS`; a JPEG decodes at a reduced DCT scale (`draft`). The EXIF orientation is applied, the image is resized to the longest edge (never upscaled) and saved as a new WebP at quality 78 — pixels only, no EXIF, ICC or XMP. The decode runs in `asyncio.to_thread`, at most `ATTACHMENT_THUMBNAIL_MAX_CONCURRENT` (2) at once across the process (a decoded 40 MP image is ~160 MB).
- **`kind=image` on a document — its first page.** A PDF, and a Word / PowerPoint file in the formats the sandbox box converts (`.docx`, `.odt`, `.pptx`, `.odp`; by extension, else by stored MIME, as `office_extension` decides), answer with page 1 as a WebP at the asked width (`page_source`). `.doc`, `.ppt`, `.rtf`, a workbook (a grid, below) and anything else stay a `415`. The page comes from a PDF: the file itself (read capped like an image, `413` past 25 MiB), or the PDF the Office preview uses (`office_pdf()` in `engine/documents/export.py`, shared with `preview.pdf`: cached in `attachment_pdf_previews`, converted in the box only when not cached yet, so a file is converted once whichever asks first; at most `ATTACHMENT_THUMBNAIL_OFFICE_MAX_CONCURRENT` (2) conversions at once come from thumbnails). The box down or the conversion failing answers with the preview's structured `503` / `504` / `502`, and nothing is cached. PDFium (`pypdfium2`, Apache-2.0 / BSD-3 — never PyMuPDF, AGPL) renders page 1 (`engine/conversations/thumbnail_render.py`): no JavaScript or XFA runs and form fields are not drawn; a broken, encrypted or page-less PDF, or a first page outside 1–14,400 pt, is a `415`; more than `ATTACHMENT_THUMBNAIL_PDF_MAX_PAGES` (10,000) pages is a `413`; the render scale makes the bitmap's longest edge 960 px whatever the page claims. PDFium is not thread-safe, so one page renders at a time across the process, in a worker thread; waiting for the slot and rendering share `ATTACHMENT_THUMBNAIL_PAGE_TIMEOUT_SECONDS` (20 s) — past it a `503` (a render that overruns keeps its slot until its thread ends, so two never overlap). The page is rendered **once** at 960 px and kept in `attachment_thumbnails` (one WebP row per attachment, deleted with it; a row from another `PAGE_VERSION` is rendered again); every width the UI asks for is cut from it (Pillow, quality 78). Its ETag adds the page version. **Pre-rendered when a run ends** (`engine/conversations/thumbnail_warmup.py`, a run-finished hook): after the answer's terminal frame, a background task renders page 1 of the documents on the answer and on the user message it answered (at most 12, one at a time, through `warm_page_thumbnail` — the same owner check, bounds, slots and cache), so a new file's card shows its page at once. Nothing at the end of a run waits on it, and anything it cannot render is left to the route, which renders it on view.
- **`kind=grid`** — an Office Open XML workbook (`.xlsx`, `.xlsm`; with no extension, by its MIME): the first sheet's first 8 rows × 5 columns as JSON `{"rows": [["Region", "Q1"], …]}` (`SheetGridOut`: rows equally long, trailing empty rows and columns dropped, `[]` when the corner is empty, each cell its stored value as text of at most 40 characters — numbers to 4 decimals, dates as ISO dates, control characters turned into spaces). openpyxl reads it `read_only` (rows stream) and `data_only` (a formula is **never** evaluated: the value Excel saved shows, or nothing), through `defusedxml` (no entity expansion). Before it opens anything the zip directory is checked: more than 10,000 parts, more than `ATTACHMENT_THUMBNAIL_SHEET_MAX_UNPACKED_BYTES` (200 MiB) unpacked, or a part openpyxl reads whole (shared strings, styles, the workbook — any `.xml` / `.rels` outside `xl/worksheets/`) above `ATTACHMENT_THUMBNAIL_SHEET_MAX_PART_BYTES` (16 MiB) is a `413` (Python's zip reader never inflates past the declared size, so the directory bounds the work). The source read is capped like an image (25 MiB). The read runs in a worker thread, at most `ATTACHMENT_THUMBNAIL_MAX_CONCURRENT` at once, within the page timeout. `.xls` and `.ods` are a `415` (no cheap safe reader), as is anything that is not a workbook. Not cached on the server: like the text head, the browser keeps it.
- **`kind=text`** — files the listing types `text` (MIME `text/*`, JSON, XML, YAML, or a text extension) plus CSV / TSV; anything else is a `415`. The first 2,048 bytes are read in the database (`substring`, never the whole blob), a multi-byte UTF-8 sequence cut at the end is dropped, and they are served as `text/plain; charset=utf-8`.
- **Headers.** The exact `Content-Type` (`image/webp` / `text/plain; charset=utf-8` / `application/json`), `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`, `Content-Security-Policy: sandbox; default-src 'none'`, `Cache-Control: private, max-age=86400` (`ATTACHMENT_THUMBNAIL_CACHE_MAX_AGE_SECONDS`) and a strong `ETag` — a hash of the algorithm version, the blob id, its SHA-256, the kind and the width (blobs never change, so the same tag always means the same bytes). `If-None-Match` naming it (weak comparison, as RFC 9110 asks, so a proxy's `W/"…"` still matches; `*` too) is a `304` with no body. A `304` is only ever given after the owner check and the kind check.
- **Server-side cache: document pages only.** Nothing is kept in Redis: the bridge's Redis runs `allkeys-lru` under a 256 MB cap, so thumbnails would evict the run event logs and the logout denylist. An image's WebP and a text head are cheap to make again, and the browser cache and the ETag cover repeat views. A document's first page is expensive (a whole PDF read, PDFium, perhaps a LibreOffice conversion), so it is kept in Postgres (`attachment_thumbnails`, one ~tens-of-KB row per attachment) beside the Office PDF cache.
- **Logs** — `attachment_thumbnail_served` / `_not_modified` / `_refused` and `attachment_page_rendered` with the attachment id, kind, width, sizes and a reason; never a file name or content.

### Office PDF previews (plan 44, 4.5)

`GET /v1/attachments/{userId}/{attachmentId}/preview.pdf` → `200 application/pdf`: an Office attachment rendered by LibreOffice headless **in the sandbox box**, which the UI shows instead of the Microsoft Office Online viewer (and which also works locally, where that viewer cannot reach the file). Same box, same fixed-command machinery as the canvas export ([canvas § Phase 7](canvas.md#phase-7--export-45-backend)): `soffice --headless --norestore --convert-to pdf --outdir /conversation/output /conversation/input/source.<ext>`, the upload's bytes as the only input under a fixed name, never its file name.

```mermaid
sequenceDiagram
  participant UI
  participant BR as dialogue_bridge
  participant DB as chat_db
  participant AG as agents
  participant RN as sandbox_runner
  UI->>BR: GET /v1/attachments/{uid}/{aid}/preview.pdf
  BR->>DB: attachment → message → conversation.user_id = uid (else 404)
  BR->>DB: a preview with the same source SHA-256 among the user's attachments?
  alt cache hit
    BR-->>UI: the cached PDF
  else miss
    BR->>AG: POST /users/{uid}/conversations/{cid}/office-preview?extension=docx (raw bytes)
    AG->>RN: POST /v1/exec (platform-preview, fixed command)
    RN-->>AG: output/source.pdf
    AG-->>BR: application/pdf
    BR->>DB: INSERT attachment_pdf_previews
    BR-->>UI: the PDF
  end
```

| Rule | Value |
| --- | --- |
| Owner check | the download's join: attachment → message → conversation, `conversations.user_id` = the path's user (bound to the session by `validate_userId`); anyone else's or a missing id is a 404 with no upstream call |
| Types | by extension first, else a canonical stored MIME: `docx`, `xlsx`, `pptx`, `odt`, `ods`, `odp`. Anything else (legacy `.doc/.xls/.ppt`, `.xlsm`, …) is `415` and keeps the existing preview |
| Size | the source ≤ `ATTACHMENT_PDF_PREVIEW_MAX_SOURCE_BYTES` (20 MiB, the runner's input cap) else `413`; the PDF ≤ `ATTACHMENT_PDF_PREVIEW_MAX_BYTES` (30 MiB) |
| Cache | `chat_db.attachment_pdf_previews` (migration `0051`): one row per attachment it was rendered for, looked up by `source_sha256` (the attachment's `content_sha256`, or the bytes' hash for older uploads) **within the user's own attachments** — a re-upload or a forked copy hits it, another user's identical file never does. `ON DELETE CASCADE` from the attachment, so a deleted message, conversation or account takes it along. Stored like the blobs themselves (bytea in `chat_db`, not app-encrypted). A failed or non-PDF render is never cached |
| Rate limit | `office_preview_rate_limit`, 30/60 s per user, after auth |
| Response | `inline` disposition (`<name>.pdf`), `nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, `Cache-Control: private, max-age=ATTACHMENT_INLINE_CACHE_MAX_AGE_SECONDS` |
| Errors | `503 {"detail": {"code": "sandbox_unavailable", "message"}}` when the box cannot run (execution off, no runner locally, runner down or busy) — the UI then falls back to its old preview; `504` `conversion_timeout`; `502` `conversion_failed` (e.g. a corrupt file) |

---

## Phase 4 — Client-Side Preview

The frontend classifies each attachment by MIME type and file extension, then routes it to the appropriate renderer. All Microsoft Office formats (Word, Excel, PowerPoint) use the same short-lived token + Office Online Viewer pipeline.

### Preview Registry

`features/attachments/components/attachment_preview_parts/registry.ts` maps MIME types and extensions to preview kinds:

| File Type | Extensions | Preview Kind | Size Limit | Renderer |
| --- | --- | --- | --- | --- |
| PDF | `.pdf` | `pdf` | — | pdf.js (`pdfjs-dist`, lazy-loaded) on canvases |
| Word | `.docx` | `docx` | 25 MB | `…/preview.pdf` → the pdf.js viewer; on any failure `/preview-token` → Microsoft Office Online Viewer `<iframe>` |
| Excel | `.xlsx`, `.xlsm` | `xlsx` | 25 MB | the original bytes parsed in the browser (ExcelJS in a worker) → a spreadsheet grid; on any failure `…/preview.pdf` → the pdf.js viewer, then `/preview-token` → Microsoft Office Online Viewer `<iframe>` |
| PowerPoint | `.ppt`, `.pptx` | `pptx` | 25 MB | `…/preview.pdf` → the pdf.js viewer; on any failure `/preview-token` → Microsoft Office Online Viewer `<iframe>` |
| Markdown | `.md`, `.mdx` | `markdown` | 5 MB | React Markdown renderer |
| JSON | `.json` | `json` | 5 MB | Code block with syntax highlight |
| CSV | `.csv` | `csv` | 5 MB | Table renderer (PapaParse) |
| Code | `.py`, `.ts`, `.js`, `.java`, … | `code` | 5 MB | shiki (grammar loaded on demand; plain text above 200 K chars) |
| Plain text | `.txt`, `.log` | `text` | 5 MB | Pre-formatted text area |
| Images | `image/*` | (inline in chat) | — | `<img>` with `data:` URL |

Files that don't match any known type are shown as an unsupported preview with a download-only option.

### Render Flow

1. `AttachmentPreviewPanel.tsx` opens when a user clicks a non-image attachment
2. The registry gives the preview kind and the size limit
3. If file exceeds the size limit for its kind, shows "File too large to preview" with a download button
4. For text kinds: `fetchAttachmentPreviewBlob()` fetches the blob, decodes as UTF-8, passes to the appropriate renderer
5. For PDF: `fetchAttachmentPreviewBlob()` fetches the bytes, wraps them in a Blob whose MIME is **forced** to `application/pdf`, and hands that Blob to `PdfPreview` — the app's own pdf.js viewer (`features/attachments/lib/pdfjs.ts`). pdf.js parses the bytes as data (`getDocument({ data })`, XFA off, no scripting sandbox loaded; pdf.js 6 has no `eval` path left) and draws the pages on canvases; the bytes are never an object URL or an `<iframe>` document, so a blob whose stored bytes are HTML/SVG can never run in the app's origin — the stored-XSS guard. pdf.js (~500 KB) and its worker (~1.3 MB) are dynamic imports, fetched the first time a PDF opens; the worker is published as `.js` (`vite.config.ts` `assetFileNames`) because nginx's stock `mime.types` has no `mjs` and a module worker must be served as JavaScript. The viewer stacks the pages on a quiet backdrop, fitted to the width, draws only the pages near the view (and frees far ones), and floats a page / zoom pill at the bottom.
6. For Excel (`.xlsx`/`.xlsm`): the original bytes (`fetchAttachmentPreviewBlob()`, or the local `File`) go to `parseWorkbook()` (`features/attachments/lib/workbookParser.ts`), which starts a fresh **parser worker** (`workbook.worker.ts`) per file and terminates it when done, closed, or after 45 s. The worker first reads the zip's central directory and refuses an archive that declares more than 400 MB inflated, 5,000 parts or ZIP64 (`zipBudget.ts`, the zip-bomb guard), then loads it with **ExcelJS** 4.4.0 (its prebuilt browser build, which ships only in the worker's own file, ~920 KB / ~270 KB gzipped, downloaded the first time a workbook opens) and reduces it to a plain model (`workbookConvert.ts`): each value through its number format with **numfmt** (dates, percentages, currency as Excel shows them), fonts, fills, alignment, wrap, borders, merges, frozen panes, column widths and row heights, colours resolved against the file's theme. Formulas are **never evaluated** — a formula cell shows the result the file saved. Hyperlinks keep only `http(s)` / `mailto` (parsed with `URL`, checked again when drawn) and open with `target=_blank rel="noopener noreferrer"`; images and embedded objects are ignored. Caps: 10,000 rows × 500 columns and 1 M cells per sheet, with a note under the grid ("Showing the first 10,000 rows — download the file for the rest"). `SpreadsheetPreview` draws the active sheet with `SheetGrid` — column letters and row numbers on the muted chrome, sticky (native `position: sticky`, so touch momentum keeps them aligned), only the cells near the view in the DOM (`@tanstack/react-virtual` on both axes) — and a bottom bar with the sheet tabs (scrolls sideways when many; arrow keys move between them) and a zoom pill (50–200%). The header reads "Excel · 22.9 KB · 3 sheets". The sheet surface follows the theme: on a dark theme the file's dark text and border colours are lifted to stay readable and pale fills are sunk towards the surface; strong fills keep the file's colours, with "automatic" text on them picked black or white by contrast. Hidden sheets, rows and columns stay hidden. When the bytes cannot be fetched or the parse fails, step 7 takes over.
7. For Word / Excel / PowerPoint (`.docx`, `.xlsx`/`.xlsm`, `.ppt`/`.pptx`): first `fetchAttachmentPreviewPdf(userId, attachmentId)` → `GET /v1/attachments/{userId}/{attachmentId}/preview.pdf` (the attachment's `id`; the Artifacts page passes its `attachmentId`). A PDF is shown exactly like step 5 (Blob forced to `application/pdf`, `PdfPreview`), and the header adds its page count ("12 slides", "3 pages"). Any failure — 503 (no box), 504, 502, 415 (a type the box does not render), 413, 429 — falls back silently to the old preview: calls `fetchDocxPreviewToken()` → `/preview-token/...` to get a 60-second signed token, constructs a `/api/v1/attachments/public/{token}` URL, then embeds it in `https://view.officeapps.live.com/op/embed.aspx?src=...` as an `<iframe>`

The panel is one surface on the theme's tokens (both themes; a full-height sheet on a phone): `PreviewHeader` (`PreviewChrome.tsx`) shows the file-type icon (`shared/lib/fileKind`), the name, "type · size" (no MIME; plus the page count for a PDF), then Copy (text kinds only), Download and Close. The body is the file itself with no inner card: Markdown as a centred document column, code / JSON / text highlighted straight on the surface, CSV as a table with a sticky header row, PDFs in the pdf.js viewer, and the Office Online fallback `<iframe>` edge to edge. The card is a labelled `role="dialog"` that takes focus when it opens and hands it back when it closes; Escape closes it.

### The Artifacts page (`/artifacts`, plan 44)

`features/artifacts/` lists the user's files from `GET /v1/attachments/files/{userId}` (`listUserFiles()`, `UserFilesPageSchema` — field-whitelisted; a row without attachment / blob / conversation / message id is dropped). The origin filter (All / Attached / Made by agent — the bridge's `kind` `input` / `output`), the type filter (All types, Images, Documents, Sheets, Slides, PDFs, Text, Other) and a debounced (250 ms) search all go to the bridge, so they cover every file, not just the loaded pages; "Load more" (and scrolling near the end) follows `nextCursor`.

**Layout.** The title with a **Grid / List** switch (`SegmentedToggle`), remembered on the device (`localStorage` `mx_artifacts_view`, `useArtifactsView`; grid by default). Then a toolbar pinned to the top of the page's scroll box (a background and an edge once stuck): the search (`/` focuses it, Escape clears it, then leaves it); and, at every width, one filter icon (`ToolbarButton`, the same one as the Agents page and an agent's Tools and Approvals tabs) opening a menu with the origin (**Show**: All / Attached / Made by agent) and the **Type**; a dot marks it while a filter is on, and **Clear filters** puts both back to All. A pick applies at once. Files come newest first under date headings — Today, Yesterday, Previous 7 days, Previous 30 days, then one per month (`dateGroupLabel`).

- **Grid** (`ArtifactCard`): a 16:10 preview, then the title the agent gave the file (its `title`, else the file name) and one meta line: Attached / Made by agent · age (`formatFileAge`: "3 hours ago", the date once a week old) · size. The preview is the file itself where it can be (below): an image's picture, a PDF's or Word file's first page, a deck's first slide, a text file's first lines, a workbook's first cells; any other file shows its type's icon on a neutral tile. A corner badge names the type (an image's format, e.g. PNG). One to three columns by the page's width.
- **List** (`ArtifactRow`): the dense alternative — a 48×36 leading tile (the image's picture, a document's first page or slide, else the type's icon), the title, and one meta line: origin · conversation (a link) · age · size.

Only the type icon carries a colour, from the theme tokens `--file-word`, `--file-pdf`, `--file-sheet`, `--file-slides`, `--file-image`, `--file-text`, `--file-code` (`styles/theme/light.css` and `obsidian.css`; Tailwind `file-*`) through `fileIconTone()`; tiles stay neutral. A file's icon, colour and preview kind come from `shared/lib/fileKind.ts`, which the chat's artifact tiles use too (they derive the type from the attachment's MIME type and name with `fileTypeOf`, mirroring the bridge's rules).

**Thumbnails, page snippets and sheet grids.** `filePreviewKind()` (`shared/lib/fileKind.ts`) decides, mirroring the bridge: every raster image shows its own picture, whatever its size; a PDF, `.docx` / `.odt` its first page and a `.pptx` / `.odp` its first slide (`FileThumbnail` with `fit` `page` — a sheet inset in the muted box like a page snippet, its top showing — or `slide` — whole, centred, with its own edge; a chat tile's PDF previews as the document, only a photo opens larger); every text file (Markdown, plain text, code, JSON, CSV) its first lines as a page (`FilePageSnippet`, grid only); an `.xlsx` / `.xlsm` its first cells as a tiny spreadsheet (`shared/ui/file-sheet-grid.tsx`, `FileSheetGrid`, grid only: column letters, row numbers, thin grid lines, the first row bold, numbers right-aligned — a workbook never looks like a PDF page; the reply is checked against `SheetGridSchema`'s bounds and fails closed). `.doc`, `.ppt`, `.rtf`, `.xls` and `.ods` keep their icon. All come from the thumbnail route above, which bounds the work on the server, so no file is skipped for its size. An image is `fetchAttachmentThumbnail(userId, attachmentId, width)` — `THUMBNAIL_CARD_WIDTH` (480) for a grid card, `THUMBNAIL_ROW_WIDTH` (96) for a list row — a text file `fetchAttachmentTextHead(userId, attachmentId)` (its first 2 KB as a string), and a workbook `fetchAttachmentGrid(userId, attachmentId)`. An SVG keeps its type icon and is never asked for (`describeFile` gives it no thumbnail). Anything the route refuses (`415`, `413`, `404`, a `503` when busy or the sandbox cannot convert an Office file) or a network error shows the type icon, like any failure. The page owns one `ThumbnailStore` (`shared/lib/thumbnailStore.ts`, created by `shared/hooks/useThumbnailStore` with the page's scroll box `[data-artifacts-scroll]`). The previews and the store are shared: the chat's artifact tiles (§ Generated files) use the same ones.

- At most 3 fetches run at once (`THUMBNAIL_MAX_PARALLEL`), first come, first served (scroll order).
- A card asks only when it comes within 320px of the store's scroll box (`shared/hooks/useLazyThumbnail`, an IntersectionObserver with `THUMBNAIL_ROOT_MARGIN`). A card that unmounts before its turn leaves the queue, so a fast scroll fetches only what it stops on.
- Each loaded image is cached as an object URL (always typed `image/webp`) per file **and size**, for as long as the page is open, so a card scrolled back into view shows it at once, and the grid's and the list's sizes never stand in for each other. A text head is kept as a string, a grid as its rows. A failure is remembered and shows the type icon.
- Leaving the page revokes every URL; a fetch that finishes after that is dropped.
- The browser's HTTP cache keeps each thumbnail a day (`private`), then revalidates it with its ETag, so reopening the page costs little.

While it loads, the box shows the shared shimmer at its final size, so nothing shifts; the picture then sharpens in (a plain fade under reduced motion).

**Performance.** Both layouts are virtualized (`useVirtualList`, plan 45): an entry is a date heading, a list row or a whole row of cards (re-chunked when the width changes the column count), measured once rendered, so only the entries near the viewport are in the DOM however many pages load. Cards and rows are memoized and get stable handlers; the card's hover lift and the picture's zoom are CSS transforms. The first twelve files rise in, staggered; everything else appears at once, and reduced motion turns all of it off.

A file's actions:

- **Preview** reuses the chat's surfaces, pointed at the file's **own** conversation: non-images open `AttachmentPreviewPanel` (its target's `message` is just `{ id }`); images are shown in `ImageLightbox` — an `<img>`, which never runs script. The lightbox always fetches the full file through `/download` (the inline `/preview` route refuses images) into an object URL typed with the image's MIME, even when the card's thumbnail has loaded: the thumbnail is the small WebP and would look soft.
- **Click** — the whole card or row (the title's hit area is stretched over it) only **previews** the file, a generated `.md` included: the page is never left on a click.
- **Open in canvas** (⋯, a generated `.md` only) — its conversation's canvas (`/c/:id?doc=`).
- **Download** — `downloadAttachment()` with the file's ids.
- **Open in chat** (⋯) — navigates to `/c/:conversationId?message=<messageId>`: the chat opens at the message the file belongs to (`features/chat/hooks/useMessageDeepLink`: after the load it scrolls that message to the top, rings it for a moment and drops the parameter; a message on another branch of the conversation — a retry or an edit forked it — is brought on screen first by selecting the branch that holds it, at every fork from the root, both when the conversation opens (priority 0 of the entry snap, [conversation-management § Branch Selection vs Active Runs](conversation-management.md#branch-selection-vs-active-runs)) and when it is already open; a message in no branch leaves the chat where it opened). In the list it is also the conversation link in the meta line.

The actions live in `ArtifactActions.tsx`. Cards and rows have one ⋯ menu (`ArtifactActionMenu`: Preview, Open in canvas, Download, Open in chat) on every device; a card's shows on hover or keyboard focus with a pointer and always on a touch screen. A row also has Open (preview) and Download buttons with a pointer (`ArtifactRowActions`, dimmed until the row is hovered or focused; hidden on a touch screen), and its title may wrap to two lines while the meta stays on one.

---

## Phase 5 — Attachment Lifecycle

### Binding to Messages

Attachments belong to messages, not conversations. The FK chain is:

```text
conversation → messages → attachments → blobs
```

Each FK uses `CASCADE DELETE`, so the chain unwinds automatically when any ancestor is removed. There are no orphan records possible through normal API operations.

### On Message Edit or Retry

Edit and retry create a new sibling message row (new UUID) rather than updating the original. Attachments from the original message are not copied to the new sibling — the user must re-attach files when editing a message with attachments.

### On Conversation Fork

`clone_branch_to_conversation()` deep-copies all blob data — blobs are not shared between the source and forked conversation. Each fork independently owns complete copies of all attachment data.

```python
# engine/conversations/conversations.py
cloned_blob = BlobTable(data=source_blob.data)  # full byte copy
cloned_attachment = AttachmentTable(
    message_id=cloned_message.id,  # new UUID
    file_name=source_attachment.file_name,
    mime_type=source_attachment.mime_type,
    size_bytes=source_attachment.size_bytes,
    blob=cloned_blob,
)
```

Storage implication: forking a conversation doubles the blob storage for every attachment in the forked branch.

### In Conversation Shares

When a share snapshot is built, every attachment's blob is base64-encoded and embedded directly in `snapshot_json`:

```python
"data": b64_encode(attachment.blob.data)
```

The share is fully self-contained — the blob rows are not referenced by the share. If the original blobs are later deleted (via conversation deletion), the share snapshot still carries the embedded data.

When a recipient forks from a share (`/continue`), the base64 data is decoded and written into fresh blob rows owned by the new conversation.

---

## Phase 6 — RAG and Attachments

Attachments are **not indexed for retrieval**. Uploading a PDF or Excel file does not add its content to ChromaDB or make it queryable via the RAG endpoints. The `rag_service` has no knowledge of the `attachments` or `blobs` tables.

The RAG system operates on two separate data sources:

- ChromaDB collections populated out-of-band (not from user uploads)
- Excel workbooks loaded from the `rag_service/data/` directory at startup

Attachments still reach **deep agents** out-of-band of RAG — as read-only files in the agent's `/conversation/input/` (served from `chat_db`) and (for images) inline base64 in the message — never through ChromaDB. See Phase 7 below. Automatic file-to-text extraction / chunking into the vector store is not performed.

---

## Phase 7 — Attachments and the Agent Filesystem

Deep agents see a conversation's files through their filesystem tools. Since plan 36 every byte a conversation owns lives in Postgres, for exactly as long as the conversation — there is no TTL and no copy on a volume:

| Route | Mode | Backed by |
| --- | --- | --- |
| `/conversation/input/` | read-only (write-deny + the backend refuses) | the bridge's **upload attachments** in `chat_db`, read on demand — never copied |
| `/conversation/output/`, `/conversation/**` | read-write | rows in `agent_runtime.conversation_files` |
| `/large_tool_results/`, `/conversation_history/` | written by deepagents' offloading only | the same table |

One `ConversationFilesBackend` (`harness/conversation_files/backend.py`) serves all three routes (`harness/filesystem/workspace.py`), with `FilesystemBackend`'s semantics and error texts. Files belong to the **conversation**, not to an agent: every agent of a mixed-agent conversation sees the same files. The uploads are not in the LangGraph checkpoint either — a resumed run reads them again.

### Uploads → `/conversation/input/` (no copy)

```mermaid
sequenceDiagram
    participant A as agents (InputView)
    participant D as dialogue_bridge (internal)
    participant PG as chat_db

    Note over A: first look at input/ in a run
    A->>D: GET /v1/internal/conversations/{cid}/input-files?user_id=&message_id=
    D->>PG: the uploads on message_id's path to the root (owner-checked)
    D-->>A: [{name, attachment_id, size, sha256, …}]
    A->>D: GET …/input-files/{attachment_id}?user_id=&message_id= (on read)
    D-->>A: bytes — checked against sha256, cached by it
```

**One branch only.** `message_id` is the message the run answers: the run's own answer message, or for a background task its orchestrator's (`branch_message_id` in the task's context). The bridge walks up `parent_message_id` from it (a recursive query held to the conversation) and lists only the uploads on that path, so an upload an edit or a retry left behind, or one on a sibling branch, is not in the folder and cannot be read. A run with no message id sees no uploads rather than every branch's.

- **Stable names.** Each upload gets `attachments.workspace_name` when it is stored (`engine/conversations/workspace_names.py`, migration `0042` backfilled the rest): one safe path segment; the first file keeps a name, different bytes become `stem_1.ext`, the same bytes reuse it. Names never change, and forks and continued shares carry them, so a file from turn 1 is readable on turn 50 under the name the history shows.
- **History.** `serialise_message_with_images_for_agent()` still inlines images; for deep agents a non-image **upload** is labelled `/conversation/input/<workspace_name>`. Generated files get no input path.
- **The list** is fetched once per run, bytes once per hash (`CONVERSATION_INPUT_CACHE_BYTES`, process-wide LRU). A bridge that cannot answer makes the uploads *temporarily unavailable* — a readable tool error, never a failed run.
- **LangGraph agents have no filesystem** — they receive message content only.

### Generated files — durable rows, presented ones snapshotted

Whatever the agent writes is a row in `conversation_files` (content-addressed, encrypted blobs — see [database-schema.md](../architecture/database-schema.md#conversation_files--conversation_file_blobs)). **Presenting** a file is the display act: the built-in **`present_artifact(path, title, summary)`** tool gives it a tile in the timeline at the position of the call (`pushArtifactBlock` closes the open content block). The tool checks the file exists under `/conversation/output/` and returns a confirmation; the **normalizer** synthesizes the `PRESENT_ARTIFACT` custom event for the top-level orchestrator (see [agui-protocol.md](../development/agui-protocol.md)).

**In the chat** (`features/chat/components/message_parts/ArtifactCard.tsx`) a presented file is a small "paper thumbnail": a 150px tile with a 96px preview box — an image's bridge thumbnail or a document's first page / slide (`THUMBNAIL_TILE_WIDTH`, 320), a text file's first lines (`FilePageSnippet`, compact), a workbook's first cells (`FileSheetGrid`, compact), else its type's icon — then its title on one line and "MD · 11.1 KB". Consecutive presented files share one row that wraps (`ArtifactTileRow`; `lib/artifactRuns.ts` groups them in the order shown, deliverables lifted out of the "Worked for" row included), never a sideways scroll. In a folded answer group (a reply plus its background tasks' wake-ups) the head draws every member's deliverables together under the row (`DeliverableFlow`, `foldedDeliverables`: all of an earlier member's, and the ones the last member's answer opens with), and the members leave those out of their own place, so files presented by different messages still share one row. The whole tile is one button: a presented `.md` opens in the canvas where the chat has one, an image opens larger in the lightbox (the full file, fetched then), anything else previews (desktop) or downloads; a ⤓ in the corner downloads (hover or keyboard focus with a pointer, always on touch) unless downloading is the tile's own action. The agent's summary is the tile's tooltip and `aria-description`. Before the attachment exists (mid-stream) the tile is a skeleton reading "Preparing…" with no action. Previews come from one `ThumbnailStore` per chat body (`ChatBody` provides it through `features/chat/lib/thumbnailContext.ts`, loading as tiles near the chat's scroll viewport); a read-only share has none and shows icons without actions, as do renders outside a chat body (Try it, the agent map).

```mermaid
sequenceDiagram
    participant AG as agents (normalizer)
    participant D as dialogue_bridge
    participant A as agents service
    participant PG as chat_postgres

    AG->>D: CUSTOM PRESENT_ARTIFACT { artifact_id, path, title, summary }
    Note over D: run ends (completed / failed / cancelled) → _finish_run
    D->>A: GET /users/{uid}/conversations/{cid}/files?paths=<presented paths>
    D->>PG: presented files (origin=generated, presented=true) + the answer, one commit
```

| Rule | Why |
| --- | --- |
| **Presented files only**, in the finalize transaction (`engine/inference/output_capture.py`) | The card must find its file when the terminal frame arrives. Everything else the agent wrote is already durable in `agent_runtime` |
| **A snapshot.** The attachment keeps the version presented, even if the agent edits the file later | Cards, share links, forks and the PDF export show what the user was shown |
| **Bounded.** `/conversation/output/` only, ≤ `OUTPUT_MAX_FILE_BYTES` (25 MB) each, fetched `OUTPUT_CAPTURE_BATCH_FILES` (20) at a time | An upload or offload can never become a deliverable; the snapshot is a downloadable attachment |
| **Fail-open** | The answer is already persisted: an unreachable agents service or bad base64 is logged and skipped |
| **`source_path`** records the presented virtual path (migration `0049`); a presented `.md` is also captured as a canvas document version (`POST …/documents/capture`, fail-open) | The canvas opens the right document's versions, subfolders included — see [canvas](canvas.md) |
| **`presented = false` rows** (stored by the capture of every written file before plan 36) are kept and stay the owner's: shares and the PDF export carry uploads and presented files only (`is_shareable`) | |

### Images an answer shows (`origin = "remote_image"`)

An answer's Markdown can show a picture from another site (`![alt](https://…)`). The page loads only its own images, so the chat shows it through the bridge, and keeps it: the first time it displays one, it asks the bridge **once** to save it on that answer; a reload finds the saved copy among the answer's attachments (by `source_url`) and asks nothing. The fetch itself — `mcp_gateway` egress proxy, https on 443 only, checked redirects, a real PNG / JPEG / GIF / WebP up to `REMOTE_IMAGE_MAX_BYTES` — is the one described in [agui-protocol.md](../development/agui-protocol.md) (`engine/conversations/remote_images.py`).

```mermaid
sequenceDiagram
    participant B as Browser
    participant D as dialogue_bridge
    participant P as mcp_gateway (egress proxy)
    participant PG as chat_postgres

    B->>D: POST /v1/remote-images/{uid}/messages/{cid}/{mid} {url} (CSRF)
    D->>PG: the caller's own answer? its text contains url? already saved?
    alt saved already
        D-->>B: 200 AttachmentOut (no fetch)
    else
        D->>P: GET url (Redis cache first)
        P-->>D: image bytes (or nothing → 404 "No image.")
        D->>PG: lock the answer row, re-check, INSERT blob + attachment, one commit
        D-->>B: 200 AttachmentOut {origin: "remote_image", source_url, data}
    end
```

`POST /v1/remote-images/{user_id}/messages/{conversation_id}/{message_id}`, body `RemoteImageSaveIn {"url": "<https url>"}` (8–2048 characters and at most 2048 UTF-8 bytes, no other keys). Auth `validate_userId`, `require_csrf_protection`, then `remote_image_rate_limit` (the same per-user bucket as the display `GET`).

| Case | Answer |
| --- | --- |
| The message is missing, in another conversation, another user's, in a trial, or not an assistant answer (a user message, a task notice) | `404 {"detail": "Message not found."}` — the same for all, so no one else's ids are confirmed |
| `url` is not an exact substring of the answer's stored text | `422` — only images the agent wrote can be fetched, never an address a client makes up |
| Already saved for (answer, `url`) | `200` with that row, no fetch |
| The answer keeps `REMOTE_IMAGE_PER_MESSAGE_MAX` (20) already | `422` |
| The fetch gives nothing (refused URL, site down, not an image, too large, `REMOTE_IMAGES_ENABLED=false`) | `404 {"detail": "No image."}`, nothing stored |
| Saved | `200` `AttachmentOut`: `origin: "remote_image"`, `source_url`, `name` (the URL's last path segment reduced to `[A-Za-z0-9_-]`, with the extension of the type the bytes really are; `image.<ext>` when nothing is left), `mime`, `size`, `presented: false`, `data` (base64, like every image) |

The read transaction ends before the fetch (no pooled connection waits in a transaction while a site answers). The insert then locks the answer's row (`SELECT … FOR UPDATE`) and re-checks, so the cap and "saved already" see every committed save; `uq_attachments_remote_image_url` backs it, and a second tab that loses the race gets the first tab's row.

**Where it goes, and where it never does:**

| Place | Remote image |
| --- | --- |
| `MessageOut.attachments` (conversation load, run frames) | Included, with `source_url` — how the chat finds it |
| History sent to the agents service (`serialise_message_with_images_for_agent`) | **Never** — a picture for the user's chat from a site the model chose, not an input; the answer's text already names it |
| `/conversation/input/`, workspace names, kept uploads on an edit, the attachment count of a new message | Never — these take `origin = "upload"` only |
| Artifacts page, image gallery, workspace search file hits | Left out — not a file of the user's |
| Share snapshot / public share view | Included, with `source_url` (`is_shareable`), so the viewer sees the picture with no new fetch |
| Continuing a share | Kept a `remote_image` with its URL when it is still a real image whose URL the copied answer shows; otherwise dropped — never imported as an upload |
| Fork | Copied with every field, `source_url` included |
| PDF export | Not listed under "Attachments:" — the answer's Markdown image already stands there as its alt text |
| Data export | Included (`conversations/attachments.ndjson` has `origin` and `source_url`; the bytes in the full export) |
| Deletion | Like any attachment: the message, conversation or account takes it along |

### Forks and deletion

- **Fork** — the bridge clones the branch (attachments with every field, `workspace_name` included), then asks the agents service to copy the source's file **rows** to the fork (`POST …/files/copy`): the rows name the same blobs, so no byte is copied.
- **Delete** — see [conversation-management.md](conversation-management.md): an outbox row in the delete's transaction, then a reap by conversation id that drops the checkpoint threads and every file. Account deletion deletes the user's files and blobs by `user_id` ([account-deletion.md](account-deletion.md)).

---

## Sharp Edges and Behavioral Notes

- **Blobs live in PostgreSQL.** There is no filesystem or object storage. A very large attachment — or many forks of a conversation with large attachments — directly increases the database size. Monitor `pg_table_size('blobs')` in production.

- **No deduplication of uploads.** Uploading the same file twice creates two independent blob rows, and forking copies them. (The agent's own files are deduplicated per user in `agent_runtime` — a fork copies only their path rows.)

- **Base64 inflates payload size by ~33%.** A 25 MB file becomes ~33 MB in the request body. nginx's `client_max_body_size 50m` gives room for up to ~37 MB raw files in a single message before the body limit is hit; the application-level 25 MB cap is the binding constraint.

- **No separate upload endpoint.** Attachments are always part of a message creation request. There is no pre-upload or chunked-upload flow. The entire file must be in memory as base64 before the request is sent.

- **Edit does not copy attachments.** If a user edits a message that had attachments, the new sibling message starts with no attachments. The user must re-attach any files they want in the edited version.

- **Office preview requires public-internet reachability.** Word/Excel/PowerPoint preview embeds `https://view.officeapps.live.com`, which fetches the document via `/api/v1/attachments/public/{token}`. Microsoft's servers must be able to reach the public endpoint — this works in production (behind Cloudflare/NPM) but **not in local dev** (`localhost:8050` is unreachable from the public internet). Locally, Office previews show an empty iframe; download still works.

- **Office preview token is single-use by intent, not by mechanism.** The 60-second TTL is the only expiry mechanism; the token is not revoked after first use. This window is sufficient for Microsoft's viewer to fetch the document during iframe load.

- **A remote image is saved only while its answer shows it.** The save checks the answer's stored text, so an image the chat renders while the answer is still streaming (text not yet stored) is refused with `422` until the run finishes (`runs/finish.py` stores the text): ask once the answer is final. If the answer's text is later replaced, the saved copy stays on the message.

- **Images are returned with inline base64 on message fetch.** When the backend returns a `MessageOut`, image attachments include their `data` field pre-populated with base64. Non-image attachments have `data: null` — the client must call the download or preview endpoint to get the bytes.

- **Thumbnails are not the file.** The thumbnail route serves a small re-encoded WebP (or a text head, or a workbook's corner) for the previews only; nothing that shows the file itself (the lightbox, the preview panel, a download) ever uses it.

- **Byte-range support is on download and preview, not images.** The `/download` and `/preview` endpoints support `Range` headers; the `/images` batch endpoint does not. Large images retrieved via the gallery are served in full.

- **Deletion is permanent and cascades immediately.** There is no soft-delete or recycle bin for attachments. Deleting a message or conversation immediately removes all associated attachments and blobs from the database with no recovery path. The agent's files live in another database (`agent_runtime`), so no cascade reaches them: the delete writes a `pending_runtime_reaps` row in its own transaction and the reap removes them (see [conversation-management.md](conversation-management.md)).

- **Uploads are not checkpointed.** The agent reads `/conversation/input/` from the bridge on demand and the history references uploads by path; bytes are never serialized into the durable LangGraph checkpoint. Deleting the message that carried an upload removes it from the agent's input folder too.

- **Only deep agents have a filesystem.** LangGraph agents have no `CompositeBackend` mount, so they never receive input-path references — they only see inline images and any text the message already carries.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| DB tables | [magenticx/dialogue_bridge/core/database/models.py](../../magenticx/dialogue_bridge/core/database/models.py) | `AttachmentTable`, `BlobTable`, FK cascade definitions |
| Attachments router | [magenticx/dialogue_bridge/router/conversations/attachments.py](../../magenticx/dialogue_bridge/router/conversations/attachments.py) | download, preview, preview-token, public, images, files, thumbnail, `preview.pdf` endpoints |
| Office PDF previews (plan 44 4.5) | [magenticx/dialogue_bridge/engine/documents/export.py](../../magenticx/dialogue_bridge/engine/documents/export.py), [magenticx/agents/router/document_export.py](../../magenticx/agents/router/document_export.py), [magenticx/agents/harness/conversions/](../../magenticx/agents/harness/conversions/), migration [0051](../../magenticx/dialogue_bridge/core/database/migrations/versions/0051_attachment_pdf_previews.py) | `office_pdf_preview()`, `_cached_preview()`, `office_extension()`; `office_preview_job()`; `AttachmentPdfPreviewTable` |
| Artifacts thumbnails (bridge) | [magenticx/dialogue_bridge/engine/conversations/thumbnails.py](../../magenticx/dialogue_bridge/engine/conversations/thumbnails.py) | `attachment_thumbnail()`, `render_image_thumbnail()`, `page_source()`, `is_sheet_griddable()`, `utf8_head()`, `make_etag()` / `etag_matches()`, `clamp_width()`; the document renders in `thumbnail_render.py` (`render_pdf_first_page()`, `shrink_webp()`, `read_sheet_grid()`, `RenderSlots`) |
| Artifacts listing (bridge) | [magenticx/dialogue_bridge/engine/conversations/user_files.py](../../magenticx/dialogue_bridge/engine/conversations/user_files.py) | `list_user_files()`, `classify_file_type()` + its SQL twin `_type_filter()`, keyset cursor |
| Artifacts page (frontend) | [magenticx/agentic_ui/src/features/artifacts/](../../magenticx/agentic_ui/src/features/artifacts/) | `ArtifactsPage`, `ArtifactList` / `ArtifactCard` / `ArtifactRow`, `ArtifactsToolbar`, `useUserFiles`, `useArtifactActions`, `useArtifactsView`, `lib/fileFilters.ts`, `lib/fileView.ts`, `lib/routes.ts`; shared with the chat: `shared/ui/file-thumbnail.tsx` + `file-page-snippet.tsx` + `file-sheet-grid.tsx`, `shared/hooks/useThumbnailStore` + `useLazyThumbnail`, `shared/lib/thumbnailStore.ts`, `pageSnippet.ts`, `fileKind.ts` |
| Upload persistence | [magenticx/dialogue_bridge/engine/conversations/conversations.py](../../magenticx/dialogue_bridge/engine/conversations/conversations.py) | `init_attachments()`, `clone_branch_to_conversation()` |
| Stable upload names | [magenticx/dialogue_bridge/engine/conversations/workspace_names.py](../../magenticx/dialogue_bridge/engine/conversations/workspace_names.py) | `WorkspaceNames.assign()` (used by `init_attachments()` and the share import), migration `0042_conversation_files` |
| Uploads for the agent (bridge, internal) | [magenticx/dialogue_bridge/router/internal/conversations.py](../../magenticx/dialogue_bridge/router/internal/conversations.py) | `GET /v1/internal/conversations/{cid}/input-files[/{attachment_id}]` over `engine/conversations/inputs.py` |
| History labels | [magenticx/dialogue_bridge/engine/inference/history.py](../../magenticx/dialogue_bridge/engine/inference/history.py) | `serialise_message_with_images_for_agent(include_input_paths=...)` |
| Mount table + permissions | [magenticx/agents/harness/filesystem/workspace.py](../../magenticx/agents/harness/filesystem/workspace.py) | `build_workspace_backend()` (routes), `WORKSPACE_WRITE_DENY` (`/conversation/input/` write-deny) |
| Conversation files (agents) | [magenticx/agents/harness/conversation_files/](../../magenticx/agents/harness/conversation_files/) | `ConversationFilesBackend`, `ConversationFileStore`, `InputView`, `paths.normalise()` |
| `present_artifact` tool | [magenticx/agents/harness/tools/present_artifact/tool.py](../../magenticx/agents/harness/tools/present_artifact/tool.py) | `build_present_artifact_tool()` — output/ only, returns a confirmation (never emits) |
| Files / copy / reap routes (agents) | [magenticx/agents/router/conversation_files.py](../../magenticx/agents/router/conversation_files.py) | `GET /users/{uid}/conversations/{cid}/files`, `POST …/files/copy`, `POST …/reap` (over `utils/conversation_files.py`) |
| Remote images saved on an answer (bridge) | [magenticx/dialogue_bridge/engine/conversations/remote_images.py](../../magenticx/dialogue_bridge/engine/conversations/remote_images.py), [router/conversations/remote_images.py](../../magenticx/dialogue_bridge/router/conversations/remote_images.py), migration [0061](../../magenticx/dialogue_bridge/core/database/migrations/versions/0061_attachment_source_url.py) | `save_remote_image()`, `file_name_for()`, `get_remote_image()`; `RemoteImageSaveIn` |
| Presented-file snapshot (bridge) | [magenticx/dialogue_bridge/engine/inference/output_capture.py](../../magenticx/dialogue_bridge/engine/inference/output_capture.py) | `capture_presented_files()` (in `_finish_run`'s transaction); metadata from `InferenceRunRuntime.presented_artifacts` |
| Generated-artifact rendering (frontend) | [magenticx/agentic_ui/src/features/chat/components/message_parts/MessageAttachments.tsx](../../magenticx/agentic_ui/src/features/chat/components/message_parts/MessageAttachments.tsx) | `origin === "generated"` branch — left-aligned card, Sparkles icon, agent title/summary |
| Share snapshot builder | [magenticx/dialogue_bridge/engine/conversations/conversations.py](../../magenticx/dialogue_bridge/engine/conversations/conversations.py) | `_attachment_to_share_snapshot()`, `build_share_snapshot()` |
| Pydantic schemas | [magenticx/dialogue_bridge/schema/conversations/attachments.py](../../magenticx/dialogue_bridge/schema/conversations/attachments.py) | `AttachmentIn`, `AttachmentOut`, `ImageOut`, `DocxPreviewTokenOut`, `UserFileOut`, `UserFilesPage` |
| HMAC token helpers | [magenticx/dialogue_bridge/engine/conversations/attachments.py](../../magenticx/dialogue_bridge/engine/conversations/attachments.py) | `generate_docx_preview_token()`, `validate_docx_preview_token()` |
| Frontend API calls | [magenticx/agentic_ui/src/shared/lib/api/](../../magenticx/agentic_ui/src/shared/lib/api/) | `downloadAttachment()`, `fetchAttachmentBlob()`, `fetchAttachmentPreviewBlob()`, `getAttachmentPreviewUrl()`, `fetchDocxPreviewToken()`, `listUserFiles()` |
| Frontend types | [magenticx/agentic_ui/src/shared/lib/types/](../../magenticx/agentic_ui/src/shared/lib/types/) | `AttachmentIn`, `AttachmentOut` |
| Upload validation | [magenticx/agentic_ui/src/shared/lib/uploadGuards.ts](../../magenticx/agentic_ui/src/shared/lib/uploadGuards.ts) | size limits, count limits, base64 inflation check |
| Upload handlers | [magenticx/agentic_ui/src/features/attachments/handlers/attachments.ts](../../magenticx/agentic_ui/src/features/attachments/handlers/attachments.ts), [utils.ts](../../magenticx/agentic_ui/src/shared/lib/utils.ts) | `handleFileUpload()`, `handlePaste()`, `fileToAttachmentIn()` |
| Preview registry | [magenticx/agentic_ui/src/features/attachments/components/attachment_preview_parts/registry.ts](../../magenticx/agentic_ui/src/features/attachments/components/attachment_preview_parts/registry.ts) | MIME → preview kind mapping, size limits per type |
| Preview panel | [magenticx/agentic_ui/src/features/attachments/components/AttachmentPreviewPanel.tsx](../../magenticx/agentic_ui/src/features/attachments/components/AttachmentPreviewPanel.tsx) | per-type renderer dispatch |
| Message attachment display | [magenticx/agentic_ui/src/features/chat/components/message_parts/MessageAttachments.tsx](../../magenticx/agentic_ui/src/features/chat/components/message_parts/MessageAttachments.tsx) | inline chat attachment UI, image lightbox |
