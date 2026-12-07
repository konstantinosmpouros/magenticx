/**
 * A file's picture in a preview box — an Artifacts card's preview, an
 * Artifacts row's leading tile, a chat artifact tile — loaded only when it
 * comes near the viewport. The picture is an image's own, or the first page
 * of a PDF / Word file or the first slide of a presentation, and `fit` sets
 * how it sits: a photo fills the box; a page is a sheet inset in the muted
 * box (like a text file's page snippet), its top showing; a slide floats
 * whole, centred, with its own edge.
 *
 * The box has its size before any byte arrives (the caller fixes its aspect
 * ratio or its size), so nothing shifts when the picture lands. Until then it
 * is a quiet muted block with the shared shimmer (`.loading-skeleton`, which
 * holds still under reduced motion). The picture then sharpens in — from a
 * slight blur and scale to sharp, in 350ms; a plain fade under reduced motion
 * — and shows at once when it was already loaded (scrolled back into view).
 * A picture that fails shows `fallback` (the type's icon) instead.
 *
 * The picture is the bridge's thumbnail (a WebP whose longest edge is
 * `width`), never the whole file; a file the route refuses (SVG, too large)
 * fails into `fallback` like any other failure.
 *
 * Written here rather than taken from a library: Radix Avatar's image (the
 * nearest primitive) loads a plain URL eagerly, and these bytes come through
 * the authenticated thumbnail route, queued by the view's thumbnail store.
 */
import { memo, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";

import { cn } from "@/shared/lib/utils";
import type { FilePicture } from "@/shared/lib/fileKind";
import type { ThumbnailFile } from "@/shared/lib/types";
import type { ThumbnailStore } from "@/shared/lib/thumbnailStore";
import { useLazyThumbnail } from "@/shared/hooks/useLazyThumbnail";

const HIDDEN = { opacity: 0, scale: 1.04, filter: "blur(10px)" };
const SHOWN = { opacity: 1, scale: 1, filter: "blur(0px)" };
const HIDDEN_REDUCED = { opacity: 0 };
const SHOWN_REDUCED = { opacity: 1 };

export const FileThumbnail = memo(function FileThumbnail({
  file,
  store,
  width,
  fallback,
  fit = "image",
  className,
}: {
  file: ThumbnailFile;
  store: ThumbnailStore;
  /** Longest edge to ask the bridge for (`THUMBNAIL_CARD_WIDTH` / `_ROW_WIDTH` / `_TILE_WIDTH`). */
  width: number;
  /** Shown when the image cannot load. */
  fallback: ReactNode;
  /** What the picture is: a photo (fills the box), a document page, or a slide. */
  fit?: FilePicture;
  className?: string;
}) {
  const reduceMotion = useReducedMotion();
  const { ref, value: src, failed, cached } = useLazyThumbnail<HTMLDivElement>(store, file, "image", width);
  const [decoded, setDecoded] = useState(false);
  const visible = cached || decoded;
  const hidden = reduceMotion ? HIDDEN_REDUCED : HIDDEN;
  const shown = reduceMotion ? SHOWN_REDUCED : SHOWN;

  return (
    <div
      ref={ref}
      data-thumbnail-state={failed ? "failed" : src ? "ready" : "loading"}
      className={cn("relative isolate overflow-hidden bg-muted", className)}
    >
      {failed ? (
        fallback
      ) : (
        <>
          {src ? (
            <div
              className={cn(
                "absolute inset-0",
                fit === "page" && "bg-muted/60 px-[8%] pt-[9%]",
                fit === "slide" && "flex items-center justify-center bg-muted/60 p-[8%]",
              )}
            >
              <div
                className={cn(
                  fit === "image" && "h-full w-full",
                  // A sheet of paper: the page's top, its sides and bottom running on past the box.
                  fit === "page" && "relative h-full w-full overflow-hidden rounded-t-md bg-background shadow-sm ring-1 ring-border/60",
                  fit === "slide" && "contents",
                )}
              >
                <motion.img
                  src={src}
                  alt=""
                  draggable={false}
                  decoding="async"
                  onLoad={() => setDecoded(true)}
                  initial={cached ? false : hidden}
                  animate={visible ? shown : hidden}
                  transition={{ duration: reduceMotion ? 0.15 : 0.35, ease: "easeOut" }}
                  className={cn(
                    fit === "image" && "absolute inset-0 h-full w-full object-cover",
                    fit === "page" && "absolute inset-0 h-full w-full object-cover object-top",
                    // The slide at its own shape (16:9 or not), whole, with its own edge.
                    fit === "slide" && "max-h-full max-w-full rounded-[3px] shadow-sm ring-1 ring-border/60",
                  )}
                />
              </div>
            </div>
          ) : null}
          {/* Over the picture until it has decoded, so the shimmer never hides behind its frame. */}
          {visible ? null : <div aria-hidden className="loading-skeleton absolute inset-0" />}
        </>
      )}
    </div>
  );
});
