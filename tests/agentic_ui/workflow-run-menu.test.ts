import { describe, expect, it, vi } from "vitest";

import {
  canvasMenuSections,
  type CanvasViewMenuActions,
  type CanvasViewMenuContext,
} from "@/features/workflows/lib/builder/canvasMenu";
import { touchKeyOf } from "@/features/workflows/lib/touchKey";
import type { WorkflowCanvasMenuTarget } from "@/shared/lib/types";

/** The run view's canvas menu: the builder's list, read only (mode "view"). */
describe("run view canvas menu", () => {
  const actions = (): CanvasViewMenuActions => ({
    fit: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    zoom100: vi.fn(),
    setDirection: vi.fn(),
    openEditor: vi.fn(),
    copyRunId: vi.fn(),
    runAgain: vi.fn(),
    openStep: vi.fn(),
    copyOutput: vi.fn(),
  });
  const menu = (target: WorkflowCanvasMenuTarget, extra: Partial<CanvasViewMenuContext> = {}) => {
    const acts = actions();
    const sections = canvasMenuSections({
      mode: "view",
      target,
      isEmpty: false,
      direction: "LR",
      mobile: false,
      hasRun: true,
      canEdit: true,
      canRun: true,
      notLive: false,
      stepStateOf: () => ({ ran: true, hasOutput: true }),
      actions: acts,
      ...extra,
    });
    const items = sections.flatMap((section) => section.items);
    const byId = (id: string) => items.find((item) => item.id === id);
    return { acts, items, byId };
  };

  it("the canvas: fit, zoom, orientation, open in editor, copy run ID, run again — no edit rows", () => {
    const { items } = menu({ type: "pane" });
    expect(items.map((item) => item.id)).toEqual([
      "fit",
      "zoom-in",
      "zoom-out",
      "zoom-100",
      "orientation",
      "open-editor",
      "copy-run-id",
      "run-again",
    ]);
    expect(items.some((item) => item.destructive)).toBe(false);
  });

  it("an edge reads as the canvas", () => {
    expect(menu({ type: "edge", id: "e1" }).items.map((item) => item.id)).toContain("fit");
  });

  it("a step: open step details and copy step output", () => {
    const { items, byId, acts } = menu({ type: "node", id: "get", label: "Get" });
    expect(items.map((item) => item.id)).toEqual(["open-step", "copy-output"]);
    byId("open-step")!.onSelect!();
    byId("copy-output")!.onSelect!();
    expect(acts.openStep).toHaveBeenCalledWith("get");
    expect(acts.copyOutput).toHaveBeenCalledWith("get");
  });

  it("a step that did not run (or has no output) disables its rows", () => {
    const { byId } = menu({ type: "node", id: "x", label: "X" }, { stepStateOf: () => ({ ran: false, hasOutput: false }) });
    expect(byId("open-step")!.disabled).toBe(true);
    expect(byId("copy-output")!.disabled).toBe(true);
  });

  it("run again follows the view's rules: a test of the draft when not live, off with nothing to run", () => {
    expect(menu({ type: "pane" }, { notLive: true }).byId("run-again")!.label).toBe("Test run");
    expect(menu({ type: "pane" }).byId("run-again")!.label).toBe("Run again");
    expect(menu({ type: "pane" }, { canRun: false }).byId("run-again")!.disabled).toBe(true);
    expect(menu({ type: "pane" }, { hasRun: false }).byId("copy-run-id")!.disabled).toBe(true);
    expect(menu({ type: "pane" }, { canEdit: false }).byId("open-editor")!.disabled).toBe(true);
  });

  it("orientation is view-only and fixed on a phone", () => {
    const { byId, acts } = menu({ type: "pane" });
    byId("orientation")!.sub!.onChange("TB");
    expect(acts.setDirection).toHaveBeenCalledWith("TB");
    expect(menu({ type: "pane" }, { mobile: true }).byId("orientation")!.disabled).toBe(true);
  });
});

/** The canvas remount key: changes when touch input comes (d3-zoom binds touch at mount only). */
describe("touchKeyOf", () => {
  const win = (maxTouchPoints: number, coarse: boolean) =>
    ({
      navigator: { maxTouchPoints } as Navigator,
      matchMedia: (() => ({ matches: coarse })) as unknown as Window["matchMedia"],
    }) as Pick<Window, "navigator" | "matchMedia">;

  it("differs between a desktop and the same page with touch emulated", () => {
    expect(touchKeyOf(win(0, false))).not.toBe(touchKeyOf(win(5, true)));
    expect(touchKeyOf(win(0, false))).toBe("mouse:fine");
    expect(touchKeyOf(win(5, true))).toBe("touch:coarse");
  });
});
