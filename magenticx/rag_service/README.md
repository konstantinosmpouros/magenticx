# RAG Service

The `rag_service` is the project's retrieval and tabular analytics backend. It exposes a small FastAPI API to the stack's own services (nothing calls it today; the RAG is rebuilt in a future plan) for:

- semantic retrieval from Chroma collections
- schema inspection for Excel-backed tables
- SQL execution against Excel data loaded into DuckDB

This README documents the current implementation under `magenticx/rag_service`. The authoritative cross-service reference is [docs/development/retrieval-and-tools.md](../../docs/development/retrieval-and-tools.md); configuration and secrets are in [docs/architecture/configuration.md § rag_service](../../docs/architecture/configuration.md#rag_service) and [docs/architecture/secrets.md](../../docs/architecture/secrets.md).

## 1. What This Service Owns

The service has two distinct responsibilities:

1. Vector retrieval over Chroma collections using OpenAI embeddings, on the caller's own OpenAI key (plan 47).
2. Read-only analytics over local Excel files loaded into an in-memory DuckDB database.

It does not:

- ingest documents into Chroma
- persist SQL query history
- manage user sessions or end-user authentication (it only checks that the caller is an internal service, see [§ 10.2](#102-inter-service-auth-and-tls))
- hold agent-specific logic or orchestrate agents

## 2. System Position

```mermaid
flowchart LR
    Agents[internal caller, none today] -->|"X-Internal-Proxy-Secret<br/>+ X-Provider-Credentials<br/>(mTLS on Dennis)"| RAG[rag_service :8001]
    RAG --> Chroma[vectordb<br/>Chroma REST :8000]
    RAG --> DuckDB[In-memory DuckDB]
    RAG -->|caller's key| OpenAI[OpenAI embeddings API]
    Excel[data/*.xlsx] --> DuckDB
```

- `rag_service` and `vectordb` are internal only: no host port is published locally, and neither is reachable from the internet on Dennis.
- `rag_service` makes no outbound mTLS calls; it only terminates mTLS from its internal callers.

## 3. Service Responsibilities

### 3.1 Vector retrieval

- accepts a natural-language query and `k` (default `10`)
- connects to Chroma over HTTP
- performs retrieval using LangChain's `Chroma` wrapper
- returns matched documents as `{content, metadata}`

### 3.2 Excel schema exposure

- loads Excel files from `data/` at startup
- sanitizes workbook names into safe table names
- exposes table schemas so agents can reason about available columns

### 3.3 SQL execution

- accepts a single read-only `SELECT` or `WITH` SQL statement as request body
- executes it against the locked-down in-memory DuckDB database
- returns JSON rows and row count

## 4. Runtime Architecture

```mermaid
flowchart TD
    A[FastAPI request] --> Z{require_internal_caller}
    Z -->|bad or missing secret| Y[403 Forbidden]
    Z -->|ok| B{Endpoint}
    B -->|/retrieve/{collection}| C[Create Chroma HTTP client]
    C --> D[Wrap with LangChain Chroma]
    D --> E[Retriever ainvoke]
    E --> F[Return matching documents]

    B -->|/excel/{table}/schema| G[Read DuckDB DESCRIBE output]
    G --> H[Return column/type list]

    B -->|/excel/{table}/query/sql| V[_validate_read_only_sql]
    V --> I[Execute SQL in DuckDB]
    I --> J[Convert DataFrame to records]
    J --> K[Return row_count + data]
```

`GET /health` is not behind `require_internal_caller`; it is used by the container healthcheck.

### 4.1 Core modules

| Module | Responsibility |
| --- | --- |
| `main.py` | FastAPI app, endpoints, and the read-only SQL validation (`_validate_read_only_sql`, `_validate_sql_references_table`) |
| `core/settings.py` | Environment-driven settings (pydantic-settings) |
| `core/clients/chroma.py` | Chroma REST client settings (`chroma_settings`) |
| `core/clients/openai.py` | `embeddings_for`: `OpenAIEmbeddings` built per request on the caller's key |
| `core/database/duck_db.py` | Excel loading, locked-down in-memory DuckDB, `TABLES` allowlist |
| `core/security/internal_trust.py` | `require_internal_caller` (internal-caller shared-secret check) |
| `core/security/provider_credentials.py` | `openai_key`: the caller's key from `X-Provider-Credentials` (428 / 422) |
| `core/vendors/keys/` | Boot unwrap of the KMS-wrapped log-redaction key (plans 48 and 55; `KMS_BACKEND` `oci`, `azure` or `file`; identical to the bridge's copy) |
| `core/error_handling.py` | Exception handlers and `rag_operation_error_handler` (public-safe 400/503 details) |
| `core/logging/` | Structured logging, redaction, request context middleware |
| `schema/retrieval.py` | Request models `Query` and `ExcelSQLQuery` |

## 5. Startup and Data Loading

The Excel side of the service is initialized at import time in `core/database/duck_db.py`.

```mermaid
flowchart TD
    A[Import core/database/duck_db.py] --> L0[Open :memory: DuckDB, lock it down]
    L0 --> B[Resolve DATA_DIR = data/]
    B --> C{Directory exists?}
    C -->|No| D[Raise FileNotFoundError]
    C -->|Yes| E[Iterate files]
    E --> F{Excel extension?}
    F -->|No| E
    F -->|Yes| G[Read first worksheet with pandas]
    G --> H{Read succeeded?}
    H -->|No| I[Log warning and skip workbook]
    H -->|Yes| J[Sanitize file stem to table name]
    J --> K[Register DataFrame in DuckDB]
    K --> L[Add the table name to TABLES]
    I --> E
    L --> E
    E --> M{Any tables loaded?}
    M -->|No| N[Raise RuntimeError]
    M -->|Yes| O[Service ready]
```

### 5.1 Excel loading behavior

- `DATA_DIR` is hardcoded as `data/`.
- Supported file extensions are `.xlsx`, `.xls`, and `.xlsm`.
- Only the first sheet of each workbook is loaded.
- Table names are normalized from the file stem using:
  - replace non-word characters with `_`
  - trim leading/trailing `_`
  - lowercase the result

Example:

```text
Financial Sample.xlsx -> financial_sample
```

### 5.2 In-memory table registry

Loaded tables are tracked in `TABLES`, a set of sanitized table names. It is the allowlist the Excel endpoints check the path `{table}` against.

### 5.3 DuckDB lock-down

The connection is hardened once, at creation, so the read-only posture cannot be relaxed at runtime:

| Setting | Effect |
| --- | --- |
| `enable_external_access=false` | no external files, URLs or extensions |
| `allow_unsigned_extensions=false` | no unsigned extensions |
| `disabled_filesystems='LocalFileSystem'` | no local filesystem access |
| `lock_configuration=true` | no further `SET` is allowed |

This engine lock is the load-bearing control; the text validation in `main.py` is defense-in-depth on top of it.

### 5.4 Failure model

Startup fails immediately when:

- `data/` does not exist
- no workbook can be loaded successfully
- `INTERNAL_SERVICE_SECRET` is not set
- a KMS-wrapped key is configured but cannot be unwrapped (fail closed, after retries)

Individual unreadable workbooks do not fail startup on their own. They are skipped with a warning.

## 6. Vector Retrieval Path

The retrieval endpoint is:

`POST /retrieve/{collection_name}`

Request body:

```json
{
  "query": "annual leave policy",
  "k": 4
}
```

Successful response shape:

```json
{
  "query": "annual leave policy",
  "k": 4,
  "documents": [
    {
      "content": "...",
      "metadata": {
        "source": "..."
      }
    }
  ]
}
```

### 6.1 Retrieval flow

```mermaid
sequenceDiagram
    participant Client as internal caller
    participant API as FastAPI
    participant Config as core/clients
    participant Chroma as Chroma REST

    Client->>API: POST /retrieve/{collection} + X-Internal-Proxy-Secret
    API->>API: require_internal_caller
    API->>API: the caller's openai key from X-Provider-Credentials (428 provider_key_missing without it)
    API->>Config: read RAG_HOST / RAG_PORT / chroma_settings, build OpenAIEmbeddings on that key
    API->>Chroma: create HttpClient
    API->>Chroma: create LangChain Chroma wrapper
    API->>Chroma: retriever.ainvoke(query)
    Chroma-->>API: matching documents
    API-->>Client: query, k, documents
```

### 6.2 Implementation details

- The Chroma client is created per request in `main.py`.
- The embeddings client is built per request in `core/clients/openai.py`: `OpenAIEmbeddings(model="text-embedding-3-large")` on the caller's `openai` key from `X-Provider-Credentials` (the collections were embedded with that model). No key in the header → `428 provider_key_missing`. The service holds no key and has no import-time client.
- Retrieval uses `vectordb.as_retriever(search_kwargs={"k": request.k})`.
- If no documents are found, the endpoint returns `404`.
- If OpenAI refuses the caller's key, the endpoint returns `401 provider_key_invalid`.
- If Chroma or the embeddings call fails otherwise, the endpoint returns `503` with a generic message; the cause is logged, not returned.

## 7. Excel and SQL API Surface

### 7.1 Get table schema

Endpoint:

`GET /excel/{table}/schema`

Successful response:

```json
[
  { "column": "Segment", "type": "VARCHAR" },
  { "column": "Profit", "type": "DOUBLE" }
]
```

Behavior:

- validates that `{table}` exists in `TABLES`
- runs `DESCRIBE {table}` in DuckDB
- returns column/type pairs

### 7.2 Execute SQL

Endpoint:

`POST /excel/{table}/query/sql`

Request body:

```json
{
  "sql": "SELECT Segment, SUM(Profit) AS total_profit FROM financial_sample GROUP BY Segment"
}
```

Successful response:

```json
{
  "row_count": 3,
  "data": [
    {
      "Segment": "Government",
      "total_profit": 12345.67
    }
  ]
}
```

Behavior (`_validate_read_only_sql` and `_validate_sql_references_table` in `main.py`):

- validates that `{table}` exists in `TABLES` (`404` otherwise)
- strips a single trailing semicolon
- rejects with `400`:
  - empty SQL
  - SQL comments (`--`, `/*`, `*/`), so tokens cannot be split to slip past the denylist
  - multiple statements
  - a first token other than `SELECT` / `WITH`
  - write/admin tokens (`INSERT`, `UPDATE`, `DELETE`, `DROP`, `CREATE`, `ALTER`, `TRUNCATE`, `COPY`, `ATTACH`, `DETACH`, `PRAGMA`, `VACUUM`, `CALL`, `EXECUTE`) and file/extension tokens (`read_csv`, `read_parquet`, `read_json`, `read_text`, `read_blob`, `glob`, `httpfs`, `install`, `load`, ...)
  - SQL that does not mention the path table name
- executes the SQL in DuckDB and converts the result DataFrame to `orient="records"`
- returns `400` with a generic message on SQL execution failure

The full validation table is in [retrieval-and-tools.md](../../docs/development/retrieval-and-tools.md).

## 8. Important Behavioral Notes

These points matter if you are extending or depending on this service.

### 8.1 SQL text validation is defense-in-depth

The text checks are regex-based, not an AST allowlist, and checking that the path table name appears in the SQL does not stop a query from also reading another loaded table. What makes the endpoint safe is the DuckDB engine lock ([§ 5.3](#53-duckdb-lock-down)) plus the fact that every table is an in-memory copy of a workbook. Never loosen either.

### 8.2 DuckDB is in-memory only

- the database is created with `duckdb.connect(database=":memory:")`
- restarting the service rebuilds the database from the Excel files
- no query results or table mutations are persisted across restarts

### 8.3 Excel refresh requires restart

The service does not watch `data/` dynamically. To add, remove, or replace a workbook, change `data/` and restart (locally: rebuild, see [§ 13](#13-local-development)). No code change is needed.

### 8.4 First worksheet only

Even if a workbook contains multiple sheets, only `sheet_name=0` is loaded.

### 8.5 Retrieval assumes Chroma is already populated

This service queries Chroma collections but does not create or ingest them. Collections are populated externally and referenced by name in the request path.

### 8.6 Retrieval needs the caller's OpenAI key

The service boots with no model key. Each `/retrieve` call must carry the caller's `openai` key in `X-Provider-Credentials`; without it the route answers `428 provider_key_missing`, and `401 provider_key_invalid` when OpenAI refuses it. A malformed header is `422 provider_credentials_invalid`, never echoed. `/excel/*` needs no key.

## 9. Observability

Logging lives in `core/logging/` (structured events, redaction, middleware, exception handlers). Cross-service conventions: [docs/development/observability.md](../../docs/development/observability.md).

### What it logs

- request start and completion (`/health` is answered but not logged)
- HTTP and validation exceptions
- retrieval activity
- SQL execution activity
- workbook loading at startup

### Request context

The middleware attaches:

- `request_id` (taken from the incoming `X-Request-ID` header, sanitized)
- `session_id` and `user_id` (from `X-Session-Id` / `X-User-Id`, if sent)
- `http_method`
- `http_path`

The request ID is also returned in the `X-Request-ID` response header.

### Redaction

Fields are masked by name and credential-shaped values are masked inside logged strings; identifiers such as `client_ip` are HMAC-pseudonymized with the log-redaction key. Details: [secrets.md](../../docs/architecture/secrets.md).

### Error handling

The registered exception handlers provide:

- FastAPI HTTP exception passthrough with logging (5xx details are not returned)
- validation error logging (`422`)
- a generic `500` JSON response for unhandled exceptions

## 10. Configuration

Configuration comes from environment variables (`core/settings.py`, plus `core/vendors/keys/` for the KMS variables) and the workbooks under `data/`. Full table: [configuration.md § rag_service](../../docs/architecture/configuration.md#rag_service).

### 10.1 Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `INTERNAL_SERVICE_SECRET` / `_FILE` | (secret) | **Required**, the service refuses to start without it. Expected in the `X-Internal-Proxy-Secret` header. |
| `TRUSTED_PROXY_HEADER_NAME` | `X-Internal-Proxy-Secret` | Internal-caller header name |
| `RAG_HOST` | `vectordb` | Chroma host |
| `RAG_PORT` | `8000` | Chroma port |
| `ENVIRONMENT` | `development` | Environment name |
| `LOG_LEVEL` | `INFO` | Root log level |
| `LOG_FORMAT` | `console` | `console` / `json` (Dennis sets `json`) |
| `LOG_REDACTION_SECRET` / `_FILE` / `_WRAPPED` | (secret) | Log-redaction HMAC key; a random per-process key if unset |
| `KMS_BACKEND` and `OCI_*` / `AZURE_*` / `KMS_DEV_KEY` | | Key provider for unwrapping `*_WRAPPED` values, see [secrets.md § Encryption keys in OCI KMS](../../docs/architecture/secrets.md#encryption-keys-in-oci-kms-plan-48) |

### 10.2 Inter-service auth and TLS

- Every endpoint except `/health` depends on `require_internal_caller` (`core/security/internal_trust.py`), which compares the `X-Internal-Proxy-Secret` header with `INTERNAL_SERVICE_SECRET` in constant time and answers `403` otherwise.
- On Dennis, uvicorn is started through a TLS entrypoint and the hop to `rag_service` is mTLS: `REQUIRE_MTLS` defaults to `true`, so a CA-signed client certificate is required. See [configuration.md § Deploy-time safety toggles](../../docs/architecture/configuration.md#deploy-time-safety-toggles-cross-service).
- Locally the hop is plain HTTP on the Docker network; the shared secret still applies.

### 10.3 Where the secrets come from

| Secret | Local | Dennis |
| --- | --- | --- |
| `INTERNAL_SERVICE_SECRET` | `magenticx/.env` | Swarm secret (`INTERNAL_SERVICE_SECRET_FILE`) |
| Log-redaction key | random per process, or `LOG_REDACTION_SECRET_WRAPPED` in `magenticx/.env` (`KMS_BACKEND=file`) | KMS-wrapped in `LOG_REDACTION_SECRET_WRAPPED`, unwrapped at boot with OCI KMS (`KMS_BACKEND=oci`) using the service's own API key (principal `DenisRagKeyUser`, Decrypt only) |

On Dennis the boot depends on OCI KMS and on the VM's egress IP; see [secrets.md](../../docs/architecture/secrets.md).

### 10.4 Local filesystem requirements

- `data/` must exist before startup
- `data/` must contain at least one readable Excel workbook

## 11. API Reference

All endpoints except `/health` return `403` without a valid `X-Internal-Proxy-Secret`.

| Endpoint | Method | Request body | Success | Failure cases |
| --- | --- | --- | --- | --- |
| `/health` | `GET` | none | `{"status": "ok"}` | none |
| `/retrieve/{collection_name}` | `POST` | `{"query": str, "k": int = 10}` | matched documents | `428` no OpenAI key, `422` malformed key header, `401` key refused by OpenAI, `404` no docs found, `503` Chroma/embeddings failure |
| `/excel/{table}/schema` | `GET` | none | column/type list | `404` table unknown |
| `/excel/{table}/query/sql` | `POST` | `{"sql": str}` | `row_count` + `data` | `404` table unknown, `400` rejected SQL or execution error |

Malformed request bodies return `422`.

## 12. Directory Map

```text
magenticx/rag_service/
├── main.py                 FastAPI app, endpoints, read-only SQL validation
├── schema/
│   ├── __init__.py         Re-exports (one module per domain)
│   └── retrieval.py        Query + ExcelSQLQuery request models
├── core/
│   ├── settings.py         Environment-driven settings (pydantic-settings)
│   ├── error_handling.py   Exception handlers + public-safe 400/503 helpers
│   ├── clients/            Outbound API clients
│   │   ├── chroma.py       Chroma REST client settings
│   │   └── openai.py       Per-request embeddings on the caller's key
│   ├── database/           Tabular data layer
│   │   └── duck_db.py      Excel loading, locked-down DuckDB, TABLES allowlist
│   ├── logging/            Structured logging, redaction, middleware, handlers
│   ├── security/
│   │   ├── internal_trust.py        Internal-caller shared-secret gate
│   │   └── provider_credentials.py  The caller's OpenAI key from its header
│   └── vendors/keys/       Boot unwrap of KMS-wrapped keys: oci, azure, file (plans 48 and 55)
├── data/                   Excel workbooks loaded into DuckDB at startup
├── requirements.txt        Python dependencies
└── Dockerfile              Container image definition
```

No `router/` or `utils/` yet; split them out of `main.py` as it grows.

## 13. Local Development

The service runs locally only in Docker, as part of the mAgenticX stack. After a change, rebuild it from the repo root:

```bash
docker-compose -p magenticx -f magenticx/docker-compose.yaml up -d --build --no-deps rag_service
```

- Secrets come from `magenticx/.env` (see `.env.example`).
- The service listens on `:8001` inside the Docker network only; no host port is published. Reach it from another container (e.g. `agents`) or through the tests.
- `data/` is baked into the image, so a workbook change needs the rebuild above.

Host tests live in `tests/rag_service/` and run in the per-service venv `.venv/rag_service` (Python 3.12), like CI:

```bash
.venv/rag_service/Scripts/python -m pytest tests/rag_service -q
```

## 14. Docker and Compose

### Dockerfile

The current image:

- uses `python:3.12-slim`
- installs Python dependencies from `requirements.txt`
- copies the service source (including `data/`) into `/app`
- records the release tag in `APP_VERSION` (build arg set by CD, `dev` locally)
- starts Uvicorn on port `8001`

### Compose wiring

| | Local (`magenticx/docker-compose.yaml`) | Dennis (`magenticx/docker-compose-denis.yaml`) |
| --- | --- | --- |
| Image | built from `./rag_service` | private GHCR image, tag pinned in the compose |
| User | `1000:1000`, `no-new-privileges` | same |
| Transport | plain HTTP | TLS entrypoint, mTLS (certs mounted read-only) |
| Secrets | `magenticx/.env` | Swarm secrets + KMS-wrapped log-redaction key |
| Depends on | `vectordb` | `vectordb` |
| Networks | `backend`, `frontend` | `backend`, `frontend` |

The sibling `vectordb` service runs `chromadb/chroma:0.6.3` (internal only, on `backend`) and persists data through the `vectorstore` volume.

### Releases

GitHub CI/CD builds the image and pushes it to GHCR (private); the CD job then calls the Portainer webhook and Swarm redeploys. The image tag in `magenticx/docker-compose-denis.yaml` is the release (patch bumps only). `rag_service` is internal, so the rollout is guarded by its Swarm healthcheck and automatic rollback. Details: [docs/architecture/deployment.md](../../docs/architecture/deployment.md).

## 15. Dependency Summary

Key runtime dependencies from `requirements.txt`:

- `fastapi`, `uvicorn`, `starlette`
- `pydantic`, `pydantic-settings`
- `langchain-chroma`, `chromadb`, `langchain-core`
- `langchain-openai`
- `duckdb`
- `pandas`, `openpyxl`
- `oci`, `azure-keyvault-keys`, `azure-identity`, `cryptography`, `requests` (KMS unwrap in `core/vendors/keys/`)

## 16. Extension Guide

### To add another retrieval backend

You would need to change:

- client creation in `main.py`
- settings and connection configuration in `core/settings.py` and `core/clients/`
- possibly the response mapping from retrieved documents

Keep it generic: no agent-specific logic belongs in this service.

### To support multiple workbook sheets

You would need to change:

- the Excel loading loop in `core/database/duck_db.py`
- table naming logic to include sheet identity
- any assumptions in downstream agents about one workbook -> one table

### To harden SQL execution further

The engine is already locked down ([§ 5.3](#53-duckdb-lock-down)) and the text validation rejects comments, multiple statements and write/file tokens. Further steps could be:

- parse and validate the SQL with an AST allowlist before execution
- enforce that the SQL references only the path table
- apply result row limits centrally

Never loosen the existing checks.

## 17. Quick File References

- `main.py`: endpoints for health, retrieval, schema, and SQL; SQL validation
- `core/clients/chroma.py`, `core/clients/openai.py`: Chroma client settings and embeddings
- `core/database/duck_db.py`: startup-time Excel loading, DuckDB lock-down, `TABLES`
- `core/settings.py`: authoritative environment variable map
- `core/security/internal_trust.py`: `require_internal_caller`
- `core/security/provider_credentials.py`: `openai_key`
- `core/vendors/keys/`: KMS unwrap at boot
- `core/error_handling.py`: API error behavior
- `core/logging/middleware.py`: request ID propagation
- `schema/retrieval.py`: request contracts
