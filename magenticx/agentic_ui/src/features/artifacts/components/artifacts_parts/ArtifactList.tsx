/**
 * The files, newest first, under date headings (Today, Yesterday, …), as a
 * grid of cards or a list of rows.
 *
 * Virtualized either way (plan 45, Phase 6): "Load more" and the scroll
 * sentinel keep adding pages, so only the entries near the viewport are in
 * the DOM, inside the page's own scroll box (`[data-artifacts-scroll]`). An
 * entry is a heading, a list row, or a whole ROW of cards — the grid is
 * re-chunked when its width changes the column count — and every entry is
 * measured, so a row whose title wraps takes its real height. List rows sit
 * edge to edge (no gap) so a date section reads as one bordered list.
 */
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import type { ArtifactHandlers, ArtifactsView, UserFile } from "@/shared/lib/types";
import { useVirtualList } from "@/shared/hooks/useVirtualList";
import { ArtifactCard } from "@/features/artifacts/components/artifacts_parts/ArtifactCard";
import { ArtifactRow } from "@/features/artifacts/components/artifacts_parts/ArtifactRow";
import { dateGroupLabel } from "@/features/artifacts/lib/fileFilters";
import type { ThumbnailStore } from "@/shared/lib/thumbnailStore";

/** Expected heights (px) before an entry is measured: a row of cards, a list row. */
const CARD_ROW_ESTIMATE_PX = 280;
const LIST_ROW_ESTIMATE_PX = 61;
/** Space between grid entries (the virtualizer places them absolutely, so no `gap-*`). */
const GRID_GAP_PX = 14;
/**
 * The first files (about a screenful) fade in together when the list lands,
 * right after the skeleton; one after another read as the page still loading.
 * The rest appear as they scroll in, with no fade.
 */
const FADED_IN = 12;

/** Cards per row for the grid's width: one on a phone, two on a tablet, three from there. */
function columnsFor(width: number): number {
  if (width >= 880) return 3;
  if (width >= 540) return 2;
  return 1;
}

type Entry =
  | { kind: "heading"; key: string; label: string }
  | { kind: "files"; key: string; files: UserFile[]; firstIndex: number; first: boolean; last: boolean };

export function ArtifactList({
  items,
  view,
  refreshing,
  loadingImageId,
  thumbnails,
  ...handlers
}: ArtifactHandlers & {
  items: UserFile[];
  view: ArtifactsView;
  /** A filter change is loading: the entries stay, dimmed. */
  refreshing: boolean;
  loadingImageId: string | null;
  thumbnails: ThumbnailStore;
}) {
  const { t, i18n } = useTranslation("artifacts");
  const language = i18n.language;
  const reduceMotion = useReducedMotion();
  const widthRef = useRef<HTMLDivElement | null>(null);
  const [columns, setColumns] = useState(1);

  // Measured before the first paint: measuring after it drew the grid as one
  // full-width column for a frame, then snapped to three.
  useLayoutEffect(() => {
    const element = widthRef.current;
    if (!element) return;
    const initial = element.getBoundingClientRect().width;
    if (initial > 0) setColumns(columnsFor(initial));
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0;
      if (width > 0) setColumns(columnsFor(width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const perRow = view === "grid" ? columns : 1;
  const entries = useMemo(() => {
    const out: Entry[] = [];
    const now = new Date();
    let label: string | null = null;
    let bucket: UserFile[] = [];
    let bucketStart = 0;
    const flush = () => {
      for (let i = 0; i < bucket.length; i += perRow) {
        const files = bucket.slice(i, i + perRow);
        out.push({
          kind: "files",
          key: `f:${files[0].attachmentId}`,
          files,
          firstIndex: bucketStart + i,
          first: i === 0,
          last: i + perRow >= bucket.length,
        });
      }
      bucket = [];
    };
    items.forEach((file, index) => {
      const group = dateGroupLabel(file.createdAt, now);
      if (group !== label) {
        flush();
        label = group;
        bucketStart = index;
        out.push({ kind: "heading", key: `h:${group}`, label: group });
      }
      bucket.push(file);
    });
    flush();
    return out;
    // The date headings are words in the interface language: rebuilt on a switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, perRow, language]);

  const keys = useMemo(() => entries.map((entry) => entry.key), [entries]);
  const { listRef, virtualItems, totalSize, scrollMargin, measureElement, onFocus } =
    useVirtualList<HTMLDivElement>({
      keys,
      estimateSize: view === "grid" ? CARD_ROW_ESTIMATE_PX : LIST_ROW_ESTIMATE_PX,
      gap: view === "grid" ? GRID_GAP_PX : 0,
      scrollContainerSelector: "[data-artifacts-scroll]",
    });

  const introDelay = (index: number) => (reduceMotion || index >= FADED_IN ? null : 0);

  return (
    <div ref={widthRef} data-tour="artifacts-list">
      <motion.div
        ref={listRef}
        role="region"
        aria-label={t("list.files")}
        aria-busy={refreshing || undefined}
        className="relative"
        style={{ height: totalSize }}
        onFocus={onFocus}
        animate={{ opacity: refreshing ? 0.55 : 1 }}
        transition={{ duration: 0.2, ease: "easeOut" }}
      >
        {virtualItems.map((item) => {
          const entry = entries[item.index];
          if (!entry) return null;
          return (
            <div
              key={entry.key}
              ref={measureElement}
              data-index={item.index}
              className="absolute left-0 top-0 w-full"
              style={{ transform: `translateY(${item.start - scrollMargin}px)` }}
            >
              {entry.kind === "heading" ? (
                <h2
                  className={cn(
                    "text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground",
                    // The grid's gap already spaces the heading from its cards; the list has none.
                    view === "grid" ? "pt-4" : "pb-2.5 pt-6",
                  )}
                >
                  {entry.label}
                </h2>
              ) : view === "grid" ? (
                <div
                  className="grid gap-3.5"
                  style={{ gridTemplateColumns: `repeat(${perRow}, minmax(0, 1fr))` }}
                >
                  {entry.files.map((file, i) => (
                    <ArtifactCard
                      key={file.attachmentId}
                      file={file}
                      thumbnails={thumbnails}
                      previewBusy={loadingImageId === file.attachmentId}
                      introDelay={introDelay(entry.firstIndex + i)}
                      {...handlers}
                    />
                  ))}
                </div>
              ) : (
                <ArtifactRow
                  file={entry.files[0]}
                  thumbnails={thumbnails}
                  previewBusy={loadingImageId === entry.files[0].attachmentId}
                  introDelay={introDelay(entry.firstIndex)}
                  first={entry.first}
                  last={entry.last}
                  {...handlers}
                />
              )}
            </div>
          );
        })}
      </motion.div>
    </div>
  );
}
