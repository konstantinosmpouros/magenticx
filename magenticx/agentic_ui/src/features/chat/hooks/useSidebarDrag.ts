import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * Dragging in the sidebar: a chat or a workflow onto a section, a group's
 * heading to another place among the groups.
 *
 * Pointer events rather than the browser's own drag and drop: the rows are
 * buttons, which not every browser lets be dragged. A mouse only — a finger
 * scrolls the list, and moves a chat from its menu. A press becomes a drag after
 * a few pixels, so a click stays a click; Escape gives up.
 */
export type SidebarDragItem = { kind: "conversation" | "workflow" | "group"; id: string; label: string };
/** The section under the pointer (its `data-drop-section`), and which half of it. */
export type SidebarDragOver = { section: string; half: "upper" | "lower" };

/** How far the pointer moves before a press is a drag. */
const DRAG_AFTER_PX = 6;
/** Near the list's upper or lower edge a drag scrolls it: from how near, and how fast at the very edge. */
const EDGE_PX = 40;
const EDGE_SCROLL_PX = 12;

const isSame = (a: SidebarDragOver | null, b: SidebarDragOver | null) =>
  a?.section === b?.section && a?.half === b?.half;

/** The click that follows a drag must not open the row it ended on. */
const swallowNextClick = () => {
  const swallow = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
};

export function useSidebarDrag({
  scrollBoxRef,
  itemAt,
  onDrop,
}: {
  scrollBoxRef: React.RefObject<HTMLElement | null>;
  /** What a press on this element drags; null when nothing. */
  itemAt: (element: Element) => SidebarDragItem | null;
  onDrop: (item: SidebarDragItem, over: SidebarDragOver) => void;
}) {
  const [drag, setDrag] = useState<{ item: SidebarDragItem; over: SidebarDragOver | null } | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const pointRef = useRef({ x: 0, y: 0 });
  const stopRef = useRef<(() => void) | null>(null);
  const latest = useRef({ itemAt, onDrop });
  latest.current = { itemAt, onDrop };

  const placeGhost = () => {
    const { x, y } = pointRef.current;
    if (ghostRef.current) ghostRef.current.style.transform = `translate(${x + 12}px, ${y + 8}px)`;
  };
  // The label mounts with the drag's first move: put it under the pointer before it is painted.
  const isDragging = drag !== null;
  useLayoutEffect(placeGhost, [isDragging]);
  useEffect(() => () => stopRef.current?.(), []);

  const onPointerDown = useCallback(
    (press: React.PointerEvent) => {
      if (press.pointerType !== "mouse" || press.button !== 0) return;
      const target = press.target as Element;
      if (target.closest('input, textarea, [data-sidebar="menu-action"]')) return;
      const item = latest.current.itemAt(target);
      if (!item) return;

      let started = false;
      let over: SidebarDragOver | null = null;
      let frame = 0;
      const scrollAtEdge = () => {
        const box = scrollBoxRef.current;
        const { top, bottom } = box?.getBoundingClientRect() ?? { top: 0, bottom: 0 };
        const { y } = pointRef.current;
        const near = y < top + EDGE_PX ? y - (top + EDGE_PX) : y > bottom - EDGE_PX ? y - (bottom - EDGE_PX) : 0;
        if (box && near) box.scrollTop += Math.max(-1, Math.min(1, near / EDGE_PX)) * EDGE_SCROLL_PX;
        frame = requestAnimationFrame(scrollAtEdge);
      };
      const onMove = (event: PointerEvent) => {
        pointRef.current = { x: event.clientX, y: event.clientY };
        if (!started) {
          if (Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) < DRAG_AFTER_PX) return;
          started = true;
          frame = requestAnimationFrame(scrollAtEdge);
        }
        const section = event.target instanceof Element ? event.target.closest("[data-drop-section]") : null;
        const box = section?.getBoundingClientRect();
        over = section && {
          section: section.getAttribute("data-drop-section")!,
          half: event.clientY < box!.top + box!.height / 2 ? "upper" : "lower",
        };
        placeGhost();
        const now = over;
        setDrag((held) => (held && isSame(held.over, now) ? held : { item, over: now }));
      };
      const stop = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", stop);
        window.removeEventListener("blur", stop);
        window.removeEventListener("keydown", onKeyDown, true);
        cancelAnimationFrame(frame);
        stopRef.current = null;
        setDrag(null);
      };
      const onUp = () => {
        stop();
        if (!started) return;
        swallowNextClick();
        if (over) latest.current.onDrop(item, over);
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || !started) return;
        event.preventDefault();
        event.stopPropagation();
        stop();
        // The button is still down: its release would click the row under it.
        window.addEventListener("pointerup", swallowNextClick, { once: true });
      };
      stopRef.current?.();
      stopRef.current = stop;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", stop);
      window.addEventListener("blur", stop);
      window.addEventListener("keydown", onKeyDown, true);
    },
    [scrollBoxRef],
  );

  return { drag, ghostRef, onPointerDown };
}
