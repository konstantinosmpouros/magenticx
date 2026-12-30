import * as React from "react";
import { AnimatePresence } from "framer-motion";

import { SidebarMenu } from "@/shared/ui/sidebar";
import { useVirtualList } from "@/shared/hooks/useVirtualList";
import type { SidebarItem } from "@/features/chat/lib/sidebarSections";

/**
 * Above this many rows a section's list is virtualized (plan 45, Phase 6): only
 * the rows near the viewport are in the DOM. Below it the list keeps its full
 * motion — the staggered entrance, the slide on reorder, the slide-out on
 * delete — which a virtualized list cannot have (its rows mount and unmount
 * with the scroll). Sixty rows is two screens of chats, a DOM the browser
 * handles easily; most users never cross it.
 */
const VIRTUALIZE_ROWS_AT = 60;
/** A row's height: `min-h-[2rem]` (44px on phones), no gap. Measured once rendered (a rename field is taller). */
const ROW_ESTIMATE_PX = 32;
/** The one box every section scrolls in (SidebarHistory). */
const SCROLL_BOX = '[data-sidebar="chats-list"]';

export type RenderSidebarRow = (
  item: SidebarItem,
  index: number,
  /** Set in a virtualized list: the row's offset in px, and the ref that measures it. */
  virtualOffset?: number,
  measureRef?: (element: Element | null) => void,
) => React.ReactNode;

type SidebarRowsProps = {
  items: SidebarItem[];
  renderRow: RenderSidebarRow;
  /** The row being renamed: it stays rendered when scrolled away. */
  keepMountedId: string | null;
  /** Changes with the order of the sections above (`useVirtualList`). */
  offsetKey: string;
};

/**
 * The rows, virtualized: a `position: relative` list as tall as every row, with
 * only the window near the viewport rendered, each row placed at its offset. The
 * row being renamed and the row holding keyboard focus stay rendered when
 * scrolled away (useVirtualList), so neither loses its field or its focus to a
 * scroll.
 */
function VirtualRows({ items, renderRow, keepMountedId, offsetKey }: SidebarRowsProps) {
  const keys = React.useMemo(() => items.map((item) => item.id), [items]);
  const keepMountedKeys = React.useMemo(() => [keepMountedId], [keepMountedId]);
  const { listRef, virtualItems, totalSize, scrollMargin, measureElement, onFocus } =
    useVirtualList<HTMLUListElement>({
      keys,
      estimateSize: ROW_ESTIMATE_PX,
      scrollContainerSelector: SCROLL_BOX,
      overscan: 10,
      offsetKey,
      keepMountedKeys,
    });
  return (
    <SidebarMenu
      ref={listRef}
      data-virtualized="true"
      className="relative !gap-0"
      style={{ height: totalSize }}
      onFocus={onFocus}
    >
      {virtualItems.map((row) => renderRow(items[row.index], row.index, row.start - scrollMargin, measureElement))}
    </SidebarMenu>
  );
}

/** A section's rows: animated while they are few, virtualized once they are many. */
export function SidebarRows(props: SidebarRowsProps) {
  const { items, renderRow } = props;
  const virtualize = items.length > VIRTUALIZE_ROWS_AT;
  // A list that leaves its virtualized form shows rows already on screen, so
  // they skip their entrance.
  const wasVirtualizedRef = React.useRef(virtualize);
  React.useEffect(() => {
    wasVirtualizedRef.current = virtualize;
  }, [virtualize]);
  if (virtualize) return <VirtualRows {...props} />;
  return (
    <SidebarMenu className="!gap-0">
      <AnimatePresence initial={!wasVirtualizedRef.current}>
        {items.map((item, index) => renderRow(item, index))}
      </AnimatePresence>
    </SidebarMenu>
  );
}
