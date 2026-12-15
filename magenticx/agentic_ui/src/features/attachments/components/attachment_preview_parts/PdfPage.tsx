import * as React from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useTranslation } from "react-i18next";

import { usePdfPageCanvas } from "@/features/attachments/hooks/usePdfPageCanvas";

type PdfPageProps = {
  doc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  /** Page 1's size at scale 1: this page's slot until its own size is known. */
  fallbackSize: { width: number; height: number };
  register: (index: number, el: HTMLElement | null) => void;
  /** The viewer's scroll area: what "near the view" is measured against. */
  scrollRoot: HTMLElement | null;
};

/**
 * One page of the PDF: a sheet of paper on the viewer's backdrop. The slot is
 * sized before the page is drawn, so the scroll height is right from the start
 * and pages far from the view cost nothing until they are reached.
 */
export const PdfPage = React.memo(function PdfPage({
  doc,
  pageNumber,
  scale,
  fallbackSize,
  register,
  scrollRoot,
}: PdfPageProps) {
  const { t } = useTranslation("attachments");
  const { hostRef, size } = usePdfPageCanvas(doc, pageNumber, scale, scrollRoot);
  const { width, height } = size ?? fallbackSize;
  const index = pageNumber - 1;

  const setRef = React.useCallback(
    (el: HTMLDivElement | null) => {
      hostRef.current = el;
      register(index, el);
    },
    [hostRef, index, register],
  );

  return (
    <div
      ref={setRef}
      role="img"
      aria-label={t("preview.page", { page: pageNumber })}
      data-page={pageNumber}
      // PDF pages are paper: white in both themes, like any document viewer.
      className="shrink-0 overflow-hidden rounded-[3px] bg-white shadow-[0_1px_2px_hsl(var(--foreground)/0.08),0_8px_28px_-10px_hsl(var(--foreground)/0.28)] ring-1 ring-border/40"
      style={{ width: Math.floor(width * scale), height: Math.floor(height * scale) }}
    />
  );
});
