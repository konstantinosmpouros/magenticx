import { useEffect, useState } from "react";

import type { Caption } from "@/features/voice/lib/captions";

/** Letters appear in small steps: smooth to read, and few renders. */
const STEP_MS = 60;
/** The last words stay this long after the voice stops. */
const LINGER_MS = 900;

/** The words the voice is saying right now, for as long as it speaks and a moment after. */
export function useSpokenCaption(read: () => Caption | null, speaking: boolean): Caption | null {
  const [caption, setCaption] = useState<Caption | null>(null);
  useEffect(() => {
    if (!speaking) {
      const id = window.setTimeout(() => setCaption(null), LINGER_MS);
      return () => window.clearTimeout(id);
    }
    const id = window.setInterval(() => {
      const next = read();
      // Silence between two pieces keeps the words that were there.
      if (!next) return;
      setCaption((now) => (now?.text === next.text && now.shown === next.shown ? now : next));
    }, STEP_MS);
    return () => window.clearInterval(id);
  }, [read, speaking]);
  return caption;
}
