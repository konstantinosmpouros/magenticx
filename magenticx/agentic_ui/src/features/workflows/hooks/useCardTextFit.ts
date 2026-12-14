import * as React from "react";

import { cardTextFit, type CardTextFit } from "@/features/workflows/lib/nodeCard";

const px = (value: string) => parseFloat(value) || 0;

/**
 * How much text a workflow node card shows (lib/nodeCard `cardTextFit`),
 * measured from its real width. `headerRef` is the card's header row; inside
 * it two hidden `data-measure="kind" | "title"` spans hold the kind and title
 * at their full width. The room for text is the header's inner width minus
 * every other in-flow item (tile, badges) and the gaps, so it reads the same
 * whether the text column is shown or not. Re-measured before paint and when
 * the header resizes (ResizeObserver), so a truncated title never shows.
 */
export function useCardTextFit(headerRef: React.RefObject<HTMLElement | null>, deps: ReadonlyArray<unknown>): CardTextFit {
  const [fit, setFit] = React.useState<CardTextFit>("full");
  React.useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const measure = () => {
      const style = getComputedStyle(header);
      const others = Array.from(header.children).filter(
        (child): child is HTMLElement =>
          child instanceof HTMLElement &&
          !child.hasAttribute("data-measure") &&
          !child.hasAttribute("data-text") &&
          getComputedStyle(child).position !== "absolute",
      );
      const gap = px(style.columnGap);
      const available =
        header.clientWidth -
        px(style.paddingLeft) -
        px(style.paddingRight) -
        others.reduce((sum, child) => sum + child.offsetWidth, 0) -
        gap * others.length;
      const width = (name: string) =>
        header.querySelector<HTMLElement>(`[data-measure="${name}"]`)?.scrollWidth ?? 0;
      setFit((was) => cardTextFit(was, { available, kind: width("kind"), title: width("title") }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `deps` are the text that is measured.
  }, deps);
  return fit;
}
