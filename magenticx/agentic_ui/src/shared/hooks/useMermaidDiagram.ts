/**
 * A diagram's drawing, kept in step with its code: drawn at once the first
 * time, then again after a short pause in the typing, the last drawing staying
 * up meanwhile so nothing flickers per keystroke.
 */
import { useEffect, useRef, useState } from "react";

import { drawDiagram } from "@/shared/lib/mermaid";
import type { DiagramDrawing } from "@/shared/lib/types";

const REDRAW_DELAY_MS = 500;

export function useMermaidDiagram(code: string): DiagramDrawing {
  const [drawing, setDrawing] = useState<DiagramDrawing>({ status: "drawing" });
  const settled = useRef(false);

  useEffect(() => {
    if (!code.trim()) {
      settled.current = true;
      setDrawing({ status: "empty" });
      return;
    }
    // A newer code (or an unmount) makes this drawing's answer stale.
    let stale = false;
    const settle = (next: DiagramDrawing) => {
      if (stale) return;
      settled.current = true;
      setDrawing(next);
    };
    const timer = window.setTimeout(
      () => {
        drawDiagram(code).then(
          (svg) => settle({ status: "drawn", svg }),
          // Not a diagram (or no library to draw it): the caller shows the code.
          () => settle({ status: "failed" }),
        );
      },
      settled.current ? REDRAW_DELAY_MS : 0,
    );
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [code]);

  return drawing;
}
