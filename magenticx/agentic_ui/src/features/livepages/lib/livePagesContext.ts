/**
 * The live pages of the conversation on screen, for the cards in its answers:
 * who owns them, every version on this branch, and how to open one beside the
 * chat. Provided by the chat page around the chat body only. Everywhere else
 * an answer is drawn (a public share, the agent map) there is nothing here, so
 * the card shows no page and offers no action.
 */
import { createContext, useContext } from "react";

import type { LivePageVersion } from "@/shared/lib/types";

export type LivePages = {
  userId: string;
  conversationId: string;
  /** Oldest first. */
  versions: readonly LivePageVersion[];
  /** Opens a version beside the chat; `anchor` is what was clicked, kept in place as the chat narrows. */
  open: (versionId: string, anchor?: HTMLElement | null) => void;
  /** Stops the answer that is being written, and the page it makes with it; null while none is. */
  onStop: (() => void) | null;
};

export const LivePagesContext = createContext<LivePages | null>(null);

export const useLivePages = (): LivePages | null => useContext(LivePagesContext);
