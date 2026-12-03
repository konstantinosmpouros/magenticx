import { useEffect, useMemo, useRef } from "react";

import { fetchAttachmentBlob, saveRemoteImage } from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import type { AttachmentOut, RemoteImageSaver } from "@/shared/lib/types";
import type { SetConversationMessages } from "@/features/chat/handlers/conversations";
import { withMessageAttachment } from "@/features/chat/lib/remoteImageSaver";

type Options = {
  userId: string | null;
  conversationId: string | null;
  setConversationMessages: SetConversationMessages;
};

/** Statuses worth asking again later (in another mount): rate limited, unreachable. */
const isTransient = (error: unknown): boolean =>
  !(error instanceof ApiError) || error.status === 0 || error.status === 429 || error.status >= 500;

/**
 * The open conversation's `RemoteImageSaver` (provided to the chat as
 * `RemoteImageSaverContext`): saves a picture from another site on one of its
 * answers, once.
 *
 * - **One request per image and answer.** Requests are kept by
 *   (user, conversation, message, URL) for the whole session, so the answer's
 *   images re-rendering on every frame, remounting as the list scrolls, or
 *   rendering in two places (a folded answer group) all share the first
 *   request. A "no image" answer (404 / 422) is kept too: it will not change.
 *   A transient failure (429, a network error) is forgotten once it settles,
 *   so the image may be tried again the next time it is shown.
 * - **The saved row goes into the messages on screen**, so the answer finds
 *   it by URL on its next render and shows it from its blob; the cached copy
 *   of the conversation is dropped on leave (it no longer matches the screen),
 *   so a reopen reads the row from the server.
 *
 * Null when there is no signed-in user or no saved conversation.
 */
export function useConversationRemoteImages({
  userId,
  conversationId,
  setConversationMessages,
}: Options): RemoteImageSaver | null {
  const requestsRef = useRef(new Map<string, Promise<AttachmentOut | null>>());
  const setMessagesRef = useRef(setConversationMessages);
  setMessagesRef.current = setConversationMessages;
  // Another account's requests are never shared.
  useEffect(() => {
    requestsRef.current.clear();
  }, [userId]);

  return useMemo(() => {
    if (!userId || !conversationId) return null;
    const save = (messageId: string, url: string): Promise<AttachmentOut | null> => {
      const key = [userId, conversationId, messageId, url].join("\u0000");
      const known = requestsRef.current.get(key);
      if (known) return known;
      const request = saveRemoteImage(userId, conversationId, messageId, url)
        .then((attachment) => {
          if (attachment) {
            // Only while this conversation is the one open: the setter writes
            // the open conversation, and `withMessageAttachment` leaves a list
            // without this message untouched.
            setMessagesRef.current((prev) => withMessageAttachment(prev, messageId, attachment));
          }
          return attachment;
        })
        .catch((error: unknown) => {
          if (isTransient(error)) requestsRef.current.delete(key);
          return null;
        });
      requestsRef.current.set(key, request);
      return request;
    };
    const load = (messageId: string, attachment: AttachmentOut): Promise<Blob> => {
      if (!attachment.blobId) return Promise.reject(new Error("This image has no stored bytes."));
      return fetchAttachmentBlob({ userId, conversationId, messageId, blobId: attachment.blobId });
    };
    return { userId, conversationId, save, load };
  }, [userId, conversationId]);
}
