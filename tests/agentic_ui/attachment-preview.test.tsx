// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The file preview (one surface: header row, then the file).
 *
 * Pinned: the header names the file with "type · size" (no MIME) and, for a
 * PDF, its page count; Copy sits in the header for text files only and copies
 * the file's text; a PDF is handed to pdf.js as bytes typed application/pdf
 * (never a URL), opened with XFA off, drawn page by page, and driven by the
 * floating pill (page n / N, zoom steps); the dialog is labelled by the file
 * name, takes focus, and Escape closes it. pdf.js itself is mocked: the test
 * DOM has no canvas.
 *
 * An Excel workbook is drawn as a spreadsheet from its own bytes (the parser
 * worker is mocked: the test DOM runs no workers): formatted values in the
 * grid, sheet tabs that switch the grid, "Excel · size · N sheets" in the
 * header, only safe links, and the server's PDF render when parsing fails.
 */

const { api, pdf, sheets } = vi.hoisted(() => ({
  sheets: { parseWorkbook: vi.fn() },
  api: {
    fetchAttachmentPreviewBlob: vi.fn(),
    fetchAttachmentPreviewPdf: vi.fn(),
    fetchDocxPreviewToken: vi.fn(),
  },
  pdf: { openPdfDocument: vi.fn(), render: vi.fn() },
}));
vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  ...api,
}));
vi.mock("@/features/attachments/lib/pdfjs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/attachments/lib/pdfjs")>()),
  openPdfDocument: pdf.openPdfDocument,
}));

vi.mock("@/features/attachments/lib/workbookParser", () => ({ parseWorkbook: sheets.parseWorkbook }));

import AttachmentPreviewPanel from "@/features/attachments/components/AttachmentPreviewPanel";
import { pdfDocumentParams, stepPdfZoom } from "@/features/attachments/lib/pdfjs";
import {
  cellKey,
  columnName,
  safeSheetLink,
  type SheetCell,
  type SheetModel,
  type WorkbookModel,
} from "@/features/attachments/lib/workbookModel";
import {
  fillOnSurface,
  readableOnSurface,
  resolveFileColor,
  parseThemePalette,
} from "@/features/attachments/lib/workbookColors";
import { assertZipWithinBudget } from "@/features/attachments/lib/zipBudget";

/** A three-page, US-letter-ish document as pdf.js would hand it back. */
function fakePdf(numPages = 3) {
  return {
    numPages,
    getPage: vi.fn(async () => ({
      getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
      render: pdf.render,
    })),
  };
}

