import { describe, expect, it } from "vitest";

import { sidePanelRoom } from "@/features/workflows/lib/canvasRoom";
import { frameLR } from "@/features/workflows/lib/runCamera";
import { CANVAS_MIN_WIDTH, GRAPH_FIT_BOTTOM, graphFitView, RUN_PANEL_WIDTH } from "@/features/workflows/lib/consts";

describe("sidePanelRoom (size guards)", () => {
  it("fits before the view is measured", () => {
    expect(sidePanelRoom(0, 420, RUN_PANEL_WIDTH.min)).toEqual({ fits: true, width: 420 });
  });

  it("stacks where the panel and a minimum canvas cannot both fit (800px window, sidebar open)", () => {
    expect(sidePanelRoom(540, 420, RUN_PANEL_WIDTH.min).fits).toBe(false);
  });

  it("narrows the panel so the canvas keeps its minimum", () => {
    const room = sidePanelRoom(800, 420, RUN_PANEL_WIDTH.min);
    expect(room).toEqual({ fits: true, width: 800 - CANVAS_MIN_WIDTH });
  });

  it("keeps the chosen width where there is room", () => {
    expect(sidePanelRoom(1440, 420, RUN_PANEL_WIDTH.min)).toEqual({ fits: true, width: 420 });
  });

  it("a fixed-width panel fits only whole", () => {
    expect(sidePanelRoom(CANVAS_MIN_WIDTH + 419, 420).fits).toBe(false);
    expect(sidePanelRoom(CANVAS_MIN_WIDTH + 420, 420)).toEqual({ fits: true, width: 420 });
  });
});

describe("graphFitView bottom room", () => {
  it("keeps clear of the zoom pill, plus a covering sheet", () => {
    expect(graphFitView().padding.bottom).toBe(`${GRAPH_FIT_BOTTOM}px`);
    expect(graphFitView(0, 0, 72).padding.bottom).toBe(`${GRAPH_FIT_BOTTOM + 72}px`);
  });
});

describe("frameLR (left → right framing)", () => {
  const line = Array.from({ length: 13 }, (_, i) => ({ x: i * 300, y: 0, width: 240, height: 64 }));
  const pad = { top: 56, right: 56, bottom: 64, left: 56 };

  it("frames a graph too long for the canvas from its first step", () => {
    const view = frameLR(line, { width: 526, height: 660 }, pad, 0.5);
    expect(view).not.toBeNull();
    expect(view!.zoom).toBe(0.5);
    expect(view!.x).toBe(56);
  });

  it("fits and centres a graph that fits, never past 1:1", () => {
    const view = frameLR(line.slice(0, 3), { width: 1200, height: 660 }, pad, 0.5)!;
    expect(view.zoom).toBe(1);
    expect(view.x).toBe(56 + (1088 - 840) / 2);
  });
});
