import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";

import { pdfOutputScale } from "@/features/attachments/lib/pdfjs";

/** How far outside the view a page starts drawing (and stops being freed). */
const NEAR_MARGIN = "100% 0px";

/**
 * Draws one PDF page into `hostRef` when it comes near the view, and frees it
 * again when it scrolls far away, so a 300-page file costs a few canvases of
 * memory, not 300. A new `scale` (a zoom, a resize) redraws a page in view.
 *
 * Each draw goes into a fresh canvas that replaces the old one only when it is
 * finished, so zooming never flashes a blank page. Returns the page's size at
 * scale 1 once known (`null` until then: the caller sizes the slot from page 1).
 *
 * `scrollRoot` is the viewer's scroll area: observed against the window, a page
 * just below the fold would count as hidden (the scroll area clips it), and
 * the margin that draws it ahead of time would never apply.
 */
export function usePdfPageCanvas(
  doc: PDFDocumentProxy,
  pageNumber: number,
  scale: number,
  scrollRoot: HTMLElement | null,
) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const pageRef = useRef<PDFPageProxy | null>(null);
  const [near, setNear] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);

  // Near the view or not. Without IntersectionObserver every page counts as near.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => setNear(entries.some((entry) => entry.isIntersecting)),
      { root: scrollRoot, rootMargin: NEAR_MARGIN },
    );
    observer.observe(host);
    return () => observer.disconnect();
  }, [scrollRoot]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (!near || scale <= 0) {
      // Far away: give the canvas memory back; it is redrawn on the way back.
      for (const canvas of host.querySelectorAll("canvas")) {
        canvas.width = 0;
        canvas.height = 0;
      }
      host.replaceChildren();
      return;
    }

    let cancelled = false;
    let task: RenderTask | null = null;

    const draw = async () => {
      const page = pageRef.current ?? (await doc.getPage(pageNumber));
      if (cancelled) return;
      pageRef.current = page;
      const base = page.getViewport({ scale: 1 });
      setSize((current) =>
        current && current.width === base.width && current.height === base.height
          ? current
          : { width: base.width, height: base.height },
      );

      const viewport = page.getViewport({ scale });
      const outputScale = pdfOutputScale(
        viewport.width,
        viewport.height,
        window.devicePixelRatio,
      );
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width * outputScale);
      canvas.height = Math.floor(viewport.height * outputScale);
      canvas.className = "block h-full w-full";
      canvas.setAttribute("aria-hidden", "true");

      task = page.render({
        canvas,
        viewport,
        transform: outputScale === 1 ? undefined : [outputScale, 0, 0, outputScale, 0, 0],
      });
      await task.promise;
      if (!cancelled) host.replaceChildren(canvas);
    };

    draw().catch(() => {
      // A cancelled draw (zoom, scroll away, close) rejects; the next one takes over.
    });

    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, near, pageNumber, scale]);

  return { hostRef, size };
}
