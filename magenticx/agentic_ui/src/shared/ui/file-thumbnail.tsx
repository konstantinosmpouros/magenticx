/**
 * An image file's own picture in a preview box — an Artifacts card's preview,
 * an Artifacts row's leading tile, a chat artifact tile — loaded only when it
 * comes near the viewport.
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
  className,
}: {
  file: ThumbnailFile;
  store: ThumbnailStore;
  /** Longest edge to ask the bridge for (`THUMBNAIL_CARD_WIDTH` / `_ROW_WIDTH` / `_TILE_WIDTH`). */
  width: number;
  /** Shown when the image cannot load. */
  fallback: ReactNode;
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
          {visible ? null : <div aria-hidden className="loading-skeleton absolute inset-0" />}
          {src ? (
            <motion.img
              src={src}
              alt=""
              draggable={false}
              decoding="async"
              onLoad={() => setDecoded(true)}
              initial={cached ? false : hidden}
              animate={visible ? shown : hidden}
              transition={{ duration: reduceMotion ? 0.15 : 0.35, ease: "easeOut" }}
              className="absolute inset-0 h-full w-full object-cover"
            />
          ) : null}
        </>
      )}
    </div>
  );
});
