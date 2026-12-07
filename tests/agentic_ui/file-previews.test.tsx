// @vitest-environment happy-dom
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { filePreviewKind, fileTypeOf } from "@/shared/lib/fileKind";
import { SheetGridSchema } from "@/shared/lib/schemas";
import { ThumbnailStore } from "@/shared/lib/thumbnailStore";
import type { SheetGrid, ThumbnailFile } from "@/shared/lib/types";
import { FileSheetGrid } from "@/shared/ui/file-sheet-grid";

/**
 * How each kind of file previews on the Artifacts page and in the chat's
 * tiles (`filePreviewKind`), and the workbook grid snippet (`FileSheetGrid`):
 * a tiny spreadsheet of the first sheet's corner, from the bridge's
 * `kind=grid` thumbnail route, with the icon tile as its fallback.
 */
const kind = (name: string, mime = "application/octet-stream") => filePreviewKind(fileTypeOf(mime, name), mime, name);

describe("filePreviewKind", () => {
  it.each([
    ["photo.png", "image/png", { thumbnail: "image", snippet: null, grid: false }],
    ["logo.svg", "image/svg+xml", { thumbnail: null, snippet: null, grid: false }],
    ["report.pdf", "application/pdf", { thumbnail: "page", snippet: null, grid: false }],
    ["brief.docx", "application/octet-stream", { thumbnail: "page", snippet: null, grid: false }],
    ["brief.odt", "application/vnd.oasis.opendocument.text", { thumbnail: "page", snippet: null, grid: false }],
    ["deck.pptx", "application/octet-stream", { thumbnail: "slide", snippet: null, grid: false }],
    ["deck.odp", "application/octet-stream", { thumbnail: "slide", snippet: null, grid: false }],
    ["budget.xlsx", "application/octet-stream", { thumbnail: null, snippet: null, grid: true }],
    ["macros.xlsm", "application/octet-stream", { thumbnail: null, snippet: null, grid: true }],
    ["rows.csv", "text/csv", { thumbnail: null, snippet: "raw", grid: false }],
    ["notes.md", "text/markdown", { thumbnail: null, snippet: "prose", grid: false }],
    // No converter or cheap safe reader for the legacy formats: the icon tile.
    ["legacy.doc", "application/msword", { thumbnail: null, snippet: null, grid: false }],
    ["legacy.ppt", "application/vnd.ms-powerpoint", { thumbnail: null, snippet: null, grid: false }],
    ["letter.rtf", "application/rtf", { thumbnail: null, snippet: null, grid: false }],
    ["old.xls", "application/vnd.ms-excel", { thumbnail: null, snippet: null, grid: false }],
    ["calc.ods", "application/vnd.oasis.opendocument.spreadsheet", { thumbnail: null, snippet: null, grid: false }],
    ["bundle.zip", "application/zip", { thumbnail: null, snippet: null, grid: false }],
  ])("%s (%s)", (name, mime, expected) => {
    expect(kind(name, mime)).toEqual(expected);
  });

  it("goes by the MIME type only when the name has no extension of its own, as the bridge does", () => {
    const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    const xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    expect(kind("brief", docx).thumbnail).toBe("page");
    expect(kind("budget", xlsx).grid).toBe(true);
    // A workbook's extension wins over a Word MIME type: not a page.
    expect(kind("budget.xlsx", docx)).toEqual({ thumbnail: null, snippet: null, grid: true });
  });
});

describe("the sheet grid contract", () => {
  it("accepts the bridge's bounded rows and refuses anything past them", () => {
    expect(SheetGridSchema.parse({ rows: [["a", "b"]], extra: 1 })).toEqual({ rows: [["a", "b"]] });
    expect(() => SheetGridSchema.parse({ rows: Array.from({ length: 9 }, () => ["x"]) })).toThrow();
    expect(() => SheetGridSchema.parse({ rows: [["1", "2", "3", "4", "5", "6"]] })).toThrow();
    expect(() => SheetGridSchema.parse({ rows: [["x".repeat(41)]] })).toThrow();
    expect(() => SheetGridSchema.parse({ rows: [[1]] })).toThrow();
  });
});

describe("FileSheetGrid", () => {
  const file: ThumbnailFile = { attachmentId: "x-1", name: "budget.xlsx", mime: "application/octet-stream" };
  const storeWith = (grid: () => Promise<SheetGrid>) =>
    new ThumbnailStore({ image: vi.fn(), text: vi.fn(), grid: vi.fn(grid) });

  beforeEach(() => vi.stubGlobal("IntersectionObserver", undefined));
  afterEach(() => vi.unstubAllGlobals());

  it("draws the corner as a spreadsheet: letters, row numbers, a bold header, numbers to the right", async () => {
    const store = storeWith(async () => ({ rows: [["Region", "Sales"], ["North", "1,200"], ["South", "<b>x</b>"]] }));
    const { container } = render(<FileSheetGrid file={file} store={store} fallback={<span>icon</span>} />);

    expect(container.querySelector("[data-sheet-grid]")).toHaveAttribute("data-thumbnail-state", "loading");
    expect(container.querySelector(".loading-skeleton")).not.toBeNull();
    expect(await screen.findByText("North")).toBeInTheDocument();
    expect(container.querySelector("[data-sheet-grid]")).toHaveAttribute("data-thumbnail-state", "ready");
    expect(screen.getByText("Region")).toHaveClass("font-semibold");
    expect(screen.getByText("1,200")).toHaveClass("text-right");
    expect(screen.getByText("North")).toHaveClass("text-left");
    // Column letters for the columns there are, and row numbers.
    expect(screen.getByText("A")).toBeInTheDocument();
    expect(screen.getByText("B")).toBeInTheDocument();
    expect(screen.queryByText("C")).toBeNull();
    expect(screen.getByText("3")).toBeInTheDocument();
    // Cells are text, never markup.
    expect(screen.getByText("<b>x</b>")).toBeInTheDocument();
    expect(container.querySelector("b")).toBeNull();
  });

  it("drops the row numbers in a compact chat tile", async () => {
    const store = storeWith(async () => ({ rows: [["Region"], ["North"]] }));
    render(<FileSheetGrid file={file} store={store} fallback={<span>icon</span>} compact />);
    expect(await screen.findByText("North")).toBeInTheDocument();
    expect(screen.queryByText("1")).toBeNull();
  });

  it.each([
    ["fails", () => Promise.reject(new Error("415"))],
    ["is empty", () => Promise.resolve({ rows: [] })],
  ])("keeps the icon tile when the grid %s", async (_label, grid) => {
    const store = storeWith(grid as () => Promise<SheetGrid>);
    render(<FileSheetGrid file={file} store={store} fallback={<span>icon</span>} />);
    await waitFor(() => expect(screen.getByText("icon")).toBeInTheDocument());
  });
});
