// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createWorkflow,
  deleteWorkflow,
  getWorkflow,
  getWorkflowTools,
  discardWorkflowChanges,
  publishWorkflow,
  saveWorkflowDraft,
  setWorkflowNotify,
  validateWorkflow,
} from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import { toWorkflowValidationIssues } from "@/shared/lib/schemas";
import type { WorkflowSpec } from "@/shared/lib/types";

/**
 * The builder's writes (plan 38 step 3, plan 50 R5): create (a draft) / save
 * the draft (compare-and-set) / publish / notify / delete / validate on
 * `/api/v1/workflows…`, each with CSRF; issues mapped with their severity; a
 * 422's `detail.errors` readable for the canvas.
 */

const spec: WorkflowSpec = {
  version: 1,
  name: "W",
  description: "",
  inputs: [],
  nodes: [{ id: "trigger", kind: "trigger.manual", label: null, config: {}, position: { x: 0, y: 0 } }],
  edges: [],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  document.cookie = "mx_csrf=tok";
});
afterEach(() => vi.unstubAllGlobals());

const call = (index = 0) => ({
  url: String(fetchMock.mock.calls[index][0]),
  init: fetchMock.mock.calls[index][1] ?? {},
});
const csrfOf = (init: RequestInit) => new Headers(init.headers).get("X-CSRF-Token");

