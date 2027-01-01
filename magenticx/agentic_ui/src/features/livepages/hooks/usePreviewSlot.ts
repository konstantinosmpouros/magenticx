import { useCallback, useEffect, useState, useSyncExternalStore, type RefObject } from "react";

import { claimPreviewSlot, hasPreviewSlot, subscribePreviewSlots } from "../lib/previewSlots";

/** How far outside the view a small page is already loaded. */
const NEAR_MARGIN = "320px 0px";

/**
 * Whether a small page may run now: its box is near the view of `scrollRoot`
 * and one of the few slots is free. Goes false again when the box is scrolled
 * far away, so the caller drops the page.
 */
export function usePreviewSlot(box: RefObject<HTMLElement>, scrollRoot: string): boolean {
  const [near, setNear] = useState(false);
  const [claim] = useState(() => ({}));

  useEffect(() => {
    const node = box.current;
    if (!node) return undefined;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => setNear(entries[entries.length - 1]?.isIntersecting ?? false),
      { root: node.closest(scrollRoot), rootMargin: NEAR_MARGIN },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [box, scrollRoot]);

  useEffect(() => (near ? claimPreviewSlot(claim) : undefined), [near, claim]);

  const holds = useCallback(() => hasPreviewSlot(claim), [claim]);
  return useSyncExternalStore(subscribePreviewSlots, holds, holds);
}
