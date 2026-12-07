import { useEffect, useMemo } from "react";

import { fetchAttachmentGrid, fetchAttachmentTextHead, fetchAttachmentThumbnail } from "@/shared/lib/api";
import { ThumbnailStore } from "@/shared/lib/thumbnailStore";

/**
 * useThumbnailStore — one view's thumbnail store, for its user: the Artifacts
 * page's, or a chat body's (its artifact tiles).
 *
 * Previews come from the bridge's thumbnail route (owner-checked like the
 * download): a WebP at the width the tile asks for (an image, or a
 * document's first page), a text file's first 2 KB, or a workbook's corner.
 * Never the whole file. Without a user (signed out, a guest on a share)
 * every request fails at once, so tiles keep their type icon and nothing is
 * sent. `scrollRoot` is the selector of the view's scroll box (tiles load as
 * they near it). Every object URL is revoked when the view goes.
 */
export function useThumbnailStore(userId: string | null, scrollRoot: string | null = null): ThumbnailStore {
  const store = useMemo(
    () =>
      new ThumbnailStore(
        {
          image: (file, width) =>
            userId
              ? fetchAttachmentThumbnail(userId, file.attachmentId, width)
              : Promise.reject(new Error("Not signed in")),
          text: (file) =>
            userId ? fetchAttachmentTextHead(userId, file.attachmentId) : Promise.reject(new Error("Not signed in")),
          grid: (file) =>
            userId ? fetchAttachmentGrid(userId, file.attachmentId) : Promise.reject(new Error("Not signed in")),
        },
        undefined,
        scrollRoot,
      ),
    [userId, scrollRoot],
  );

  useEffect(() => {
    store.open();
    return () => store.close();
  }, [store]);

  return store;
}
