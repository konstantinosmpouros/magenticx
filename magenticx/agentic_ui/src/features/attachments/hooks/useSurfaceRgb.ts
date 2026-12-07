import { useEffect, useState, type RefObject } from "react";

import { parseCssRgb } from "@/features/attachments/lib/workbookColors";

/**
 * The colour an element really paints as its background, followed across
 * theme switches (the app's themes flip classes and attributes on `<html>`).
 * The spreadsheet grid reads it to lift the file's dark text colours on a
 * dark sheet: which colour that is depends on the theme in use, so it is
 * measured rather than assumed.
 */
export function useSurfaceRgb(ref: RefObject<HTMLElement | null>): [number, number, number] | null {
  const [rgb, setRgb] = useState<[number, number, number] | null>(null);

  useEffect(() => {
    const read = () => {
      const el = ref.current;
      if (!el) return;
      const next = parseCssRgb(window.getComputedStyle(el).backgroundColor);
      setRgb((current) =>
        current && next && current.every((v, i) => v === next[i]) ? current : next,
      );
    };
    read();
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
    return () => observer.disconnect();
  }, [ref]);

  return rgb;
}
