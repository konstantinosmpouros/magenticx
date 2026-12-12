# Sandboxed Execution

Deep agents can run code with the `execute` tool: a shell command in a fresh, isolated box, approved by the user first — in every approval mode except Autopilot. The **agents** service never runs anything itself. It sends the command, plus the conversation's files, to **sandbox_runner**, a separate service — the sibling project [sandbox](https://github.com/konstantinosmpouros/sandbox), with its own repo, composes and CI — with its own Docker daemon (docker-in-docker) and gVisor's `runsc` runtime. The runner starts one throwaway container per call, under gVisor, so code in it never talks to the host kernel; it has no network, a read-only root, non-root uid, and hard limits. The files the box writes come back in the response and the agents service saves them to the conversation. The mental model: **the box is assumed hostile; the agents service only asks, the runner only runs, and nothing survives a call except the files it returns.**

---

## Services Involved

```mermaid
flowchart LR
    UI["agentic_ui<br/>approval card + terminal view"] -->|"approve / reject"| B["dialogue_bridge"]
    B -->|"resume"| A["agents<br/>RemoteSandboxBackend"]
    A -->|"POST /v1/exec (secret + mTLS on Dennis)<br/>command + input/output files"| R["sandbox_runner<br/>dind + gVisor (privileged)"]
    R -->|"docker run --runtime=runsc"| BOX["throwaway box<br/>no network · read-only root · uid 1000"]
    A --> DB[("agent_runtime<br/>conversation_files · branch_scratch_files")]
```

---

## One `execute` Call — Full Sequence

```mermaid
sequenceDiagram
    participant M as Model
    participant A as agents
    participant U as User
    participant R as sandbox_runner
    participant X as Box (runsc)

    M->>A: execute(command, description?)
    A-->>U: approval card (description as title, full command, what the box can reach)
    U->>A: approve (via the bridge's resume)
    A->>A: collect /conversation/input + /conversation/output files
    A->>R: POST /v1/exec/stream {ids, command, timeout, files[]}
    R->>R: fresh call dir in/ out/ (0700), write the files
    R->>X: run: input ro at /conversation/input, output rw at /conversation/output
    X-->>R: stdout / stderr as written
    R-->>A: NDJSON {"stream", "data"} lines (live)
    A-->>U: TOOL_OUTPUT_DELTA (coalesced, live only)
    X-->>R: exit
    R->>R: new/changed regular files under out/, then wipe the call dir
    R-->>A: last line {"result": {exit_code, stdout, stderr, killed_reason, files[]}}
    A->>A: write returned files to /conversation/output (conversation_files)
    A-->>M: output + "Wrote /conversation/output/…"
```

---

## Phase 1 — Availability and Approval

`execute` exists only when `SANDBOX_EXECUTION_ENABLED` is true **and** `SANDBOX_RUNNER_URL` is set (`settings.filesystem.sandbox_execution_active`); then every deep agent's default backend is `RemoteSandboxBackend`, which implements deepagents' `SandboxBackendProtocol`, so the framework offers the tool. Its file operations are the plain default's — `BranchScratchBackend` over the branch scratch store (`branch_scratch_files`, plan 41 §3.7) — so turning execution on or off never changes where an agent's scratch files live, and the orchestrator and its async tasks share them either way. With it off, the workspace factory still refuses to build a sandbox-capable default (the fail-closed guard). `execute` asks in **every approval mode except Autopilot**: in "Always ask", "Ask before changes" and "Ask for selected tools" it asks whatever any gate says (`ApprovalPolicy.decide`, reason `execute`), at every depth and in Try-it trials; in Autopilot — the mode the person picks so that nothing asks — it runs like every other tool. A user definition with `hitl.execute: false` is still refused, and its "Ask first" switch stays locked on (it is the "Ask for selected tools" list, where `execute` always asks). For a run that carries no mode (a bridge from before modes), `resolve_interrupt_on` forces the gate after every other layer.

Besides deepagents' `command` and `timeout`, `execute` takes an optional `description`: a few words on what the command is for, which the chat shows as the step's title (falling back to a phrase from the command when absent, as in calls made before it existed). `PlatformFilesystemMiddleware` adds it by wrapping deepagents' own tool, so everything else about the call is deepagents'; the wrapper drops it, so it never reaches the runner.

