import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { stepPdfZoom } from "@/features/attachments/lib/pdfjs";

/** The widest a fitted page gets: a readable column, not a wall on a big screen. */
const MAX_FIT_WIDTH_PX = 832;
/** The space left and right of a fitted page (matches the page list's padding). */
const GUTTER_PX = 24;
const PHONE_GUTTER_PX = 12;

/**
 * The PDF viewer's layout state: the scroll area's width (pages fit it), the
 * zoom on top of that fit, which page is in view, and jumping to a page.
 *
 * `pageWidthPt` is a page's width at scale 1 (page 1's, standing in for all).
 * The returned `scale` is what every page renders at: fitted to the width,
 * times the zoom. Zooming keeps the same spot of the document in the middle
 * of the view instead of jumping to wherever the new scroll height lands.
 */
export function usePdfViewer(pageCount: number, pageWidthPt: number) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef<(HTMLElement | null)[]>([]);
  const anchorRef = useRef<number | null>(null);
  const [width, setWidth] = useState(0);
  // The scroll area as state too: the pages observe it, so they need it on render.
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [currentPage, setCurrentPage] = useState(1);

  // The scroll area's width, followed as the window or the panel resizes.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setScrollRoot(el);
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The backdrop shows around the pages: less of it on a phone.
  const gutterPx = width > 0 && width < 640 ? PHONE_GUTTER_PX : GUTTER_PX;
  const fitWidth = Math.max(0, Math.min(width - gutterPx * 2, MAX_FIT_WIDTH_PX));
  const scale = width > 0 && pageWidthPt > 0 ? (fitWidth / pageWidthPt) * zoom : 0;

  /** Records the document point at the middle of the view, to restore after a zoom. */
  const changeZoom = useCallback((direction: 1 | -1) => {
    const el = scrollRef.current;
    if (el && el.scrollHeight > 0) {
      anchorRef.current = (el.scrollTop + el.clientHeight / 2) / el.scrollHeight;
    }
    setZoom((current) => stepPdfZoom(current, direction));
  }, []);

  // After the pages took their new size, put the recorded point back in the middle.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const anchor = anchorRef.current;
    if (!el || anchor == null) return;
    anchorRef.current = null;
    el.scrollTop = anchor * el.scrollHeight - el.clientHeight / 2;
  }, [scale]);

  const registerPage = useCallback((index: number, el: HTMLElement | null) => {
    pageRefs.current[index] = el;
  }, []);

  // The page in view is the last one whose top passed 40% of the view's height.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const line = el.getBoundingClientRect().top + el.clientHeight * 0.4;
      let page = 1;
      pageRefs.current.forEach((pageEl, index) => {
        if (pageEl && pageEl.getBoundingClientRect().top <= line) page = index + 1;
      });
      setCurrentPage(page);
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [pageCount]);

  const goToPage = useCallback(
    (page: number) => {
      const el = scrollRef.current;
      const target = pageRefs.current[Math.min(Math.max(page, 1), pageCount) - 1];
      if (!el || !target) return;
      const top =
        target.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
      el.scrollTo({ top: top - gutterPx });
      setCurrentPage(Math.min(Math.max(page, 1), pageCount));
    },
    [gutterPx, pageCount],
  );

  return { scrollRef, scrollRoot, registerPage, scale, zoom, changeZoom, currentPage, goToPage, gutterPx };
}
