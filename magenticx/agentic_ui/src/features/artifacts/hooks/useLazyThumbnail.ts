import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { THUMBNAIL_ROOT_MARGIN } from "@/shared/lib/consts";
import type { ThumbnailMode, UserFile } from "@/shared/lib/types";
import type { ThumbnailStore } from "@/features/artifacts/lib/thumbnailStore";

/** The page's scroll box: thumbnails start loading as they near ITS edge, not the window's. */
const SCROLL_ROOT_SELECTOR = "[data-artifacts-scroll]";

/**
 * useLazyThumbnail — a file's card preview (an image's object URL at
 * `width`, or a text file's head for its page snippet), fetched only once its
 * card comes near the viewport.
 *
 * Attach `ref` to the thumbnail's box. While the box is far off screen
 * nothing is fetched; once it is within `THUMBNAIL_ROOT_MARGIN` of the page's
 * scroll box it joins the store's bounded queue. Unmounting before its turn
 * leaves the queue (a fast scroll fetches only what it stops on). Without
 * IntersectionObserver it asks at once — the queue still bounds it.
 *
 * `value` is the object URL (`image`) or the decoded head (`text`). `cached`
 * says it was already there when the card mounted (scrolled back into view),
 * so it shows at once instead of fading in again. `width` is the longest edge
 * asked of the bridge; ignored for text.
 */
export function useLazyThumbnail<T extends HTMLElement>(
  store: ThumbnailStore,
  file: UserFile,
  mode: ThumbnailMode,
  width: number = 0,
) {
  const ref = useRef<T | null>(null);
  const id = file.attachmentId;
  const getValue = useCallback(
    () => (mode === "text" ? store.peekText(id) : store.peek(id, width)) ?? null,
    [store, id, mode, width],
  );
  const getFailed = useCallback(() => store.hasFailed(id, mode, width), [store, id, mode, width]);
  const value = useSyncExternalStore(store.subscribe, getValue, getValue);
  const failed = useSyncExternalStore(store.subscribe, getFailed, getFailed);
  const [cached] = useState(() => getValue() !== null);

  // The latest file without re-running the observer when the list re-parses
  // the same row into a new object.
  const fileRef = useRef(file);
  fileRef.current = file;
  const settled = value !== null || failed;

  useEffect(() => {
    const node = ref.current;
    if (settled || !node) return;
    let release: (() => void) | null = null;
    const request = () => {
      if (!release) release = store.load(fileRef.current, mode, width);
    };
    if (typeof IntersectionObserver === "undefined") {
      request();
      return () => release?.();
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        request();
      },
      { root: node.closest(SCROLL_ROOT_SELECTOR), rootMargin: THUMBNAIL_ROOT_MARGIN },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      release?.();
    };
  }, [store, id, mode, width, settled]);

  return { ref, value, failed, cached };
}
