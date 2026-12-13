// @vitest-environment happy-dom
import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Draft vs live in the UI (plan 50 R5): the save status's state machine and
 * words, the Publish button's states, the draft autosave (1.5 s debounce,
 * compare-and-set on `draftRev`, a 409 stops it and asks to reload), Publish
 * (a 422's issues, a conflict), and how a never-published workflow reads in
 * the Automations rows (not live yet: no Run, no version).
 */

const api = vi.hoisted(() => ({
  createWorkflow: vi.fn(),
  saveWorkflowDraft: vi.fn(),
  publishWorkflow: vi.fn(),
}));

vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  ...api,
}));

import { WorkflowRow } from "@/features/automations/components/automations_parts/WorkflowRow";
import { workflowRowMeta, workflowRunStatus } from "@/features/automations/lib/rows";
import { IssuesPill } from "@/features/workflows/components/builder/builder_parts/IssuesPill";
import { useDraftAutosave } from "@/features/workflows/hooks/useDraftAutosave";
import { usePublish } from "@/features/workflows/hooks/usePublish";
import { DRAFT_AUTOSAVE_MS, publishState, saveStatusOf, saveStatusText } from "@/features/workflows/lib/builder/draftState";
import { sameSpec } from "@/features/workflows/lib/builder/draft";
import { ApiError } from "@/shared/lib/http";
import type { Workflow, WorkflowBuilderIssue, WorkflowSpec } from "@/shared/lib/types";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { r5Fields } from "./workflowFixture";

const spec = (name: string): WorkflowSpec => ({
  version: 1,
  name,
  description: "",
  inputs: [],
  nodes: [{ id: "trigger", kind: "trigger.manual", label: null, config: {}, position: { x: 0, y: 0 } }],
  edges: [],
});

const workflow = (over: Partial<Workflow> = {}): Workflow => ({
  id: "wf-1",
  name: "Digest",
  description: null,
  spec: null,
  latestVersionNo: 0,
  ...r5Fields(null),
  createdAt: null,
  updatedAt: "2026-12-13T10:00:00Z",
  schedule: null,
  lastRun: null,
  ...over,
});

const stale = () =>
  new ApiError("The draft changed.", {
    status: 409,
    detailObject: { code: "stale_draft", message: "The draft changed.", draftRev: 9 },
  });

describe("the save status", () => {
  it("is a small state machine: conflict > saving > unsaved / error > saved > none", () => {
    const base = { dirty: false, saving: false, failed: false, conflict: false, exists: true };
    expect(saveStatusOf({ ...base, exists: false })).toBe("none");
    expect(saveStatusOf(base)).toBe("saved");
    expect(saveStatusOf({ ...base, dirty: true })).toBe("unsaved");
    expect(saveStatusOf({ ...base, dirty: true, saving: true })).toBe("saving");
    expect(saveStatusOf({ ...base, dirty: true, failed: true })).toBe("error");
    // A failure is forgotten once nothing is left unsaved.
    expect(saveStatusOf({ ...base, failed: true })).toBe("saved");
    expect(saveStatusOf({ ...base, dirty: true, saving: true, conflict: true })).toBe("conflict");
    // A new workflow with edits is unsaved work before it exists.
    expect(saveStatusOf({ ...base, exists: false, dirty: true })).toBe("unsaved");
  });

  it("says what is live in its tooltip (D1)", () => {
    expect(saveStatusText("saved", 3)).toEqual({ label: "Saved", tip: "Draft saved · live: v3" });
    expect(saveStatusText("saved", null)).toEqual({ label: "Saved", tip: "Draft saved · never published" });
    expect(saveStatusText("unsaved", 3)).toEqual({ label: "Unsaved changes", tip: "Save now · Ctrl S" });
    expect(saveStatusText("conflict", 3).label).toBe("Changed elsewhere");
  });
});

describe("the Publish button", () => {
  const base = { exists: true, liveVersionNo: 3, latestVersionNo: 3, unpublished: true, errors: 0, publishing: false };
  it("offers the next version, or Publish before the first", () => {
    expect(publishState(base)).toEqual({ label: "Publish v4", enabled: true, tip: "Make this draft the live version (v4)" });
    expect(publishState({ ...base, liveVersionNo: null, latestVersionNo: 0 })).toMatchObject({ label: "Publish", enabled: true });
  });

  it("is off with issues, with nothing new, or before the draft exists; the tooltip says why", () => {
    expect(publishState({ ...base, errors: 2 })).toMatchObject({ enabled: false, tip: "Fix 2 issues to publish" });
    expect(publishState({ ...base, errors: 1 })).toMatchObject({ enabled: false, tip: "Fix 1 issue to publish" });
    expect(publishState({ ...base, unpublished: false })).toMatchObject({
      enabled: false,
      tip: "Nothing new to publish · live is version 3",
    });
    expect(publishState({ ...base, exists: false, liveVersionNo: null })).toMatchObject({ enabled: false });
    expect(publishState({ ...base, publishing: true })).toMatchObject({ label: "Publishing…", enabled: false });
  });
});

