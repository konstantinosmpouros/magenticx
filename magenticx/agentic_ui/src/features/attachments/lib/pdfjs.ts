/**
 * The file preview's PDF engine: pdf.js, loaded on demand.
 *
 * PDFs (and Office files the server renders to PDF) are drawn by pdf.js onto
 * canvases instead of the browser's built-in viewer, so the preview looks the
 * same in every browser and in both themes. pdf.js is ~470 KB plus a 1.2 MB
 * worker, so neither is in any first-load chunk: both arrive through the
 * dynamic imports below the first time a PDF is opened.
 *
 * Safety: the bytes are handed over as data (never a URL the page navigates
 * to), XFA forms are off, and only the core display API is used — PDF
 * JavaScript runs solely in pdf.js's separate scripting sandbox
 * (`pdf.sandbox.mjs`), which is never loaded here. pdf.js 6 removed the
 * `isEvalSupported` option together with its last `eval` / `new Function`
 * code path, so there is nothing left to switch off there.
 */
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { DocumentInitParameters } from "pdfjs-dist/types/src/display/api";

type PdfjsModule = typeof import("pdfjs-dist");

let pdfjsPromise: Promise<PdfjsModule> | null = null;

/** pdf.js with its worker configured; fetched once, retried after a failure. */
function loadPdfjs(): Promise<PdfjsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = Promise.all([
      import("pdfjs-dist"),
      // Vite emits the worker as its own file and hands back its URL.
      import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
    ]).then(
      ([pdfjs, worker]) => {
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
        return pdfjs;
      },
      (error: unknown) => {
        // A failed chunk download (offline, a new release) must not stick.
        pdfjsPromise = null;
        throw error;
      },
    );
  }
  return pdfjsPromise;
}

/** The options every preview opens a PDF with (see the module note on safety). */
export function pdfDocumentParams(data: Uint8Array): DocumentInitParameters {
  return {
    data,
    enableXfa: false,
    // Pages render on the main thread: no second renderer worker to host.
    disableWorkerRendering: true,
    // Office renders embed their fonts; a PDF that does not falls back to
    // system fonts instead of fetching pdf.js's standard-font files.
    useSystemFonts: true,
  };
}

/** An opened PDF and the way to let it go (stops the worker's parse too). */
export type PdfHandle = {
  promise: Promise<PDFDocumentProxy>;
  destroy: () => void;
};

/** Opens a PDF from its bytes. `destroy` is safe to call at any point. */
export function openPdfDocument(data: Blob): PdfHandle {
  let destroyed = false;
  let destroyTask: (() => void) | null = null;

  const promise = (async () => {
    const [pdfjs, buffer] = await Promise.all([loadPdfjs(), data.arrayBuffer()]);
    if (destroyed) throw new Error("PDF preview closed.");
    const task = pdfjs.getDocument(pdfDocumentParams(new Uint8Array(buffer)));
    destroyTask = () => void task.destroy();
    return task.promise;
  })();

  return {
    promise,
    destroy: () => {
      destroyed = true;
      destroyTask?.();
    },
  };
}

/** The zoom steps the toolbar walks through; 1 is the page fitted to the width. */
export const PDF_ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;

/** The next zoom step up (`direction` 1) or down (-1) from `zoom`. */
export function stepPdfZoom(zoom: number, direction: 1 | -1): number {
  if (direction > 0) return PDF_ZOOM_STEPS.find((step) => step > zoom + 1e-6) ?? zoom;
  return [...PDF_ZOOM_STEPS].reverse().find((step) => step < zoom - 1e-6) ?? zoom;
}

/**
 * The canvas resolution for a page drawn `cssWidth × cssHeight` CSS pixels:
 * the screen's pixel ratio, lowered when the canvas would pass ~16.7 M pixels
 * (browsers refuse or blank larger canvases, and zoomed pages get big).
 */
export function pdfOutputScale(cssWidth: number, cssHeight: number, pixelRatio: number): number {
  const MAX_CANVAS_PIXELS = 16_777_216;
  const area = cssWidth * cssHeight;
  if (area <= 0) return 1;
  return Math.max(0.5, Math.min(pixelRatio || 1, Math.sqrt(MAX_CANVAS_PIXELS / area)));
}
