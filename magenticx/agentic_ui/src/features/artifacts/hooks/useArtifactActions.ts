import { useCallback, useEffect, useRef, useState } from "react";

import { useToast } from "@/shared/hooks/use-toast";
import { downloadAttachment, fetchAttachmentBlob } from "@/shared/lib/api";
import { toastError } from "@/shared/lib/toast";
import type { UserFile } from "@/shared/lib/types";
import { useAttachmentPreview } from "@/features/attachments/hooks/useAttachmentPreview";
import { imageMimeType } from "@/features/artifacts/lib/fileView";
import type { ThumbnailStore } from "@/features/artifacts/lib/thumbnailStore";

/**
 * useArtifactActions — what a row of the Artifacts page can do with its file:
 * preview it, download it. The page's files come from many conversations, so
 * unlike the chat (which previews against the open conversation) every action
 * carries the file's own conversation and message.
 *
 * Previews reuse the chat's two overlays (`useAttachmentPreview`): images open
 * in the image lightbox, everything else in the attachment preview panel. An
 * image's bytes come through the download route (the inline preview route
 * refuses images by design) into an object URL with the image's own type, and
 * are rendered by an `<img>`, which never runs script — an SVG included.
 *
 * An image whose thumbnail already loaded opens from the page's thumbnail
 * store instead of downloading again: today a thumbnail IS the whole image
 * (there is no thumbnail route). Once the bridge serves real thumbnails, drop
 * that shortcut, or the lightbox would show the small one.
 */
export function useArtifactActions(userId: string | null, thumbnails: ThumbnailStore) {
  const { toast } = useToast();
  const preview = useAttachmentPreview();
  const { setSelectedImage, openFilePreview, closeFilePreview } = preview;
  // The file whose preview is open: the panel's own Download needs its ids.
  const [previewFile, setPreviewFile] = useState<UserFile | null>(null);
  const [imageName, setImageName] = useState<string | undefined>(undefined);
  const [loadingImageId, setLoadingImageId] = useState<string | null>(null);
  const imageUrlRef = useRef<string | null>(null);

  const releaseImageUrl = useCallback(() => {
    if (imageUrlRef.current) URL.revokeObjectURL(imageUrlRef.current);
    imageUrlRef.current = null;
  }, []);

  // An object URL outlives nothing: released when the page goes.
  useEffect(() => releaseImageUrl, [releaseImageUrl]);

  const download = useCallback(
    async (file: UserFile) => {
      if (!userId) return;
      try {
        toast({ title: "Download starting", description: `Preparing ${file.fileName}`, duration: 2000 });
        await downloadAttachment({
          userId,
          conversationId: file.conversationId,
          messageId: file.messageId,
          blobId: file.blobId,
          filename: file.fileName,
        });
      } catch (error) {
        toastError(toast, "Download failed", error, {
          description: "Unable to download the file. Please try again.",
          duration: 3000,
        });
      }
    },
    [toast, userId],
  );

  const openPreview = useCallback(
    async (file: UserFile) => {
      if (!userId) return;
      if (file.type !== "image") {
        setPreviewFile(file);
        openFilePreview(
          {
            id: file.attachmentId,
            name: file.fileName,
            mime: file.mime,
            size: file.size ?? undefined,
            blobId: file.blobId,
          },
          { id: file.messageId },
        );
        return;
      }
      const thumbnail = thumbnails.peek(file.attachmentId);
      if (thumbnail) {
        // The store owns (and revokes) this URL; the lightbox only borrows it.
        setImageName(file.fileName);
        setSelectedImage(thumbnail);
        return;
      }
      setLoadingImageId(file.attachmentId);
      try {
        const bytes = await fetchAttachmentBlob({
          userId,
          conversationId: file.conversationId,
          messageId: file.messageId,
          blobId: file.blobId,
        });
        releaseImageUrl();
        imageUrlRef.current = URL.createObjectURL(new Blob([bytes], { type: imageMimeType(file) }));
        setImageName(file.fileName);
        setSelectedImage(imageUrlRef.current);
      } catch (error) {
        toastError(toast, "Preview failed", error, {
          description: "Unable to open this image. Try downloading it instead.",
          duration: 3000,
        });
      } finally {
        setLoadingImageId(null);
      }
    },
    [openFilePreview, releaseImageUrl, setSelectedImage, thumbnails, toast, userId],
  );

  // Stable, so the memoized cards and rows are not all re-rendered with the page.
  const openFile = useCallback((file: UserFile) => void openPreview(file), [openPreview]);
  const downloadFile = useCallback((file: UserFile) => void download(file), [download]);

  const closeImage = useCallback(() => {
    setSelectedImage(null);
    // The lightbox keeps showing the image while it fades out, so the URL is
    // released on the next open or when the page goes, not here.
  }, [setSelectedImage]);

  const closePreview = useCallback(() => {
    closeFilePreview();
  }, [closeFilePreview]);

  return {
    /** The preview panel's target, and the file (with its conversation) behind it. */
    filePreview: preview.selectedFilePreview,
    previewFile,
    /** The image lightbox's source (an object URL), and its download name. */
    imageSrc: preview.selectedImage,
    imageName,
    /** The image row whose bytes are being fetched — its Preview button spins. */
    loadingImageId,
    openPreview: openFile,
    download: downloadFile,
    closePreview,
    closeImage,
  };
}
