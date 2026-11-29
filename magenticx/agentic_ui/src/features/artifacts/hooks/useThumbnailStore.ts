import { useEffect, useMemo } from "react";

import { fetchAttachmentTextHead, fetchAttachmentThumbnail } from "@/shared/lib/api";
import { ThumbnailStore } from "@/features/artifacts/lib/thumbnailStore";

/**
 * useThumbnailStore — the Artifacts page's one thumbnail store, for its user.
 *
 * Previews come from the bridge's thumbnail route (owner-checked like the
 * download): a WebP at the width the card or row asks for, or a text file's
 * first 2 KB. Never the whole file. Every object URL is revoked when the page
 * goes.
 */
export function useThumbnailStore(userId: string | null): ThumbnailStore {
  const store = useMemo(
    () =>
      new ThumbnailStore({
        image: (file, width) =>
          userId
            ? fetchAttachmentThumbnail(userId, file.attachmentId, width)
            : Promise.reject(new Error("Not signed in")),
        text: (file) =>
          userId ? fetchAttachmentTextHead(userId, file.attachmentId) : Promise.reject(new Error("Not signed in")),
      }),
    [userId],
  );

  useEffect(() => {
    store.open();
    return () => store.close();
  }, [store]);

  return store;
}