describe("the draft autosave", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => vi.useRealTimers());

  /** The hook over a draft the test edits: `markSaved` moves the baseline, as `useWorkflowDraft` does. */
  function setup({ workflowId = "wf-1" as string | null, draftRev = 4 } = {}) {
    const state = { baseline: spec("A"), onCreated: vi.fn() };
    const view = renderHook(
      ({ current }: { current: WorkflowSpec }) =>
        useDraftAutosave({
          userId: "u1",
          workflowId,
          draftRev,
          origin: "user",
          spec: current,
          dirty: !sameSpec(current, state.baseline),
          markSaved: (saved) => {
            state.baseline = saved;
          },
          onCreated: state.onCreated,
        }),
      { initialProps: { current: spec("A") } },
    );
    return { ...view, state };
  }

  it("saves 1.5 s after the last edit, with the draft's revision, and then the next revision", async () => {
    api.saveWorkflowDraft.mockImplementation(async (_u: string, _id: string, _s: WorkflowSpec, rev: number) => ({
      draftRev: rev + 1,
      updatedAt: null,
      issues: [],
    }));
    const { result, rerender } = setup();
    expect(result.current.status).toBe("saved");
    rerender({ current: spec("B") });
    expect(result.current.status).toBe("unsaved");
    await act(async () => vi.advanceTimersByTime(DRAFT_AUTOSAVE_MS - 100));
    // Another edit before the delay re-arms it.
    rerender({ current: spec("BC") });
    await act(async () => vi.advanceTimersByTime(DRAFT_AUTOSAVE_MS - 100));
    expect(api.saveWorkflowDraft).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(200));
    expect(api.saveWorkflowDraft).toHaveBeenCalledTimes(1);
    expect(api.saveWorkflowDraft.mock.calls[0][2].name).toBe("BC");
    expect(api.saveWorkflowDraft.mock.calls[0][3]).toBe(4);
    rerender({ current: spec("BC") });
    expect(result.current.status).toBe("saved");

    rerender({ current: spec("D") });
    await act(async () => vi.advanceTimersByTime(DRAFT_AUTOSAVE_MS));
    expect(api.saveWorkflowDraft.mock.calls[1][3]).toBe(5);
    expect(result.current.draftRev()).toBe(6);
  });

  it("saves at once on flush (Ctrl S, blur, leave)", async () => {
    api.saveWorkflowDraft.mockResolvedValue({ draftRev: 5, updatedAt: null, issues: [] });
    const { result, rerender } = setup();
    rerender({ current: spec("B") });
    await act(async () => {
      expect(await result.current.flush()).toBe(true);
    });
    expect(api.saveWorkflowDraft).toHaveBeenCalledTimes(1);
  });

  it("stops on a 409 stale_draft and reports the conflict; nothing more is sent", async () => {
    api.saveWorkflowDraft.mockRejectedValue(stale());
    const { result, rerender } = setup();
    rerender({ current: spec("B") });
    await act(async () => vi.advanceTimersByTime(DRAFT_AUTOSAVE_MS));
    expect(result.current.conflict).toBe(true);
    expect(result.current.status).toBe("conflict");
    rerender({ current: spec("C") });
    await act(async () => vi.advanceTimersByTime(DRAFT_AUTOSAVE_MS * 3));
    expect(api.saveWorkflowDraft).toHaveBeenCalledTimes(1);
    // A reload adopts the newer revision and the autosave goes on from it.
    api.saveWorkflowDraft.mockResolvedValue({ draftRev: 10, updatedAt: null, issues: [] });
    act(() => result.current.adopt({ id: "wf-1", draftRev: 9 }));
    rerender({ current: spec("D") });
    await act(async () => vi.advanceTimersByTime(DRAFT_AUTOSAVE_MS));
    expect(api.saveWorkflowDraft.mock.calls.at(-1)?.[3]).toBe(9);
  });

  it("creates a new workflow with its first save, then saves its draft", async () => {
    api.createWorkflow.mockResolvedValue(workflow({ id: "wf-new", draftRev: 1 }));
    api.saveWorkflowDraft.mockResolvedValue({ draftRev: 2, updatedAt: null, issues: [] });
    const { result, rerender, state } = setup({ workflowId: null });
    // Untouched: nothing exists, nothing is sent.
    await act(async () => vi.advanceTimersByTime(DRAFT_AUTOSAVE_MS * 2));
    expect(result.current.status).toBe("none");
    expect(api.createWorkflow).not.toHaveBeenCalled();
    rerender({ current: spec("B") });
    await act(async () => vi.advanceTimersByTime(DRAFT_AUTOSAVE_MS));
    expect(api.createWorkflow).toHaveBeenCalledWith("u1", expect.objectContaining({ name: "B" }), "user");
    expect(state.onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: "wf-new" }));
    expect(result.current.workflowId).toBe("wf-new");
    rerender({ current: spec("C") });
    await act(async () => vi.advanceTimersByTime(DRAFT_AUTOSAVE_MS));
    expect(api.saveWorkflowDraft).toHaveBeenCalledWith("u1", "wf-new", expect.objectContaining({ name: "C" }), 1);
  });
});

