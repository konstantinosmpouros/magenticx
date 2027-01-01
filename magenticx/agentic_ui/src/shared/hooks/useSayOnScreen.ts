/**
 * Says that the person has something in front of them: a chat, a workflow's page.
 * The bridge waits ten seconds before it tells their phone, and stays quiet about
 * what was seen by then.
 *
 * In front means: its page is the one open, its tab is visible, and the mouse or
 * the keyboard moved lately. A page left open on a computer nobody sits at does
 * not count, and counts again at the first movement. A call that fails costs one
 * notification too many.
 */
import { useEffect, useRef } from "react";

/** Without a movement for this long, the person may have left. */
const AWAY_MS = 120_000;
/** A question reaches the screen a moment before the bridge has it saved, so it is said twice. */
const AGAIN_MS = 2_000;
const MOVEMENTS = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"] as const;

/**
 * `say` is the call (a stable function for what is in front, `null` for nothing).
 * `news` names what is new in it; a change of it is told again. `always`: the
 * person has it without looking.
 */
export function useSayOnScreen(say: (() => Promise<void>) | null, news: string, always = false): void {
  const movedAt = useRef(Date.now());
  useEffect(() => {
    if (!say) return;
    let told = false;
    let again: number | undefined;
    const send = () =>
      void say().catch((error: unknown) => {
        if (import.meta.env.DEV) console.warn("Could not say what is on the screen:", error);
      });
    const tell = () => {
      const looking = document.visibilityState === "visible" && Date.now() - movedAt.current <= AWAY_MS;
      if (told || !(always || looking)) return;
      told = true;
      send();
      again = window.setTimeout(send, AGAIN_MS);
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
  }, [say, news, always]);
}
