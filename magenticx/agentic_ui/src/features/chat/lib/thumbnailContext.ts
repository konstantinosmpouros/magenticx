/**
 * The chat's thumbnail store, for the artifact tiles of its answers: one per
 * chat body (`ChatBody` provides it), so a file presented twice, or an answer
 * re-rendered as it streams, is fetched once, and every tile of the
 * conversation shares one bounded queue. Absent (null) where there is no
 * owner to fetch for — a public share, the agent builder's Try it panel, the
 * agent map — and the tiles show their type icon there instead.
 */
import { createContext, useContext } from "react";

import type { ThumbnailStore } from "@/shared/lib/thumbnailStore";

export const ChatThumbnailContext = createContext<ThumbnailStore | null>(null);

/** The chat's thumbnail store, or null where previews are not fetched. */
export function useChatThumbnails(): ThumbnailStore | null {
  return useContext(ChatThumbnailContext);
}

/** The chat's scroll box (Radix ScrollArea's viewport): tiles load as they near ITS edge. */
export const CHAT_SCROLL_ROOT = "[data-radix-scroll-area-viewport]";
