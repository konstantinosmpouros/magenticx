import type { RefObject } from "react";

import { LivePageMessageSchema } from "@/shared/lib/schemas";
import { LIVE_PAGE_TEXT_LIMIT } from "@/shared/lib/livePages";

import { userJustPressed } from "../lib/pageFrame";
import { useFrameMessage } from "./useFrameMessage";

/**
 * "Send to chat": the text a page posts from its own button, heard only from
 * its own frame (`useFrameMessage`) and only just after the user pressed
 * something, so a page cannot write by itself. Longer text than the limit is
 * refused whole: cut, it would lose answers without saying so.
 */
export function usePageMessages(
  frame: RefObject<HTMLIFrameElement>,
  handlers: { onText: (text: string) => void; onTooLong: () => void },
): void {
  useFrameMessage(frame, LivePageMessageSchema, (message) => {
    if (!userJustPressed()) return;
    const text = message.text.trim();
    if (!text) return;
    if (text.length > LIVE_PAGE_TEXT_LIMIT) handlers.onTooLong();
    else handlers.onText(text);
  });
}
