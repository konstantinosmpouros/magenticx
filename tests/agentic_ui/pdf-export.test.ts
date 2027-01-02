// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

import { downloadConversationPdf } from "@/features/sharing/lib/pdfExport";
import { downloadConversationPdfExport, getPdfDiagrams } from "@/shared/lib/api";
import { drawPdfDiagrams } from "@/shared/lib/diagram-export";
import { drawDiagramForPrint, MERMAID_CONFIG } from "@/shared/lib/mermaid";

/**
 * A conversation's PDF with its Mermaid diagrams: the backend names them, this
 * browser draws them. A diagram that cannot be drawn must never cost the PDF.
 */

const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }));
vi.mock("mermaid", () => ({ default: mermaid }));
vi.mock("@/shared/lib/api", () => ({ downloadConversationPdfExport: vi.fn(), getPdfDiagrams: vi.fn() }));

const SCOPE = ["u1", "c1", "m1", "full", ["m0", "m1"]] as const;
const download = () => downloadConversationPdf("u1", "c1", "m1", "full", ["m0", "m1"]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(downloadConversationPdfExport).mockResolvedValue();
});

describe("a conversation's PDF", () => {
  it("asks for the diagrams of the same messages before the export", async () => {
    vi.mocked(getPdfDiagrams).mockResolvedValue([]);
    await download();
    expect(getPdfDiagrams).toHaveBeenCalledWith(...SCOPE);
    expect(downloadConversationPdfExport).toHaveBeenCalledWith(...SCOPE, []);
  });

  it("is still made when the diagrams cannot be listed or drawn", async () => {
    vi.mocked(getPdfDiagrams).mockRejectedValueOnce(new Error("429"));
    await download();
    vi.mocked(getPdfDiagrams).mockResolvedValue([{ id: "a", source: "broken" }]);
    mermaid.render.mockRejectedValue(new Error("Parse error"));
    await download();
    expect(downloadConversationPdfExport).toHaveBeenCalledTimes(2);
    expect(downloadConversationPdfExport).toHaveBeenLastCalledWith(...SCOPE, []);
  });

  it("does not hide that the export itself failed", async () => {
    vi.mocked(getPdfDiagrams).mockResolvedValue([]);
    vi.mocked(downloadConversationPdfExport).mockRejectedValue(new Error("500"));
    await expect(download()).rejects.toThrow("500");
  });
});

describe("a diagram for the PDF", () => {
  it("has its labels as SVG text, and leaves the chat's configuration in place", async () => {
    mermaid.render.mockResolvedValue({ svg: "<svg/>" });
    expect((await drawDiagramForPrint("flowchart LR")).tagName).toBe("svg");
    expect(mermaid.initialize.mock.calls[0][0]).toMatchObject({ htmlLabels: false, securityLevel: "strict" });
    expect(mermaid.initialize).toHaveBeenLastCalledWith(MERMAID_CONFIG);
  });

  it.each([
    [40, false],
    [75, true],
    [200, true],
    [310, true],
    [400, false],
  ])("marks today (at %i) only between a plan's first and last day", async (today, stays) => {
    mermaid.render.mockResolvedValue({
      svg: `<svg xmlns="http://www.w3.org/2000/svg"><rect class="task task0" x="75" y="0" width="100" height="20"/><rect class="task milestone task1" x="300" y="0" width="20" height="20"/><g class="today"><line x1="${today}" x2="${today}" class="today"/></g></svg>`,
    });
    const svg = await drawDiagramForPrint("gantt");
    expect(svg.querySelector("line.today") !== null).toBe(stays);
    expect(svg.querySelectorAll("rect.task")).toHaveLength(2);
  });

  describe("with dates under a plan", () => {
    const axis = (ticks: [number, string][]) => ({
      svg: `<svg xmlns="http://www.w3.org/2000/svg"><g class="grid">${ticks
        .map(([at, label]) => `<g class="tick" transform="translate(${at},0)"><line/><text>${label}</text></g>`)
        .join("")}</g></svg>`,
    });
    const day = (number: number) => `2027-01-${String(number).padStart(2, "0")}`;
    const daily = Array.from({ length: 24 }, (_, index): [number, string] => [index * 20, day(index + 1)]);
    const dates = async (code = "gantt") =>
      Array.from((await drawDiagramForPrint(code)).querySelectorAll(".tick text"), (text) => text.textContent);

    it("keeps the first and every n-th after it, so that none touch", async () => {
      mermaid.render.mockResolvedValueOnce(axis(daily));
      expect(await dates()).toEqual([1, 5, 9, 13, 17, 21].map(day));
      mermaid.render.mockResolvedValueOnce(axis([[0, day(4)], [90, day(11)], [180, day(18)]]));
      expect(await dates()).toEqual([4, 11, 18].map(day));
      expect(mermaid.render).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["uneven", [[0, "2026-12-29"], [40, "2026-12-31"], [60, day(1)], [100, day(3)]]],
      ["the same", [[0, day(1)], [90, day(1)], [180, day(2)]]],
    ] as [string, [number, string][]][])("are chosen among days when Mermaid's are %s", async (_, ticks) => {
      mermaid.render.mockResolvedValueOnce(axis(ticks)).mockResolvedValueOnce(axis(daily));
      expect(await dates("gantt\n  tickInterval 2day\n  a :1d")).toEqual([1, 5, 9, 13, 17, 21].map(day));
      expect(mermaid.initialize.mock.calls[1][0].gantt).toEqual({ useWidth: 720, tickInterval: "1day" });
      expect(mermaid.render.mock.calls[1][1]).not.toContain("tickInterval");
    });
  });

  it("restores the configuration after a diagram that does not draw, and goes on with the next", async () => {
    mermaid.render.mockRejectedValue(new Error("Parse error"));
    expect(await drawPdfDiagrams([{ id: "a", source: "x" }, { id: "b", source: "y" }])).toEqual([]);
    expect(mermaid.render).toHaveBeenCalledTimes(2);
    expect(mermaid.initialize).toHaveBeenLastCalledWith(MERMAID_CONFIG);
  });
});
