import { useCallback, useMemo } from "react";

import { remoteImageKey } from "@/shared/lib/messageImages";
import type { AttachmentOut, MessageImages, MessageOut } from "@/shared/lib/types";
import { useRemoteImageSaver } from "@/features/chat/lib/remoteImageSaver";

/** A message the bridge is still writing (`messages.streaming_status`). */
const IN_FLIGHT_STATUSES = new Set(["queued", "running", "cancelling"]);

/**
 * One answer's `MessageImages`, for the images in its own text: the
 * conversation's saver narrowed to this message, its saved remote images by
 * URL, and whether it can be saved to yet.
 *
 * `streaming` is the answer being live on this screen. The message also counts
 * as not saved while its id is an optimistic `temp-` one or the bridge still
 * marks it in flight: the bridge checks an image's URL against the stored
 * text, which exists only once the run has finished.
 *
 * Null outside the chat page (no saver) or without a message.
 */
export function useMessageImagesValue(
  message: MessageOut | undefined,
  streaming: boolean,
): MessageImages | null {
  const saver = useRemoteImageSaver();
  const id = message?.id ?? null;
  const persisted =
    id !== null &&
    !id.startsWith("temp-") &&
    !IN_FLIGHT_STATUSES.has(message?.streamingStatus ?? "");
  const messageId = persisted ? id : null;

  const attachments = message?.attachments;
  const saved = useMemo(() => {
    const byUrl = new Map<string, AttachmentOut>();
    for (const attachment of attachments ?? []) {
      if (attachment.origin !== "remote_image" || !attachment.blobId || !attachment.sourceUrl) continue;
      const key = remoteImageKey(attachment.sourceUrl);
      if (key) byUrl.set(key, attachment);
    }
    return byUrl;
  }, [attachments]);

  const save = useCallback(
    (url: string) => (saver && messageId ? saver.save(messageId, url) : Promise.resolve(null)),
    [saver, messageId],
  );
  const load = useCallback(
    (attachment: AttachmentOut) =>
      saver && id ? saver.load(id, attachment) : Promise.reject(new Error("No conversation.")),
    [saver, id],
  );

  const present = message !== undefined;
  return useMemo(
    () =>
      saver && present
        ? {
            userId: saver.userId,
            conversationId: saver.conversationId,
            messageId,
            streaming,
            saved,
            save,
            load,
          }
        : null,
    [saver, present, messageId, streaming, saved, save, load],
  );
}
