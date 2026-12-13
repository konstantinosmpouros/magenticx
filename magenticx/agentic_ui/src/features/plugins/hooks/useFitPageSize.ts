import { useCallback, useLayoutEffect, useState } from "react";

/**
 * How many items one page holds so a paged list fills its box exactly, with
 * no scrolling: whole rows of the list (or of a card grid) that fit the box's
 * height, times the grid's columns.
 *
 * Browse pins its page row to the bottom of the screen and gives the list
 * the space above it (`useFillAvailableHeight`), so the page size has to come
 * from that space rather than a fixed number: a tall window shows more rows,
 * a short one fewer, and a resize recounts. The box is measured, not
 * guessed: its height, the list's columns and row gap (read from the grid's
 * computed style, so the CSS breakpoints stay the one source), and the
 * height of the rows on screen, falling back to `rowHeight` before the first
 * row has rendered.
 *
 * @param rowHeight One row's height in px before a row can be measured.
 * @param minRows The fewest rows a page holds, however short the window.
 * @param content Changes whenever the rows on screen change (they arrive, or
 *        another page replaces them), so the rows are measured again.
 * @returns A callback ref for the list's box (it must hold the `ul`; it may
 *          mount after the hook's owner), and the page size (null until the
 *          first measure).
 */
export function useFitPageSize<T extends HTMLElement>(
  rowHeight: number,
  minRows: number,
  content: unknown,
) {
  const [box, ref] = useState<T | null>(null);
  const [size, setSize] = useState<number | null>(null);

  const measure = useCallback(() => {
    const list = box?.querySelector("ul");
    // Wait for the frame to take its height (`FitFrame` marks itself `data-sized`): before
    // that the box is only as tall as its rows, and a count from it would be wrong.
    if (!box || !list || !box.closest("[data-sized]")) return;
    const style = getComputedStyle(list);
    const columns =
      style.gridTemplateColumns === "none" ? 1 : style.gridTemplateColumns.split(" ").length;
    const gap = Number.parseFloat(style.rowGap) || 0;
    // The list's own border and padding take room from the rows.
    const chrome =
      (Number.parseFloat(style.borderTopWidth) || 0) +
      (Number.parseFloat(style.borderBottomWidth) || 0) +
      (Number.parseFloat(style.paddingTop) || 0) +
      (Number.parseFloat(style.paddingBottom) || 0);
    // The shortest row on screen: an opened skill row is taller and must not shrink the page.
    // Loading placeholders (aria-hidden) are not rows; until real rows arrive the stand-in height counts.
    const heights = Array.from(list.children)
      .filter((item) => item.getAttribute("aria-hidden") !== "true")
      .map((item) => item.getBoundingClientRect().height)
      .filter((h) => h > 0);
    const row = heights.length ? Math.min(...heights) : rowHeight;
    const rows = Math.max(minRows, Math.floor((box.clientHeight - chrome + gap) / (row + gap)));
    setSize(rows * columns);
  }, [box, rowHeight, minRows]);

  // Rows arrived or changed: measure them again.
  useLayoutEffect(measure, [measure, content]);

  useLayoutEffect(() => {
    if (!box) return;
    // The box resizes with the window and with what sits above it.
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [box, measure]);

  return { ref, size };
}
