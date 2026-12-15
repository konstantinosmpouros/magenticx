import { useEffect, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";

import { i18n } from "@/shared/lib/i18n";
import { openPdfDocument } from "@/features/attachments/lib/pdfjs";

export type PdfDocumentState =
  | { status: "loading" }
  | { status: "error"; error: string }
  | {
      status: "ready";
      doc: PDFDocumentProxy;
      /** Page 1's size at scale 1, in PDF points: every page's placeholder until its own is known. */
      firstPageSize: { width: number; height: number };
    };

/**
 * Opens a PDF from its bytes with pdf.js and keeps it open while `data` is
 * shown. A new `data` (another file) or unmounting destroys the document, which
 * also stops the worker's work on it, so a closed preview leaves nothing
 * behind.
 */
export function usePdfDocument(data: Blob): PdfDocumentState {
  const [state, setState] = useState<PdfDocumentState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    const handle = openPdfDocument(data);

    handle.promise
      .then(async (doc) => {
        const page = await doc.getPage(1);
        const viewport = page.getViewport({ scale: 1 });
        if (!cancelled) {
          setState({
            status: "ready",
            doc,
            firstPageSize: { width: viewport.width, height: viewport.height },
          });
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message =
          error instanceof Error && error.name === "PasswordException"
            ? i18n.t("attachments:preview.pdfPassword")
            : i18n.t("attachments:preview.pdfFailed");
        setState({ status: "error", error: message });
      });

    return () => {
      cancelled = true;
      handle.destroy();
    };
  }, [data]);

  return state;
}
