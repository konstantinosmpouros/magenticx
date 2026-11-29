import { useEffect, useMemo } from "react";

import { fetchAttachmentBlob } from "@/shared/lib/api";
import { ThumbnailStore } from "@/features/artifacts/lib/thumbnailStore";

/**
 * useThumbnailStore — the Artifacts page's one thumbnail store, for its user.
 *
 * Thumbnails come through the same authenticated download route the image
 * lightbox uses (there is no thumbnail route on the bridge yet), each against
 * the file's own conversation and message. Every object URL is revoked when
 * the page goes.
 */
export function useThumbnailStore(userId: string | null): ThumbnailStore {
  const store = useMemo(
    () =>
      new ThumbnailStore((file) => {
        if (!userId) return Promise.reject(new Error("Not signed in"));
        return fetchAttachmentBlob({
          userId,
          conversationId: file.conversationId,
          messageId: file.messageId,
          blobId: file.blobId,
        });
      }),
    [userId],
  );

  useEffect(() => {
    store.open();
    return () => store.close();
  }, [store]);

  return store;
}
