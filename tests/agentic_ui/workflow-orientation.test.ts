// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkflowSpec } from "@/shared/lib/types";
import { WorkflowSchema } from "@/shared/lib/schemas";
import { saveWorkflowDraft } from "@/shared/lib/api/workflows";
import {
  loadWorkflowViewDirection,
  MAX_REMEMBERED_WORKFLOWS,
  resolveWorkflowViewDirection,
  saveWorkflowViewDirection,
} from "@/shared/lib/workflowViewStorage";
import { draftReducer, normalizeSpec, sameSpec } from "@/features/workflows/lib/builder/draft";

/**
 * The graph orientation (plan 50 R3) survives a refresh: the run view's
 * remembered choice per workflow and its precedence over the spec, and the
 * editor's `layout.direction` through parse → edit → autosave payload → parse.
 */

const KEY = "mx_workflow_view_direction";

describe("workflowViewStorage", () => {
  beforeEach(() => localStorage.clear());

  it("remembers a direction per workflow", () => {
    expect(loadWorkflowViewDirection("wf-1")).toBeNull();
    saveWorkflowViewDirection("wf-1", "TB");
    saveWorkflowViewDirection("wf-2", "LR");
    expect(loadWorkflowViewDirection("wf-1")).toBe("TB");
    expect(loadWorkflowViewDirection("wf-2")).toBe("LR");
  });

  it("reads malformed storage as nothing and drops bad entries", () => {
    localStorage.setItem(KEY, "{not json");
    expect(loadWorkflowViewDirection("wf-1")).toBeNull();
    localStorage.setItem(KEY, JSON.stringify(["TB"]));
    expect(loadWorkflowViewDirection("0")).toBeNull();
    localStorage.setItem(KEY, JSON.stringify({ "wf-1": "XX", "wf-2": "TB", ["x".repeat(200)]: "TB" }));
    expect(loadWorkflowViewDirection("wf-1")).toBeNull();
    expect(loadWorkflowViewDirection("wf-2")).toBe("TB");
    saveWorkflowViewDirection("wf-3", "LR");
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")).toEqual({ "wf-2": "TB", "wf-3": "LR" });
  });

  it("is bounded: the oldest choice goes first", () => {
    for (let n = 0; n <= MAX_REMEMBERED_WORKFLOWS; n += 1) saveWorkflowViewDirection(`wf-${n}`, "TB");
    expect(Object.keys(JSON.parse(localStorage.getItem(KEY) ?? "{}"))).toHaveLength(MAX_REMEMBERED_WORKFLOWS);
    expect(loadWorkflowViewDirection("wf-0")).toBeNull();
    expect(loadWorkflowViewDirection(`wf-${MAX_REMEMBERED_WORKFLOWS}`)).toBe("TB");
  });

  it("survives storage that throws", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(loadWorkflowViewDirection("wf-1")).toBeNull();
    expect(() => saveWorkflowViewDirection("wf-1", "TB")).not.toThrow();
    get.mockRestore();
    set.mockRestore();
  });
});

describe("run view precedence", () => {
  it("stored choice > spec direction > left to right", () => {
    expect(resolveWorkflowViewDirection("LR", "TB")).toBe("LR");
    expect(resolveWorkflowViewDirection("TB", "LR")).toBe("TB");
    expect(resolveWorkflowViewDirection(null, "TB")).toBe("TB");
    expect(resolveWorkflowViewDirection(null, undefined)).toBe("LR");
  });
});

describe("editor round-trip keeps top to bottom", () => {
  const wire = {
    id: "wf-1",
    name: "Triage",
    draftRev: 3,
    spec: null,
    draft: {
      version: 1,
      name: "Triage",
      nodes: [{ id: "trigger", kind: "trigger.manual", config: {}, position: { x: 0, y: 0 } }],
      edges: [],
      layout: { direction: "TB" },
    },
  };

  afterEach(() => vi.unstubAllGlobals());

  it("an unsaved draft's TB is read, kept by normalizeSpec and sent in the autosave", async () => {
    const draft = WorkflowSchema.parse(wire).draft as WorkflowSpec;
    expect(draft.layout).toEqual({ direction: "TB" });
    expect(normalizeSpec(draft).layout).toEqual({ direction: "TB" });

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ draftRev: 4, issues: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await saveWorkflowDraft("u-1", "wf-1", normalizeSpec(draft), 3);
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    const sent = JSON.parse(String(init.body)) as { spec: WorkflowSpec };
    expect(sent.spec.layout).toEqual({ direction: "TB" });

    // Reloaded from the server: still TB.
    const reloaded = WorkflowSchema.parse({ ...wire, draft: sent.spec }).draft as WorkflowSpec;
    expect(reloaded.layout).toEqual({ direction: "TB" });
    expect(sameSpec(reloaded, draft)).toBe(true);
  });

  it("turning to TB is a change (dirty), and back to LR is too", () => {
    const lr = { ...(WorkflowSchema.parse(wire).draft as WorkflowSpec), layout: { direction: "LR" as const } };
    const tb = draftReducer(lr, { type: "set-direction", direction: "TB" });
    expect(tb.layout).toEqual({ direction: "TB" });
    expect(sameSpec(tb, lr)).toBe(false);
    expect(normalizeSpec(tb).layout).toEqual({ direction: "TB" });
  });
});