/** Every observed element is in view at once: the test DOM has no layout. */
class InViewObserver {
  constructor(private callback: IntersectionObserverCallback) {}
  observe(target: Element) {
    this.callback(
      [{ isIntersecting: true, target } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
  disconnect() {}
  unobserve() {}
  takeRecords() {
    return [];
  }
}

const renderPanel = (attachment: Record<string, unknown>, onClose = vi.fn()) =>
  render(
    <AttachmentPreviewPanel
      preview={{ attachment, message: { id: "msg-1" } }}
      userId="user-1"
      conversationId="conv-1"
      onClose={onClose}
      onDownload={vi.fn()}
    />,
  );

const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");

beforeEach(() => {
  for (const fn of [...Object.values(api), ...Object.values(pdf), ...Object.values(sheets)]) fn.mockReset();
  pdf.render.mockImplementation(() => ({ promise: Promise.resolve(), cancel: vi.fn() }));
  vi.stubGlobal("IntersectionObserver", InViewObserver);
  // The viewer fits pages to its width; the test DOM measures everything as 0.
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (originalClientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", originalClientWidth);
});

describe("PDF preview", () => {
  const pdfAttachment = { id: "att-1", name: "report.pdf", mime: "application/pdf", blobId: "blob-1", size: 4096 };

  it("hands pdf.js the bytes typed as a PDF and shows the pages with their count", async () => {
    // Stored as HTML: the preview still only ever treats the bytes as a PDF.
    api.fetchAttachmentPreviewBlob.mockResolvedValue(new Blob(["<script>"], { type: "text/html" }));
    pdf.openPdfDocument.mockReturnValue({ promise: Promise.resolve(fakePdf()), destroy: vi.fn() });
    renderPanel(pdfAttachment);

    await waitFor(() => expect(pdf.openPdfDocument).toHaveBeenCalledTimes(1));
    expect((pdf.openPdfDocument.mock.calls[0][0] as Blob).type).toBe("application/pdf");

    expect(await screen.findAllByRole("img", { name: /^Page \d$/ })).toHaveLength(3);
    expect(screen.getByText("PDF · 4.0 KB · 3 pages")).toBeInTheDocument();
    await waitFor(() => expect(pdf.render).toHaveBeenCalled());
    // No Copy for a PDF.
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
  });

  it("drives pages and zoom from the floating toolbar", async () => {
    api.fetchAttachmentPreviewBlob.mockResolvedValue(new Blob(["%PDF"]));
    pdf.openPdfDocument.mockReturnValue({ promise: Promise.resolve(fakePdf()), destroy: vi.fn() });
    renderPanel(pdfAttachment);

    const toolbar = await screen.findByRole("toolbar", { name: "PDF controls" });
    expect(within(toolbar).getByText("1 / 3")).toBeInTheDocument();
    expect(within(toolbar).getByRole("button", { name: "Previous page" })).toBeDisabled();

    fireEvent.click(within(toolbar).getByRole("button", { name: "Next page" }));
    expect(within(toolbar).getByText("2 / 3")).toBeInTheDocument();

    expect(within(toolbar).getByText("100%")).toBeInTheDocument();
    fireEvent.click(within(toolbar).getByRole("button", { name: "Zoom in" }));
    expect(within(toolbar).getByText("125%")).toBeInTheDocument();
    fireEvent.click(within(toolbar).getByRole("button", { name: "Zoom out" }));
    fireEvent.click(within(toolbar).getByRole("button", { name: "Zoom out" }));
    expect(within(toolbar).getByText("75%")).toBeInTheDocument();
  });

  it("says so when pdf.js cannot open the file, and lets it go on close", async () => {
    api.fetchAttachmentPreviewBlob.mockResolvedValue(new Blob(["not a pdf"]));
    const destroy = vi.fn();
    pdf.openPdfDocument.mockImplementation(() => ({ promise: Promise.reject(new Error("bad")), destroy }));
    const { unmount } = renderPanel(pdfAttachment);

    expect(await screen.findByText("This PDF could not be opened.")).toBeInTheDocument();
    unmount();
    expect(destroy).toHaveBeenCalled();
  });
});

describe("text preview", () => {
  it("shows the markdown as a document, with Copy in the header", async () => {
    const text = "# My Name\n\nChatGPT";
    api.fetchAttachmentPreviewBlob.mockResolvedValue(new Blob([text], { type: "text/markdown" }));
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    renderPanel({ id: "att-2", name: "my-name.md", mime: "text/markdown", blobId: "blob-2", size: 19 });

    expect(await screen.findByRole("heading", { name: "My Name" })).toBeInTheDocument();
    expect(screen.getByText("Markdown · 19 B")).toBeInTheDocument();
    // The old inner card's label row is gone.
    expect(screen.queryByText(/^markdown$/i)).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    });
    expect(writeText).toHaveBeenCalledWith(text);
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  it("is a labelled dialog that takes focus and closes on Escape", async () => {
    api.fetchAttachmentPreviewBlob.mockResolvedValue(new Blob(["a,b\n1,2"], { type: "text/csv" }));
    const onClose = vi.fn();
    renderPanel({ id: "att-3", name: "data.csv", mime: "text/csv", blobId: "blob-3", size: 7 }, onClose);

    const dialog = await screen.findByRole("dialog", { name: "data.csv" });
    await waitFor(() => expect(dialog).toHaveFocus());
    expect(await screen.findByRole("columnheader", { name: "a" })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("pdf.js setup", () => {
  it("opens PDFs from bytes with XFA off", () => {
    const data = new Uint8Array([37, 80, 68, 70]);
    const params = pdfDocumentParams(data);
    expect(params.data).toBe(data);
    expect(params.url).toBeUndefined();
    expect(params.enableXfa).toBe(false);
  });

  it("steps the zoom through the toolbar's stops and stays at the ends", () => {
    expect(stepPdfZoom(1, 1)).toBe(1.25);
    expect(stepPdfZoom(1, -1)).toBe(0.75);
    expect(stepPdfZoom(3, 1)).toBe(3);
    expect(stepPdfZoom(0.5, -1)).toBe(0.5);
  });
});

/** A small sheet as the parser would hand it back. */
function fakeSheet(name: string, values: Record<string, SheetCell>): SheetModel {
  const cells = new Map<number, SheetCell>();
  for (const [address, cell] of Object.entries(values)) {
    const match = /^([A-Z])(\d+)$/.exec(address)!;
    cells.set(cellKey(Number(match[2]) - 1, match[1].charCodeAt(0) - 65), cell);
  }
  return {
    name,
    rowCount: 10,
    colCount: 5,
    totalRows: 3,
    totalCols: 3,
    colWidths: Array(5).fill(64),
    rowHeights: Array(10).fill(20),
    frozenRows: 0,
    frozenCols: 0,
    showGridLines: true,
    merges: [],
    cells,
  };
}

const fakeWorkbook = (): WorkbookModel => ({
  styles: [{ bold: true }],
  sheets: [
    fakeSheet("Roadmap", {
      A1: { text: "Phase", kind: "s", style: 0 },
      B1: { text: "Start", kind: "s", style: 0 },
      A2: { text: "Fundamentals", kind: "s" },
      B2: { text: "01 Jan 2026", kind: "n" },
      C2: { text: "25.0%", kind: "n" },
      A3: { text: "Docs", kind: "s", link: "https://learn.microsoft.com/" },
      B3: { text: "Bad link", kind: "s", link: "javascript:alert(1)" },
    }),
    fakeSheet("Budget", { A1: { text: "Licences", kind: "s" }, B1: { text: "$999.00", kind: "n" } }),
    fakeSheet("Notes", {}),
  ],
});

describe("spreadsheet preview", () => {
  const xlsx = {
    id: "att-9",
    name: "roadmap.xlsx",
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    blobId: "blob-9",
    size: 23_450,
  };

  it("parses the original bytes and draws the grid with its formatted values", async () => {
    const bytes = new Blob(["PK"]);
    api.fetchAttachmentPreviewBlob.mockResolvedValue(bytes);
    sheets.parseWorkbook.mockResolvedValue(fakeWorkbook());
    renderPanel(xlsx);

    expect(await screen.findByText("Fundamentals")).toBeInTheDocument();
    expect(sheets.parseWorkbook.mock.calls[0][0]).toBe(bytes);
    expect(api.fetchAttachmentPreviewBlob).toHaveBeenCalledWith({
      userId: "user-1",
      conversationId: "conv-1",
      messageId: "msg-1",
      blobId: "blob-9",
    });
    // No server render when the browser could draw it.
    expect(api.fetchAttachmentPreviewPdf).not.toHaveBeenCalled();
    expect(screen.getByText("01 Jan 2026")).toBeInTheDocument();
    expect(screen.getByText("25.0%")).toBeInTheDocument();
    expect(screen.getByText("Excel · 22.9 KB · 3 sheets")).toBeInTheDocument();
    // Column letters and row numbers frame it.
    const region = screen.getByRole("region", { name: "Sheet Roadmap" });
    expect(within(region).getByText("A")).toBeInTheDocument();
    expect(within(region).getByText("1")).toBeInTheDocument();
    // Links open safely; any other scheme is plain text.
    const link = screen.getByRole("link", { name: "Docs" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.queryByRole("link", { name: "Bad link" })).toBeNull();
    expect(screen.getByText("Bad link")).toBeInTheDocument();
  });

  it("switches sheets from the tabs and zooms", async () => {
    api.fetchAttachmentPreviewBlob.mockResolvedValue(new Blob(["PK"]));
    sheets.parseWorkbook.mockResolvedValue(fakeWorkbook());
    renderPanel(xlsx);

    const tablist = await screen.findByRole("tablist", { name: "Sheets" });
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Roadmap", "Budget", "Notes"]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");

    fireEvent.click(tabs[1]);
    expect(await screen.findByText("Licences")).toBeInTheDocument();
    expect(screen.getByText("$999.00")).toBeInTheDocument();
    expect(screen.queryByText("Fundamentals")).toBeNull();
    expect(within(tablist).getByRole("tab", { name: "Budget" })).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(within(tablist).getByRole("tab", { name: "Budget" }), { key: "ArrowRight" });
    expect(within(tablist).getByRole("tab", { name: "Notes" })).toHaveAttribute("aria-selected", "true");

    const zoom = screen.getByRole("toolbar", { name: "Zoom" });
    expect(within(zoom).getByText("100%")).toBeInTheDocument();
    fireEvent.click(within(zoom).getByRole("button", { name: "Zoom in" }));
    expect(within(zoom).getByText("125%")).toBeInTheDocument();
  });

  it("falls back to the server's PDF render when the workbook cannot be parsed", async () => {
    api.fetchAttachmentPreviewBlob.mockResolvedValue(new Blob(["not a zip"]));
    sheets.parseWorkbook.mockRejectedValue(new Error("Not a workbook archive."));
    api.fetchAttachmentPreviewPdf.mockResolvedValue(new Blob(["%PDF"]));
    pdf.openPdfDocument.mockReturnValue({ promise: Promise.resolve(fakePdf(2)), destroy: vi.fn() });
    renderPanel(xlsx);

    await waitFor(() => expect(api.fetchAttachmentPreviewPdf).toHaveBeenCalledWith("user-1", "att-9"));
    expect(await screen.findAllByRole("img", { name: /^Page \d$/ })).toHaveLength(2);
    expect(screen.getByText("Excel · 22.9 KB · 2 pages")).toBeInTheDocument();
    expect(screen.queryByRole("tablist", { name: "Sheets" })).toBeNull();
  });
});

describe("spreadsheet helpers", () => {
  it("names columns like Excel", () => {
    expect([0, 25, 26, 701, 702].map(columnName)).toEqual(["A", "Z", "AA", "ZZ", "AAA"]);
  });

  it("lets only http(s) and mailto links through", () => {
    expect(safeSheetLink("https://example.com/a")).toBe("https://example.com/a");
    expect(safeSheetLink("mailto:a@b.co")).toBe("mailto:a@b.co");
    expect(safeSheetLink("javascript:alert(1)")).toBeUndefined();
    expect(safeSheetLink(" JaVaScRiPt:alert(1)")).toBeUndefined();
    expect(safeSheetLink("data:text/html,<script>")).toBeUndefined();
    expect(safeSheetLink("#Sheet2!A1")).toBeUndefined();
  });
});

/** A zip holding nothing but a central directory whose entries declare `sizes`. */
function zipWithDeclaredSizes(sizes: number[]): ArrayBuffer {
  const dir = sizes.length * 46;
  const buffer = new ArrayBuffer(dir + 22);
  const view = new DataView(buffer);
  sizes.forEach((size, i) => {
    view.setUint32(i * 46, 0x02014b50, true);
    view.setUint32(i * 46 + 24, size, true);
  });
  view.setUint32(dir, 0x06054b50, true);
  view.setUint16(dir + 10, sizes.length, true);
  view.setUint32(dir + 16, 0, true);
  return buffer;
}

describe("workbook parsing guards and colours", () => {
  it("refuses archives that are not zips or would inflate past the budget", () => {
    expect(() => assertZipWithinBudget(new TextEncoder().encode("not a zip at all, just text").buffer)).toThrow();
    expect(() => assertZipWithinBudget(zipWithDeclaredSizes([1_000, 2_000]))).not.toThrow();
    expect(() => assertZipWithinBudget(zipWithDeclaredSizes([300 * 1024 * 1024, 300 * 1024 * 1024]))).toThrow(
      /too large/,
    );
    expect(() => assertZipWithinBudget(zipWithDeclaredSizes([0xffffffff]))).toThrow(/ZIP64/);
  });

  it("resolves theme colours with tints and keeps them readable on a dark sheet", () => {
    const palette = parseThemePalette('<a:dk2><a:srgbClr val="112233"/></a:dk2>');
    expect(resolveFileColor({ theme: 3 }, palette)).toBe("#112233");
    expect(resolveFileColor({ argb: "FF1F4E78" }, palette)).toBe("#1f4e78");
    expect(resolveFileColor({ theme: 0, tint: -0.5 }, palette)).toBe("#808080");
    // Untouched on a light sheet, lifted on a dark one.
    expect(readableOnSurface("#1f2937", [255, 255, 255])).toBe("#1f2937");
    expect(readableOnSurface("#1f2937", [10, 10, 10])).not.toBe("#1f2937");
    // Pale fills sink on a dark sheet; strong ones stay.
    expect(fillOnSurface("#d9eaf7", [10, 10, 10]).sunk).toBe(true);
    expect(fillOnSurface("#17365d", [10, 10, 10])).toEqual({ hex: "#17365d", sunk: false });
    expect(fillOnSurface("#d9eaf7", [255, 255, 255]).sunk).toBe(false);
  });
});