| Key fact | Value / detail |
| --- | --- |
| Local stack | The flag defaults to `true`, the URL to empty, so `execute` is off until the runner runs: start the sandbox project (it joins this stack's `sandbox_net`) and set `SANDBOX_RUNNER_URL=http://sandbox_runner:8090` in `magenticx/.env`. Plaintext, like every local hop |
| Dennis | **On**: `docker-compose-denis.yaml` sets `SANDBOX_EXECUTION_ENABLED=true` and `SANDBOX_RUNNER_URL=https://sandbox_runner:8090`. The runner is its own plain-Compose project on the internal `sandbox` overlay, reached with mTLS (the same internal CA) and the proxy secret. Kill switch: set the flag `false` and release — `execute` disappears on the next agents start |
| Runner down | The call returns an error result; it never falls back to an unsandboxed backend |

### Live output

The user watches a command work. `ExecuteStreamMiddleware` (`harness/middlewares/execute_stream.py`, in every deep agent's and background task's stack) binds the running `execute` call's id and LangGraph stream writer in a context variable; `RemoteSandboxBackend.aexecute` then calls `POST /v1/exec/stream` instead of `/v1/exec`:

| Step | What happens |
| --- | --- |
| Runner | The same call (same auth, slot, files, caps, time limit, kill reasons, file write-back, audit). Each piece the box writes is sent as an NDJSON line `{"stream": "stdout" \| "stderr", "data"}` — only the part the stream's cap keeps, decoded incrementally (a split UTF-8 character waits for its next byte) and stripped like the result. The last line is `{"result": <the /v1/exec body>}`, or `{"error": {"status": 503 \| 500}}` when the box could not run after the call was admitted. A refusal (timeout above the ceiling, bad files, too large, busy) is the same HTTP status as `/v1/exec`, before any line. A client that goes away cancels the call and the box is removed |
| agents | A reader task queues the lines; the pieces are cleaned, joined per stream for up to **100 ms or 4 KB** (`LIVE_FLUSH_SECONDS` / `LIVE_FLUSH_CHARS`, sent when the window runs out even while the command is silent), capped at `MAX_RESULT_CHARS` in total, and written to the stream writer as `{"mx_tool_output": {tool_call_id, stream, text}}`. The deep agent streams the `custom` mode, so the normalizer emits CUSTOM `TOOL_OUTPUT_DELTA {toolCallId, stream, text}` on the open card. The model reads only the final result, formatted as before |
| Older runner | `/v1/exec/stream` answers 404/405: the backend makes the plain `/v1/exec` call, silently — no live output, same result |
| bridge | Relays `TOOL_OUTPUT_DELTA` live; `append_coalesced` never stores it (`LIVE_ONLY_EVENTS`), in a run's `messages.raw_events` or a task's `conversation_tasks.raw_events` — the result replaces it |
| UI | The timeline appends the pieces to the step's `liveOutput` (one run per stream, capped); the execute panel shows them in its output area while the command runs (stderr red, newest 500 lines, following the end unless the reader scrolled up), and the `TOOL_CALL_RESULT` replaces them |

The sync path (`execute`, no service loop) and a call outside a graph never stream. A page reloaded mid-command shows the output from the reload on (nothing earlier is stored), then the result.

---

## Phase 2 — The Box

| Control | Setting |
| --- | --- |
| Runtime | `--runtime=runsc` (gVisor, `systrap` platform: Dennis has no `/dev/kvm`) |
| Network | `--network none` |
| Filesystem | `--read-only` root; `/tmp` tmpfs `noexec` 64 MiB; `/conversation/input` read-only; `/conversation/output` the only durable write |
| Identity | `--user 1000:1000`, `--cap-drop ALL`, `no-new-privileges`, env `PATH`/`HOME`/`LANG` only |
| Limits | 60 s default / 300 s max, 1 GiB memory (no swap), 1 CPU, 128 processes, 64 KiB per output stream returned, 100 MiB disk per call |
| Files | ≤ 100 files and 20 MiB in; ≤ 25 MiB per file and 50 MiB out; only new or changed regular files return (symlinks, FIFOs and devices are skipped and logged) |
| Libraries | Python 3.12 + pandas, numpy, openpyxl, matplotlib, python-docx, python-pptx, reportlab, pypdf, pdfplumber, Pillow; Node with docx, pptxgenjs, pdf-lib; LibreOffice headless (render to PDF, recalculate formulas), pandoc, qpdf, poppler; fonts with Greek. Since sandbox v0.1.2 (`sandbox/box/toolchain.sh`); no `pip install` |

Kill reasons come back in plain words: `timeout`, `memory`, `output_limit`, `disk_limit`, `error`. Every call writes one `sandbox_exec` audit record (hashed user id, command sha256 and an 80-character prefix, exit, duration, kill reason, byte and file counts), never output or file content.

---

## Phase 3 — Platform-run conversions (plan 44, 4.5)

The platform itself uses the box for two fixed jobs: exporting a canvas document to Word / PDF ([canvas § Phase 7](canvas.md#phase-7--export-45-backend)) and rendering an Office attachment as a PDF preview ([attachments § Office PDF previews](attachments.md#office-pdf-previews-plan-44-45)). They are **not** `execute`: no model and no user writes the command, so no approval is asked.

| | `execute` | Platform conversion |
| --- | --- | --- |
| Command | written by the model | a constant of `harness/conversions/commands.py` (pandoc / `soffice`), picked from a closed set (`docx`, `pdf`; `docx`, `xlsx`, `pptx`, `odt`, `ods`, `odp`) |
| Approval | every mode but Autopilot | none (plan 44 §9) |
| Files in | the conversation's `input/` + `output/` | only the job's own: `input/document.md` + `input/reference.docx`, or `input/source.<ext>` — fixed names; user text reaches the box only as file content |
| Files out | every new / changed `output/` file, written back to the conversation | only the job's one output (`output/document.docx`, `output/document.pdf`, `output/source.pdf`), returned to the caller; nothing is written to the conversation |
| `agent_slug` in the runner's audit | the agent's | `platform-export` / `platform-preview` |
| Timeout | the model's or the runner's default (≤ 300 s) | `SANDBOX_CONVERSION_TIMEOUT_SECONDS` (60) |
| Box controls | the runner's | the same, unchanged — same runner call (`POST /v1/exec`), same box |
| Available | `sandbox_execution_active` | the same check: the kill switch stops conversions too |
| Failure | an error result for the model | typed: `ConversionUnavailable` → 503 `sandbox_unavailable`, `ConversionTimeout` → 504, `ConversionFailed` → 502; never retried, never run anywhere else |

The client is `harness/conversions/client.py` (`run_conversion`); it needs no runner change and no box change — the reference document travels as an input file.

---

## Sharp Edges and Behavioral Notes

- **`noexec` on the bind mounts does not hold under gVisor.** It holds on `/tmp`, but gVisor ignores it on `/conversation/input` and `/conversation/output`, so a script written to `output/` and `chmod +x`-ed runs. Accepted: `sh` and `python` can run anything in the box already; the boundary is gVisor, the network and the limits, not exec bits.
- **A fork bomb kills the whole sandbox** under gVisor (its own threads count against the process cap), exit 2 within a second — contained, unlike runc's clean `fork()` failure.
- **The box sees the same paths as the agent** (`/conversation/input/…`, `/conversation/output/…`), because the files are copied in, not mounted from the host: conversation files live in `agent_runtime` (plan 36), not on disk.
- **Scratch files do not enter the box.** Files at paths outside the mounts (`/notes.md`, the branch scratch store) are read and written by the agent's file tools only; the runner's contract takes `input/` and `output/`, so a command works on `/conversation/input` and `/conversation/output` — the conversation's files, which every agent of the conversation already shares. To hand a scratch file to a command, write it under `/conversation/output/` first.
- **The runner is privileged** (its inner `dockerd`) — since the docker-in-docker MCP gateway was retired (plan 46), the only privileged container in the app's path: no host port, a single-peer internal network, no secrets but its own TLS material.
- **Requests can be large**: 20 MiB of files is about 27 MB of JSON; the agents client waits `SANDBOX_RUNNER_TIMEOUT_SECONDS` (default 330).

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Runner project (layout, tests, Dennis runbook) | [sandbox](https://github.com/konstantinosmpouros/sandbox) | the sibling project that owns everything under `runner/`, `box/`, `spike/` |
| Runner API | [sandbox/runner/router/exec.py](https://github.com/konstantinosmpouros/sandbox/blob/main/runner/router/exec.py), [utils/exec_stream.py](https://github.com/konstantinosmpouros/sandbox/blob/main/runner/utils/exec_stream.py) | `POST /v1/exec`, `POST /v1/exec/stream` (NDJSON), `GET /health` |
| Live output | [magenticx/agents/harness/middlewares/execute_stream.py](../../magenticx/agents/harness/middlewares/execute_stream.py), [harness/filesystem/sandbox_backend.py](../../magenticx/agents/harness/filesystem/sandbox_backend.py) (`_exec_streaming`, `_LiveOutput`) | binds the call; streams, coalesces, falls back on an older runner |
| Box flags | [sandbox/runner/utils/docker_args.py](https://github.com/konstantinosmpouros/sandbox/blob/main/runner/utils/docker_args.py) | every `--` control, the mounts |
| Call lifecycle | [sandbox/runner/utils/exec_service.py](https://github.com/konstantinosmpouros/sandbox/blob/main/runner/utils/exec_service.py), [utils/workspace.py](https://github.com/konstantinosmpouros/sandbox/blob/main/runner/utils/workspace.py) | call dir, files in/out, kill reasons, cleanup |
| Runner limits | [sandbox/runner/core/settings.py](https://github.com/konstantinosmpouros/sandbox/blob/main/runner/core/settings.py) | `SANDBOX_*` |
| Image | [sandbox/runner/Dockerfile](https://github.com/konstantinosmpouros/sandbox/blob/main/runner/Dockerfile), [box/](https://github.com/konstantinosmpouros/sandbox/tree/main/box) | gVisor pin + checksum, the box |
| Agents backend | [magenticx/agents/harness/filesystem/sandbox_backend.py](../../magenticx/agents/harness/filesystem/sandbox_backend.py) | `RemoteSandboxBackend.aexecute`, file staging, result text |
| Wiring + guard | [magenticx/agents/harness/filesystem/workspace.py](../../magenticx/agents/harness/filesystem/workspace.py) | sandbox default when active, fail-closed otherwise |
| Default file operations | [magenticx/agents/harness/filesystem/scratch_backend.py](../../magenticx/agents/harness/filesystem/scratch_backend.py), [scratch_store.py](../../magenticx/agents/harness/filesystem/scratch_store.py) | `BranchScratchBackend` (the sandbox backend's base), the branch scratch rows |
| Approval | [magenticx/agents/harness/tools/approval_policy.py](../../magenticx/agents/harness/tools/approval_policy.py), [harness/tools/gates.py](../../magenticx/agents/harness/tools/gates.py) | `ApprovalPolicy.decide` (per mode), `resolve_interrupt_on` (no mode) |
| Platform conversions (plan 44 4.5) | [magenticx/agents/harness/conversions/](../../magenticx/agents/harness/conversions/) | `commands.py` (the fixed jobs, `reference.docx`), `client.py` (`run_conversion`) |
| Prompt guidance | [magenticx/agents/harness/prompt_engineering/prompts/capabilities_prompt.py](../../magenticx/agents/harness/prompt_engineering/prompts/capabilities_prompt.py) | `_SANDBOX` |
| UI | [magenticx/agentic_ui/src/features/chat/components/message_parts/tool_views/ExecutePanel.tsx](../../magenticx/agentic_ui/src/features/chat/components/message_parts/tool_views/ExecutePanel.tsx), [lib/toolOutcome.ts](../../magenticx/agentic_ui/src/features/chat/lib/toolOutcome.ts), [lib/approvalActions.ts](../../magenticx/agentic_ui/src/features/chat/lib/approvalActions.ts) | the command panel — one terminal box that is the whole step: header (`>_`, the optional `description` or a phrase, the programs it runs, a status only when not a plain success, the duration, the output chevron), `$ command` wrapping (clamped past six lines behind "Show all · N lines"), then the output (stderr red) and the written-file notes; it opens by itself while running and types the command in as it streams, the execute approval (the whole command in a black terminal, never cut) |
| Proof | [sandbox/spike/run_spike.sh](https://github.com/konstantinosmpouros/sandbox/blob/main/spike/run_spike.sh), [sandbox/.github/workflows/pipeline.yml](https://github.com/konstantinosmpouros/sandbox/blob/main/.github/workflows/pipeline.yml) | ARM64 / x86 containment + timing |
