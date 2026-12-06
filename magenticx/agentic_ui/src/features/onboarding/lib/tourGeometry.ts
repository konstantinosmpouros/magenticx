import type { ScreenRect, TourSide, TourStep } from "@/shared/lib/types";

/**
 * Where the tour's spotlight and card go (from shadcn-tour's placement, MIT,
 * made ours): pure geometry over viewport boxes, so it is testable without a
 * browser.
 */

/** The gap between the lit box and the card. */
export const CARD_GAP = 16;
/** The card never comes closer than this to the window's edge. */
export const SCREEN_EDGE = 16;
/** The cut-out stays this far inside the window, so a target on the edge (the sidebar) shows its whole ring. */
const HOLE_INSET = 6;

/** The step's elements: every one carrying its `data-tour` value, or those descendants of it it names. */
export function findTargets(step: TourStep): Element[] {
  const root = `[data-tour="${step.target}"]`;
  const selector = step.within
    ? step.within
        .split(",")
        .map((part) => `${root} ${part.trim()}`)
        .join(", ")
    : root;
  const matches = [...document.querySelectorAll(selector)].filter(
    (element) => !step.text || (element.textContent ?? "").includes(step.text),
  );
  if (!step.first) return matches;
  // A phone copy and a desktop copy share a value: the first one that is drawn.
  const drawn = matches.find((element) => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  });
  return drawn ? [drawn] : [];
}

/** The first drawn element carrying `value` (a control a step presses), or null. */
export function findControl(value: string): HTMLElement | null {
  const controls = [...document.querySelectorAll<HTMLElement>(`[data-tour="${value}"]`)];
  return (
    controls.find((element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    }) ?? null
  );
}

/** The joint box of the elements that are drawn (a hidden one has no size), or null. */
export function measureTargets(elements: Element[]): ScreenRect | null {
  const rects = elements.map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height);
  if (!rects.length) return null;
  const top = Math.min(...rects.map((r) => r.top));
  const left = Math.min(...rects.map((r) => r.left));
  const bottom = Math.max(...rects.map((r) => r.bottom));
  const right = Math.max(...rects.map((r) => r.right));
  return { top, left, width: right - left, height: bottom - top };
}

/** The cut-out: the target grown by its padding, kept inside the window. */
export function holeAround(rect: ScreenRect, padding: number, viewport: { width: number; height: number }): ScreenRect {
  const left = Math.max(HOLE_INSET, rect.left - padding);
  const top = Math.max(HOLE_INSET, rect.top - padding);
  const right = Math.min(viewport.width - HOLE_INSET, rect.left + rect.width + padding);
  const bottom = Math.min(viewport.height - HOLE_INSET, rect.top + rect.height + padding);
  return { top, left, width: right - left, height: bottom - top };
}

/** The card's spot: the preferred side when it fits, else the side with the most room; always on screen. */
export function placeCard(
  target: ScreenRect,
  card: { width: number; height: number },
  prefer: TourSide,
  viewport: { width: number; height: number },
): { top: number; left: number } {
  const { width: vw, height: vh } = viewport;
  const room: Record<TourSide, number> = {
    top: target.top - CARD_GAP,
    bottom: vh - (target.top + target.height) - CARD_GAP,
    left: target.left - CARD_GAP,
    right: vw - (target.left + target.width) - CARD_GAP,
  };
  const need = (s: TourSide) => (s === "top" || s === "bottom" ? card.height : card.width) + SCREEN_EDGE;
  const side =
    room[prefer] >= need(prefer)
      ? prefer
      : (Object.keys(room) as TourSide[]).sort((a, b) => room[b] / need(b) - room[a] / need(a))[0];
  let top: number;
  let left: number;
  if (side === "top" || side === "bottom") {
    top = side === "top" ? target.top - CARD_GAP - card.height : target.top + target.height + CARD_GAP;
    left = target.left + target.width / 2 - card.width / 2;
  } else {
    left = side === "left" ? target.left - CARD_GAP - card.width : target.left + target.width + CARD_GAP;
    top = target.top + target.height / 2 - card.height / 2;
  }
  return {
    top: Math.max(SCREEN_EDGE, Math.min(top, vh - card.height - SCREEN_EDGE)),
    left: Math.max(SCREEN_EDGE, Math.min(left, vw - card.width - SCREEN_EDGE)),
  };
}
