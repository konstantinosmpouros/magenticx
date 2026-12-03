import type { ReactNode } from "react";

import { MessageImagesContext } from "@/shared/lib/messageImages";
import type { MessageOut } from "@/shared/lib/types";
import { useMessageImagesValue } from "@/features/chat/hooks/useMessageImagesValue";

/**
 * Gives the Markdown images of an answer's own text their answer
 * (`MessageImagesContext`), so a picture from another site is saved on it once
 * and shown from the conversation after that. Wraps only the answer's text
 * blocks: a thought or a tool's output is not the message's text, and the
 * bridge would refuse to save an image from it.
 */
export function MessageImagesProvider({
  message,
  streaming,
  children,
}: {
  message: MessageOut | undefined;
  /** The answer is live on this screen. */
  streaming: boolean;
  children: ReactNode;
}) {
  const value = useMessageImagesValue(message, streaming);
  return <MessageImagesContext.Provider value={value}>{children}</MessageImagesContext.Provider>;
}
