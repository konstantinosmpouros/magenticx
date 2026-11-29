/**
 * An image file's own picture on the Artifacts page, in a card's preview or a
 * row's leading tile, loaded only when it comes near the viewport.
 *
 * The box has its size before any byte arrives (the caller fixes its aspect
 * ratio or its size), so nothing shifts when the picture lands. Until then it
 * is a quiet muted block with the shared shimmer (`.loading-skeleton`, which
 * holds still under reduced motion). The picture then sharpens in — from a
 * slight blur and scale to sharp, in 350ms; a plain fade under reduced motion
 * — and shows at once when it was already loaded (scrolled back into view).
 * A picture that fails shows `fallback` (the type's icon) instead.
 *
 * Written here rather than taken from a library: Radix Avatar's image (the
 * nearest primitive) loads a plain URL eagerly, and these bytes come through
 * the authenticated download route, queued by the page's thumbnail store.
 */
import { memo, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";

import { cn } from "@/shared/lib/utils";
import type { UserFile } from "@/shared/lib/types";
import { useLazyThumbnail } from "@/features/artifacts/hooks/useLazyThumbnail";
import type { ThumbnailStore } from "@/features/artifacts/lib/thumbnailStore";

const HIDDEN = { opacity: 0, scale: 1.04, filter: "blur(10px)" };
const SHOWN = { opacity: 1, scale: 1, filter: "blur(0px)" };
const HIDDEN_REDUCED = { opacity: 0 };
const SHOWN_REDUCED = { opacity: 1 };

export const ArtifactThumbnail = memo(function ArtifactThumbnail({
  file,
  store,
  fallback,
  className,
}: {
  file: UserFile;
  store: ThumbnailStore;
  /** Shown when the image cannot load. */
  fallback: ReactNode;
  className?: string;
}) {
  const reduceMotion = useReducedMotion();
  const { ref, value: src, failed, cached } = useLazyThumbnail<HTMLDivElement>(store, file, "image");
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
