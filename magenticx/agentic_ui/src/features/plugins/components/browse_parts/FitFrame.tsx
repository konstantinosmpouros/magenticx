import type { ReactNode, Ref } from "react";

import { useFillAvailableHeight } from "@/features/plugins/hooks/useFillAvailableHeight";

/**
 * The room left under the page row. PluginsPage pads its body with `pb-16`
 * (64px); the frame pulls 48px of that back up (`-mb-12`) so the page row sits
 * near the screen's bottom and the body still ends exactly at it (no scroll).
 */
const BOTTOM_GAP = 16;

/**
 * A paged list held to the screen (plan 51): the frame runs from where it
 * starts to the bottom of the Plugins scroll area, the list takes the space
 * above the page row, and the page row stays pinned at the foot (above the
 * phone's safe area), so paging never scrolls the page. `listRef` goes to
 * `useFitPageSize`, which counts the rows that fit; a row opened taller
 * than the rest scrolls inside the list rather than pushing the page row away.
 */
export function FitFrame({
  listRef,
  pager,
  children,
}: {
  listRef: Ref<HTMLDivElement>;
  pager: ReactNode;
  children: ReactNode;
}) {
  const { ref, height } = useFillAvailableHeight<HTMLDivElement>(BOTTOM_GAP);
  return (
    <div
      ref={ref}
      style={height ? { height } : undefined}
      data-sized={height ? "" : undefined}
      className="-mb-12 flex flex-col"
    >
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {children}
      </div>
      <div className="shrink-0 pb-[env(safe-area-inset-bottom)]">{pager}</div>
    </div>
  );
}
