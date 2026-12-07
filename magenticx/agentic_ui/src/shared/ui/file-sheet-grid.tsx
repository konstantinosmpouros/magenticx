/**
 * A workbook's preview (an Artifacts grid card, a chat artifact tile): the
 * top-left corner of its first sheet drawn as a tiny spreadsheet — column
 * letters, row numbers, thin grid lines, the first row in bold as the
 * header, numbers right-aligned — on the same inset "sheet" as a text file's
 * page snippet, clipped by the box and faded out at the bottom. A workbook
 * reads as a spreadsheet here, never as a PDF page.
 *
 * Loaded like the other previews (the view's thumbnail store, the same
 * IntersectionObserver gate and fetch cap): the bridge's thumbnail route
 * (`kind=grid`) sends at most 8 rows × 5 cells of short text, read without
 * evaluating a formula. A shimmer of cells holds the sheet until then; the
 * cells fade in (opacity only). A file that fails, or whose corner is empty,
 * shows `fallback` (the type's icon tile).
 *
 * Written here: no shadcn/Radix primitive draws a spreadsheet glance (the
 * shadcn Table is a full, interactive data table), and the cells are plain
 * text — React escapes them; nothing is ever rendered as markup.
 */
import { memo, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";

import { cn } from "@/shared/lib/utils";
import type { ThumbnailFile } from "@/shared/lib/types";
import type { ThumbnailStore } from "@/shared/lib/thumbnailStore";
import { useLazyThumbnail } from "@/shared/hooks/useLazyThumbnail";

const COLUMN_LETTERS = ["A", "B", "C", "D", "E"];
/** A cell that reads as a number (a total, a date stays left): right-aligned, as a spreadsheet shows it. */
const NUMERIC = /^[-+]?[\d.,]+%?$/;
/** The shimmer's rows of cells. */
const PLACEHOLDER_ROWS = 6;

export const FileSheetGrid = memo(function FileSheetGrid({
  file,
  store,
  fallback,
  compact = false,
}: {
  file: ThumbnailFile;
  store: ThumbnailStore;
  fallback: ReactNode;
  /** A small box (a chat tile, ~96px tall): smaller cells, no row numbers. */
  compact?: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const { ref, value: grid, failed, cached } = useLazyThumbnail<HTMLDivElement>(store, file, "grid");
  const empty = grid !== null && grid.rows.length === 0;
  const state = failed ? "failed" : grid ? "ready" : "loading";
  const cell = cn("truncate border-b border-r border-border/70", compact ? "h-3 px-0.5" : "h-[18px] px-1");
  const edge = "border-b border-r border-border/70 bg-muted/70 text-center font-medium text-muted-foreground/80";

  return (
    <div ref={ref} data-thumbnail-state={state} data-sheet-grid className="h-full w-full">
      {failed || empty ? (
        fallback
      ) : (
        <div className={cn("h-full w-full bg-muted/60", compact ? "px-[9%] pt-[10%]" : "px-[8%] pt-[9%]")}>
          <div className="relative h-full overflow-hidden rounded-t-md bg-background shadow-sm ring-1 ring-border/60">
            {grid ? (
              <motion.table
                initial={cached || reduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.25, ease: "easeOut" }}
                className={cn(
                  "w-full table-fixed border-separate border-spacing-0 leading-none tabular-nums",
                  compact ? "text-[7px]" : "text-[10px]",
                )}
              >
                <colgroup>
                  {compact ? null : <col className="w-5" />}
                  {grid.rows[0].map((_, i) => (
                    <col key={i} />
                  ))}
                </colgroup>
                <thead aria-hidden>
                  <tr>
                    {compact ? null : <th className={cn(edge, "h-3")} />}
                    {COLUMN_LETTERS.slice(0, grid.rows[0].length).map((letter) => (
                      <th key={letter} className={cn(edge, compact ? "h-2.5 text-[6px]" : "h-3 text-[8px]")}>
                        {letter}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {grid.rows.map((row, r) => (
                    <tr key={r}>
                      {compact ? null : <td className={cn(edge, "text-[8px]")}>{r + 1}</td>}
                      {row.map((text, c) => (
                        <td
                          key={c}
                          className={cn(
                            cell,
                            r === 0 ? "font-semibold text-foreground" : "text-muted-foreground",
                            r > 0 && NUMERIC.test(text) ? "text-right" : "text-left",
                          )}
                        >
                          {text}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </motion.table>
            ) : (
              <div aria-hidden className={cn("space-y-1.5", compact ? "p-1.5" : "p-2.5")}>
                {Array.from({ length: compact ? 4 : PLACEHOLDER_ROWS }, (_, r) => (
                  <div key={r} className="flex gap-1.5">
                    {Array.from({ length: 4 }, (_, c) => (
                      <div
                        key={c}
                        className={cn(
                          "loading-skeleton flex-1 rounded-sm bg-muted",
                          compact ? "h-1.5" : "h-2",
                          r === 0 ? "opacity-100" : "opacity-70",
                        )}
                      />
                    ))}
                  </div>
                ))}
              </div>
            )}
            {/* The sheet runs on past the box: its last rows fade out rather than stop at a hard edge. */}
            <div
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-background to-transparent",
                compact ? "h-5" : "h-8",
              )}
            />
          </div>
        </div>
      )}
    </div>
  );
});