describe("workflow builder API", () => {
  it("creates a draft with POST {spec, origin} and CSRF: nothing live yet", async () => {
    fetchMock.mockResolvedValueOnce(
      json(
        { id: "wf-1", name: "W", spec: null, draft: spec, draftRev: 1, latestVersionNo: 0, liveVersionNo: null, origin: "template" },
        201,
      ),
    );
    const workflow = await createWorkflow("u1", spec, "template");
    const { url, init } = call();
    expect(url).toBe("/api/v1/workflows/u1");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ spec, origin: "template" });
    expect(csrfOf(init)).toBe("tok");
    expect(workflow).toMatchObject({ id: "wf-1", spec: null, draftRev: 1, liveVersionNo: null, origin: "template" });
    expect(workflow.draft?.nodes).toHaveLength(1);
    expect(workflow.notify).toEqual({ mode: "never", email: false });
  });

  it("reads an older bridge's workflow as live at its newest version", async () => {
    fetchMock.mockResolvedValueOnce(json({ id: "wf-1", name: "W", spec, latestVersionNo: 3 }));
    expect(await getWorkflow("u1", "wf-1")).toMatchObject({ liveVersionNo: 3, draft: null, draftRev: 0 });
  });

  it("saves the draft with PUT …/draft {spec, draftRev}; publishes with POST {draftRev}; deletes; all with CSRF", async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        draftRev: 8,
        updatedAt: "2026-12-14T10:00:00Z",
        issues: [{ nodeId: "a", path: "nodes[0].config.url", message: "No approval first.", severity: "warning" }],
      }),
    );
    const saved = await saveWorkflowDraft("u1", "wf-1", spec, 7);
    expect(call(0).url).toBe("/api/v1/workflows/u1/wf-1/draft");
    expect(call(0).init.method).toBe("PUT");
    expect(JSON.parse(String(call(0).init.body))).toEqual({ spec, draftRev: 7 });
    expect(csrfOf(call(0).init)).toBe("tok");
    expect(saved).toEqual({
      draftRev: 8,
      updatedAt: "2026-12-14T10:00:00Z",
      issues: [{ nodeId: "a", path: "nodes[0].config.url", message: "No approval first.", severity: "warning" }],
    });

    fetchMock.mockResolvedValueOnce(json({ id: "wf-1", name: "W", spec, draftRev: 8, latestVersionNo: 2, liveVersionNo: 2 }));
    expect((await publishWorkflow("u1", "wf-1", 8)).liveVersionNo).toBe(2);
    expect(call(1).url).toBe("/api/v1/workflows/u1/wf-1/publish");
    expect(call(1).init.method).toBe("POST");
    expect(JSON.parse(String(call(1).init.body))).toEqual({ draftRev: 8 });
    expect(csrfOf(call(1).init)).toBe("tok");

    fetchMock.mockResolvedValueOnce(json({ mode: "every_run", email: true }));
    expect(await setWorkflowNotify("u1", "wf-1", { mode: "every_run", email: true })).toEqual({ mode: "every_run", email: true });
    expect(call(2).url).toBe("/api/v1/workflows/u1/wf-1/notify");
    expect(call(2).init.method).toBe("PUT");

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await deleteWorkflow("u1", "wf-1");
    expect(call(3).url).toBe("/api/v1/workflows/u1/wf-1");
    expect(call(3).init.method).toBe("DELETE");
    expect(csrfOf(call(3).init)).toBe("tok");
  });

  it("discards the draft's changes at its revision, with CSRF", async () => {
    fetchMock.mockResolvedValueOnce(json({ id: "wf-1", name: "W", spec, draft: spec, draftRev: 9, latestVersionNo: 2, liveVersionNo: 2 }));
    expect((await discardWorkflowChanges("u1", "wf-1", 8)).draftRev).toBe(9);
    expect(call(0).url).toBe("/api/v1/workflows/u1/wf-1/draft/reset");
    expect(call(0).init.method).toBe("POST");
    expect(JSON.parse(String(call(0).init.body))).toEqual({ draftRev: 8 });
    expect(csrfOf(call(0).init)).toBe("tok");
  });

  it("keeps a stale draft's 409 readable as such", async () => {
    fetchMock.mockResolvedValueOnce(
      json({ detail: { code: "stale_draft", message: "The draft changed.", draftRev: 9 } }, 409),
    );
    const error = await saveWorkflowDraft("u1", "wf-1", spec, 7).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(409);
    expect((error as ApiError).detailObject).toMatchObject({ code: "stale_draft", draftRev: 9 });
  });

  it("validates strictly on request, mapping issues with severity (ok unless an error)", async () => {
    fetchMock.mockResolvedValueOnce(
      json({ ok: false, errors: [{ nodeId: "a", path: "nodes[0].id", message: "Bad." }, { path: "x" }] }),
    );
    const result = await validateWorkflow(spec);
    expect(call().url).toBe("/api/v1/workflows/validate");
    expect(csrfOf(call().init)).toBe("tok");
    expect(result).toEqual({
      ok: false,
      errors: [{ nodeId: "a", path: "nodes[0].id", message: "Bad.", severity: "error" }],
    });

    fetchMock.mockResolvedValueOnce(
      json({ ok: true, errors: [{ nodeId: "b", path: "nodes[1]", message: "Add an approval.", severity: "warning" }] }),
    );
    const strict = await validateWorkflow(spec, { strict: true });
    expect(call(1).url).toBe("/api/v1/workflows/validate?strict=true");
    expect(strict.ok).toBe(true);
    expect(strict.errors[0].severity).toBe("warning");
  });

  it("surfaces a 422's node-addressed errors", async () => {
    fetchMock.mockResolvedValueOnce(
      json(
        { detail: { message: "The workflow is invalid.", errors: [{ node_id: "a", path: "nodes", message: "No." }] } },
        422,
      ),
    );
    const error = await createWorkflow("u1", spec).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(422);
    expect(toWorkflowValidationIssues((error as ApiError).detailObject?.errors)).toEqual([
      { nodeId: "a", path: "nodes", message: "No.", severity: "error" },
    ]);
  });

  it("reads the tool list with GET, its envelope leniently", async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        mcpAvailable: false,
        tools: [
          { source: "native", name: "search_past_conversations", server: null, description: "Search.", inputSchema: { type: "object" } },
          { source: "mcp", name: "" },
          "junk",
        ],
      }),
    );
    const result = await getWorkflowTools();
    expect(call().url).toBe("/api/v1/workflows/tools");
    expect(call().init.method ?? "GET").toBe("GET");
    expect(result).toEqual({
      mcpAvailable: false,
      tools: [
        {
          source: "native",
          name: "search_past_conversations",
          shortName: null,
          server: null,
          description: "Search.",
          inputSchema: { type: "object" },
          category: null,
        },
      ],
      servers: [],
    });
  });

  it("reads the caller's MCP tools with their category and each server's outcome (plan 50 R9)", async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        mcpAvailable: true,
        tools: [
          { source: "mcp", name: "github__create_issue", server: "github", description: "Open an issue.", inputSchema: {}, category: "change" },
          { source: "mcp", name: "github__search", server: "github", description: "", inputSchema: {}, category: "weird" },
        ],
        servers: [{ id: "github", status: "ok" }, { id: "r-crm", status: "timeout" }, { status: "ok" }],
      }),
    );
    const result = await getWorkflowTools();
    expect(result.tools.map((tool) => [tool.name, tool.server, tool.category])).toEqual([
      ["github__create_issue", "github", "change"],
      ["github__search", "github", null],
    ]);
    expect(result.servers).toEqual([
      { id: "github", status: "ok" },
      { id: "r-crm", status: "timeout" },
    ]);
  });
});
