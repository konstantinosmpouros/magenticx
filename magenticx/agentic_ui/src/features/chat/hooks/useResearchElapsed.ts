import { useRef } from "react";

import type { ResearchBlock } from "@/shared/lib/types";
import { useTaskClock } from "@/features/chat/hooks/useTaskClock";

/**
 * How long a research has worked, in whole seconds: the last event's own
 * counter plus the time since that event arrived, so it ticks between events.
 * It never goes back: when the service's clock is behind what is on screen (a
 * wait it does not count), the number holds until the clock has caught up.
 * `counters` is a new object with every progress event, which is how an event
 * that repeats the same second still counts as news. Null before the first.
 * `ticking` off (its card is off screen): it says the time and does not count on.
 */
export function useResearchElapsed(counters: ResearchBlock["counters"], ticking: boolean): number | null {
  const now = useTaskClock(ticking);
  const event = useRef<{ counters: ResearchBlock["counters"]; at: number }>({ counters: null, at: 0 });
  const shown = useRef(0);
  if (!counters) return null;
  if (event.current.counters !== counters) event.current = { counters, at: Date.now() };
  const since = Math.max(0, now - event.current.at) / 1000;
  shown.current = Math.max(shown.current, Math.floor(counters.elapsedS + since));
  return shown.current;
}
