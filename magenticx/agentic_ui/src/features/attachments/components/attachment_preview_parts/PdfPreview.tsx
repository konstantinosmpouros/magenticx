import * as React from "react";
import { useTranslation } from "react-i18next";
import type { PDFDocumentProxy } from "pdfjs-dist";

import { usePdfDocument } from "@/features/attachments/hooks/usePdfDocument";
import { usePdfViewer } from "@/features/attachments/hooks/usePdfViewer";
import { PdfPage } from "./PdfPage";
import { PdfToolbar } from "./PdfToolbar";
import { PreviewLoading, PreviewMessage } from "./PreviewChrome";

/*
 * Built here rather than taken from a library: the ready-made React PDF
 * viewers wrap pdf.js in their own chrome and CSS; the preview needs only
 * pages on the panel's backdrop and one pill of controls in the app's style,
 * which is a thin layer over pdf.js itself.
 */

type PdfPreviewProps = {
  name: string;
  /** The PDF's bytes, typed `application/pdf` by the caller. */
  data: Blob;
  /** Told the page count once the file is open (the header shows it). */
  onPageCount?: (pages: number) => void;
};

/**
 * A PDF (or an Office file the server rendered to PDF), drawn by pdf.js: the
 * pages stacked on a quiet backdrop, fitted to the width, with a floating
 * page / zoom pill.
 */
export function PdfPreview({ name, data, onPageCount }: PdfPreviewProps) {
  const { t } = useTranslation("attachments");
  const state = usePdfDocument(data);
  const pageCount = state.status === "ready" ? state.doc.numPages : null;

  React.useEffect(() => {
    if (pageCount) onPageCount?.(pageCount);
  }, [onPageCount, pageCount]);

  return (
    <div className="relative h-full bg-muted/30" aria-label={name} role="document">
      {state.status === "loading" ? <PreviewLoading label={t("preview.openingPdf")} /> : null}
      {state.status === "error" ? (
        <PreviewMessage title={t("preview.unavailable")} description={state.error} tone="error" />
      ) : null}
      {state.status === "ready" ? (
        <PdfPages doc={state.doc} firstPageSize={state.firstPageSize} />
      ) : null}
    </div>
  );
}

function PdfPages({
  doc,
  firstPageSize,
}: {
  doc: PDFDocumentProxy;
  firstPageSize: { width: number; height: number };
}) {
  const viewer = usePdfViewer(doc.numPages, firstPageSize.width);
  const pageNumbers = React.useMemo(
    () => Array.from({ length: doc.numPages }, (_, index) => index + 1),
    [doc.numPages],
  );

  return (
    <>
      <div ref={viewer.scrollRef} className="h-full overflow-auto overscroll-contain">
        {/* w-max + min-w-full: centred when it fits, scrollable sideways when zoomed in. */}
        <div
          className="mx-auto flex w-max min-w-full flex-col items-center gap-4 pb-20 sm:gap-6"
          style={{ paddingTop: viewer.gutterPx, paddingInline: viewer.gutterPx }}
        >
          {viewer.scale > 0
            ? pageNumbers.map((pageNumber) => (
                <PdfPage
                  key={pageNumber}
                  doc={doc}
                  pageNumber={pageNumber}
                  scale={viewer.scale}
                  fallbackSize={firstPageSize}
                  register={viewer.registerPage}
                  scrollRoot={viewer.scrollRoot}
                />
              ))
            : null}
        </div>
      </div>
      <PdfToolbar
        currentPage={viewer.currentPage}
        pageCount={doc.numPages}
        zoom={viewer.zoom}
        onPage={viewer.goToPage}
        onZoom={viewer.changeZoom}
      />
    </>
  );
}
