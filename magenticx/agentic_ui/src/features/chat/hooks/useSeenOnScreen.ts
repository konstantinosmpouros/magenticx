/**
 * Tell the bridge that the person is reading this chat, so their phone stays
 * quiet about it. The bridge waits ten seconds before it tells the phone of an
 * answer, a question or an approval in a chat.
 *
 * Reading means: the chat is the one open, its tab is visible, and the mouse or
 * the keyboard moved lately. A chat left open on a computer nobody sits at does
 * not count, and counts again at the first movement. In a voice conversation the
 * person hears the answer, whatever is on the screen. A call that fails costs one
 * notification too many.
 */
import { useEffect, useRef } from "react";

import { markConversationSeen } from "@/shared/lib/api";

/** Without a movement for this long, the person may have left. */
const AWAY_MS = 120_000;
/** A question reaches the screen a moment before the bridge has it saved, so it is said twice. */
const AGAIN_MS = 2_000;
const MOVEMENTS = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"] as const;

/** `news` names what is new in the chat (the last answer, what waits); a change of it is told again. */
export function useSeenOnScreen(
  userId: string | null | undefined,
  conversationId: string | null | undefined,
  news: string,
  inVoice = false,
): void {
  const movedAt = useRef(Date.now());
  useEffect(() => {
    if (!userId || !conversationId) return;
    let told = false;
    let again: number | undefined;
    const say = () =>
      markConversationSeen(userId, conversationId).catch((error: unknown) => {
        if (import.meta.env.DEV) console.warn("Could not say that a chat was seen:", error);
      });
    const tell = () => {
      const looking = document.visibilityState === "visible" && Date.now() - movedAt.current <= AWAY_MS;
      if (told || !(inVoice || looking)) return;
      told = true;
      void say();
      again = window.setTimeout(() => void say(), AGAIN_MS);
    };
    const moved = () => {
      movedAt.current = Date.now();
      tell();
    };
    const shown = () => {
      if (document.visibilityState === "visible") moved();
    };
    MOVEMENTS.forEach((name) => window.addEventListener(name, moved, { passive: true }));
    document.addEventListener("visibilitychange", shown);
    tell();
    return () => {
      window.clearTimeout(again);
      MOVEMENTS.forEach((name) => window.removeEventListener(name, moved));
      document.removeEventListener("visibilitychange", shown);
    };
  }, [userId, conversationId, news, inVoice]);
}