describe("Publish", () => {
  beforeEach(() => vi.clearAllMocks());
  const hook = (flush = vi.fn(async () => true)) =>
    renderHook(() => usePublish({ userId: "u1", workflowId: () => "wf-1", draftRev: () => 7, flush })).result;

  it("saves what is unsent first, then publishes the draft at its revision", async () => {
    api.publishWorkflow.mockResolvedValue(workflow({ liveVersionNo: 1, latestVersionNo: 1 }));
    const flush = vi.fn(async () => true);
    const result = hook(flush);
    let outcome: Awaited<ReturnType<typeof result.current.publish>> | null = null;
    await act(async () => {
      outcome = await result.current.publish();
    });
    expect(flush).toHaveBeenCalled();
    expect(api.publishWorkflow).toHaveBeenCalledWith("u1", "wf-1", 7);
    expect(outcome).toMatchObject({ ok: true, workflow: { liveVersionNo: 1 } });
  });

  it("hands back a 422's issues, a conflict, and publishes nothing when the draft can't be saved", async () => {
    api.publishWorkflow.mockRejectedValueOnce(
      new ApiError("Fix these issues before publishing.", {
        status: 422,
        detailObject: {
          code: "publish_invalid",
          message: "Fix these issues before publishing.",
          errors: [
            { nodeId: "fetch", path: "nodes[1].config.url", message: "Bad URL.", severity: "error" },
            { nodeId: "post", path: "nodes[2]", message: "No approval before it.", severity: "warning" },
          ],
        },
      }),
    );
    const result = hook();
    await act(async () => {
      expect(await result.current.publish()).toEqual({
        ok: false,
        kind: "invalid",
        message: "Fix these issues before publishing.",
        issues: [
          { nodeId: "fetch", path: "nodes[1].config.url", message: "Bad URL.", severity: "error" },
          { nodeId: "post", path: "nodes[2]", message: "No approval before it.", severity: "warning" },
        ],
      });
    });

    api.publishWorkflow.mockRejectedValueOnce(stale());
    await act(async () => {
      expect(await result.current.publish()).toMatchObject({ ok: false, kind: "conflict" });
    });

    const unsaved = hook(vi.fn(async () => false));
    api.publishWorkflow.mockClear();
    await act(async () => {
      expect(await unsaved.current.publish()).toMatchObject({ ok: false, kind: "error" });
    });
    expect(api.publishWorkflow).not.toHaveBeenCalled();
  });
});

describe("the issues pill", () => {
  const issue = (severity: "error" | "warning", message: string): WorkflowBuilderIssue => ({
    id: message,
    nodeId: "post",
    field: "config.url",
    message,
    severity,
    source: "server",
  });
  const pill = (issues: WorkflowBuilderIssue[]) =>
    render(
      <IssuesPill issues={issues} checking={false} compact={false} nodeName={() => "Post"} nodeKind={() => "fetch"} onPick={vi.fn()} />,
    );

  it("counts errors in red, and warnings (which never block) apart", () => {
    pill([issue("warning", "No approval before it."), issue("error", "Bad URL.")]);
    const button = screen.getByTestId("workflow-issues-pill");
    expect(button).toHaveAttribute("data-severity", "error");
    expect(button).toHaveAccessibleName("1 issue: show them (and 1 warning)");
  });

  it("turns amber with warnings only", () => {
    pill([issue("warning", "No approval before it.")]);
    const button = screen.getByTestId("workflow-issues-pill");
    expect(button).toHaveAttribute("data-severity", "warning");
    expect(button).toHaveAccessibleName("1 warning: show them");
  });
});

describe("a workflow not live yet, in the Automations rows", () => {
  const now = new Date("2026-12-14T10:00:00Z");

  it("says so in its chip and has no version in its meta line", () => {
    const draft = workflow();
    expect(workflowRunStatus(draft)).toEqual({ label: "Not live yet", tone: "neutral" });
    expect(workflowRowMeta(draft, now).map((part) => part.text)).not.toContain("v0");
    const live = workflow({ liveVersionNo: 2, latestVersionNo: 3 });
    expect(workflowRowMeta(live, now).map((part) => part.text)).toContain("v2");
  });

  it("offers no Run until it is published; the tooltip says why", () => {
    const onRunNow = vi.fn(async () => undefined);
    render(
      <TooltipProvider>
        <ul>
          <WorkflowRow
            item={{ kind: "workflow", workflow: workflow() }}
            now={now}
            index={0}
            reduceMotion
            onOpen={vi.fn()}
            onEdit={vi.fn()}
            onRunNow={onRunNow}
            onDelete={vi.fn()}
          />
        </ul>
      </TooltipProvider>,
    );
    const run = screen.getByRole("button", { name: "Run: Not live yet — publish first" });
    expect(run).toBeDisabled();
    fireEvent.click(run);
    expect(onRunNow).not.toHaveBeenCalled();
    expect(within(screen.getByRole("listitem")).getByText("Not live yet")).toBeInTheDocument();
  });
});
