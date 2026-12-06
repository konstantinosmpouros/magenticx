/**
 * A text file's preview (an Artifacts grid card, a chat artifact tile): its
 * first lines on a quiet "page" — a background-coloured sheet inset in the
 * muted preview area, the opening heading in bold, then the body in small
 * muted lines, clipped by the box and faded out at the bottom. Code, JSON and CSV keep their lines as written,
 * in mono.
 *
 * Loaded like an image thumbnail (the view's thumbnail store, the same
 * IntersectionObserver gate and fetch cap): the bridge's thumbnail route sends
 * only the file's first 2 KB, cut at a UTF-8 boundary. A shimmer of line bars holds the
 * page until then; the words fade in (opacity only). A file that fails, or
 * has no words, shows `fallback` (the type's icon tile).
 *
 * Written here: no shadcn/Radix primitive previews a file's text, and the
 * chat's Markdown renderer is far heavier than a glance of a few lines needs.
 */
import { memo, useMemo, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";

import { cn } from "@/shared/lib/utils";
import type { ThumbnailFile } from "@/shared/lib/types";
import { pageSnippet } from "@/shared/lib/pageSnippet";
import type { ThumbnailStore } from "@/shared/lib/thumbnailStore";
import { useLazyThumbnail } from "@/shared/hooks/useLazyThumbnail";

/** The shimmer's line bars: widths of a paragraph's ragged right edge. */
const PLACEHOLDER_WIDTHS = ["w-1/2", "w-11/12", "w-4/5", "w-full", "w-3/4", "w-5/6"];

export const FilePageSnippet = memo(function FilePageSnippet({
  file,
  store,
  raw,
  fallback,
  compact = false,
}: {
  file: ThumbnailFile;
  store: ThumbnailStore;
  /** Code or data: lines as written, in mono, no heading. */
  raw: boolean;
  fallback: ReactNode;
  /** A small box (a chat tile, ~96px tall): a tighter sheet, smaller words, fewer bars. */
  compact?: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const { ref, value, failed, cached } = useLazyThumbnail<HTMLDivElement>(store, file, "text");
  const snippet = useMemo(() => (value === null ? null : pageSnippet(value, { raw })), [value, raw]);
  const empty = snippet !== null && snippet.heading === null && snippet.lines.length === 0;
  const state = failed ? "failed" : snippet ? "ready" : "loading";

  return (
    <div ref={ref} data-thumbnail-state={state} data-snippet className="h-full w-full">
      {failed || empty ? (
        fallback
      ) : (
        <div className={cn("h-full w-full bg-muted/60", compact ? "px-[9%] pt-[10%]" : "px-[8%] pt-[9%]")}>
          <div
            className={cn(
              "relative h-full overflow-hidden rounded-t-md bg-background shadow-sm ring-1 ring-border/60",
              compact ? "px-2 pt-1.5" : "px-3.5 pt-3",
            )}
          >
            {snippet ? (
              <motion.div
                initial={cached || reduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.25, ease: "easeOut" }}
              >
                {snippet.heading ? (
                  <p
                    className={cn(
                      "truncate font-semibold leading-snug text-foreground",
                      compact ? "mb-0.5 text-[9px]" : "mb-1.5 text-xs",
                    )}
                  >
                    {snippet.heading}
                  </p>
                ) : null}
                {snippet.lines.map((line, i) => (
                  <p
                    key={i}
                    className={cn(
                      "truncate leading-[1.5] text-muted-foreground",
                      raw ? "whitespace-pre font-mono" : null,
                      compact ? "text-[8px]" : raw ? "text-[10.5px]" : "text-[11px]",
                    )}
                  >
                    {line}
                  </p>
                ))}
              </motion.div>
            ) : (
              <div aria-hidden className={cn("pt-0.5", compact ? "space-y-1.5" : "space-y-2")}>
                {(compact ? PLACEHOLDER_WIDTHS.slice(0, 4) : PLACEHOLDER_WIDTHS).map((width, i) => (
                  <div
                    key={i}
                    className={cn(
                      "loading-skeleton rounded-full bg-muted",
                      compact ? "h-1.5" : "h-2",
                      i === 0 ? (compact ? "mb-2 h-2" : "mb-3 h-2.5") : null,
                      width,
                    )}
                  />
                ))}
              </div>
            )}
            {/* The page runs on past the box: its last lines fade out rather than stop at a hard edge. */}
            <div
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-background to-transparent",
                compact ? "h-6" : "h-10",
              )}
            />
          </div>
        </div>
      )}
    </div>
  );
});
