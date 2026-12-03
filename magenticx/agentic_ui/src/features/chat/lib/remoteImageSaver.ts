/**
 * Saves an answer's pictures from other sites on the answer (`RemoteImageSaver`),
 * so the conversation shows them from then on without asking the site again.
 *
 * A context, like `canvasOpener`: the chat page provides it for the open
 * conversation (`useConversationRemoteImages`); every other place that renders
 * messages (a public share, the agent builder's Try it panel) provides
 * nothing, and its images are only displayed through the bridge.
 */
import { createContext, useContext } from "react";

import type { AttachmentOut, MessageOut, RemoteImageSaver } from "@/shared/lib/types";

export const RemoteImageSaverContext = createContext<RemoteImageSaver | null>(null);

/** The saver for the open conversation, or null where there is none. */
export function useRemoteImageSaver(): RemoteImageSaver | null {
  return useContext(RemoteImageSaverContext);
}

/**
 * `messages` with `attachment` on the message `messageId`: replacing the row
 * of the same id (the bridge answers the same row when asked twice), else
 * added. The list itself is returned when the message is not in it, so a
 * conversation left meanwhile is not re-rendered for nothing.
 */
export function withMessageAttachment(
  messages: MessageOut[],
  messageId: string,
  attachment: AttachmentOut,
): MessageOut[] {
  if (!messages.some((message) => message.id === messageId)) return messages;
  return messages.map((message) => {
    if (message.id !== messageId) return message;
    const others = (message.attachments ?? []).filter((existing) => existing.id !== attachment.id);
    return { ...message, attachments: [...others, attachment] };
  });
}
