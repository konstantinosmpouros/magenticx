import * as React from "react";
import { animate, motion, useMotionValue, useReducedMotion } from "framer-motion";
import { ChevronUp } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { RUN_SHEET } from "@/features/workflows/lib/consts";
import { useTranslation } from "react-i18next";

/** How far (px) or how fast (px/s) a drag on the handle must go to open or close the sheet. */
const DRAG_DISTANCE = 48;
const DRAG_VELOCITY = 500;

type RunSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The summary's first line (the run's status, the running step). */
  title: React.ReactNode;
  /** The summary's second line (executions, steps not reached). */
  line?: React.ReactNode;
  /** The status icon before the title. */
  icon?: React.ReactNode;
  /** How much of the view the sheet covers now (px): the camera frames above it. */
  onCoveredChange?: (px: number) => void;
  children: React.ReactNode;
};

/**
 * The phone's run sheet (plan 50 §3.7, R8; the preview's `wf-phone-peek` /
 * `wf-phone-sheet`): docked at the bottom of the graph, it **peeks** — the
 * drag handle, the run's status and one line (`RUN_SHEET.peek` px; the run panel's tabs show at its foot, as in the
 * preview) — and
 * **opens** to `RUN_SHEET.openShare` of the view with the run panel inside
 * (Result, Steps, a step's detail). The summary row toggles it; the handle
 * drags it (mouse and touch: pointer events), released past a distance or a
 * flick it opens or closes, else it springs back. It slides (transform only;
 * instantly under reduced motion). Not modal: the graph above stays usable.
 * While it peeks, its content is inert.
 */
export function RunSheet({
  open,
  onOpenChange,
  title,
  line,
  icon,
  onCoveredChange,
  children,
}: RunSheetProps) {
  const { t } = useTranslation("workflows");
  const reduce = useReducedMotion() ?? false;
  const sheetRef = React.useRef<HTMLDivElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const [height, setHeight] = React.useState(0);
  const peek = RUN_SHEET.peek;
  const closedY = Math.max(0, height - peek);
  const y = useMotionValue(open ? 0 : closedY);
  const drag = React.useRef<{ pointer: number; startY: number; from: number; at: number; moved: boolean } | null>(
    null,
  );
  /** The last press was a drag (its click must not toggle). */
  const dragged = React.useRef(false);

  React.useEffect(() => {
    const element = sheetRef.current;
    if (!element) return;
    const measure = () => setHeight(element.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const settle = React.useCallback(
    (toOpen: boolean) => {
      const target = toOpen ? 0 : closedY;
      if (reduce) y.set(target);
      else void animate(y, target, { duration: 0.32, ease: [0.22, 1, 0.36, 1] });
    },
    [closedY, reduce, y],
  );

  React.useEffect(() => {
    settle(open);
  }, [open, settle]);

  React.useEffect(() => {
    onCoveredChange?.(open ? height : Math.min(height, peek));
  }, [open, height, peek, onCoveredChange]);

  React.useEffect(() => {
    const element = contentRef.current;
    if (element) element.inert = !open;
  }, [open]);

  const onPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    drag.current = {
      pointer: event.pointerId,
      startY: event.clientY,
      from: y.get(),
      at: performance.now(),
      moved: false,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const state = drag.current;
    if (!state || state.pointer !== event.pointerId) return;
    const dy = event.clientY - state.startY;
    if (Math.abs(dy) > 4) state.moved = true;
    if (state.moved) y.set(Math.min(closedY, Math.max(0, state.from + dy)));
  };
  const onPointerUp = (event: React.PointerEvent<HTMLButtonElement>) => {
    const state = drag.current;
    drag.current = null;
    if (!state || state.pointer !== event.pointerId || !state.moved) return;
    dragged.current = true;
    const dy = event.clientY - state.startY;
    const seconds = Math.max(0.016, (performance.now() - state.at) / 1000);
    const velocity = dy / seconds;
    let next = open;
    if (dy < -DRAG_DISTANCE || velocity < -DRAG_VELOCITY) next = true;
    else if (dy > DRAG_DISTANCE || velocity > DRAG_VELOCITY) next = false;
    if (next !== open) onOpenChange(next);
    else settle(open);
  };

  return (
    <motion.div
      ref={sheetRef}
      className="absolute inset-x-0 bottom-0 z-30 flex flex-col overflow-hidden rounded-t-[1.6rem] border-t border-border bg-card shadow-[0_-18px_48px_-28px_hsl(var(--foreground)/0.5)]"
      style={{ height: `${RUN_SHEET.openShare * 100}%`, y }}
      data-testid="workflow-run-sheet"
      data-state={open ? "open" : "peek"}
    >
      <button
        type="button"
        onClick={() => {
          // A drag already decided; a tap (or Enter / Space) toggles.
          if (dragged.current) {
            dragged.current = false;
            return;
          }
          onOpenChange(!open);
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          drag.current = null;
          settle(open);
        }}
        aria-expanded={open}
        aria-label={open ? t("sheet.close") : t("sheet.open")}
        className="flex flex-shrink-0 touch-none select-none flex-col px-4 pb-3 pt-2.5 text-left focus-ring"
        data-testid="workflow-run-sheet-handle"
      >
        <span className="mx-auto mb-2 block h-1 w-10 rounded-full bg-border" aria-hidden />
        <span className="flex min-w-0 items-center gap-2">
          {icon}
          <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-foreground">{title}</span>
          <ChevronUp
            className={cn(
              "h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform duration-300 motion-reduce:transition-none",
              open && "rotate-180",
            )}
            aria-hidden
          />
        </span>
        {line ? (
          <span className="mt-0.5 block truncate text-[12px] text-muted-foreground">{line}</span>
        ) : null}
      </button>
      <div ref={contentRef} className="min-h-0 flex-1 border-t border-border/60" aria-hidden={!open}>
        {children}
      </div>
    </motion.div>
  );
}
