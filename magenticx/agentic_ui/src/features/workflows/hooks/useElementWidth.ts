import * as React from "react";

/**
 * An element's own width in px, live (ResizeObserver): for layouts that
 * decide by the room they get, not the window's (the app sidebar takes its
 * share). A callback ref, so an element mounted later (after a loading
 * state) is measured too; measured before paint, so its first frame already
 * has the right layout. 0 until measured.
 */
export function useElementWidth<T extends HTMLElement>(): [(element: T | null) => void, number] {
  const [element, setElement] = React.useState<T | null>(null);
  const [width, setWidth] = React.useState(0);
  React.useLayoutEffect(() => {
    if (!element) return;
    const measure = () => setWidth(Math.round(element.getBoundingClientRect().width));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, width];
}
