import { useEffect, useReducer } from "react";

/**
 * The time, for words that depend on it ("in 2 days"). The component renders
 * again at the moment they change (`changesAt` of the time given, in ms, a day
 * away at most; null: they never do) and when the page comes back into view,
 * where a timer may have slept. No clock ticks in between.
 */
export function useNowUntil(changesAt: (now: Date) => number | null): Date {
  const [reads, readAgain] = useReducer((n: number) => n + 1, 0);
  // Of this render: what else makes the card render (a run began) finds the time as it is.
  const now = new Date();
  const next = changesAt(now);
  useEffect(() => {
    if (next === null) return undefined;
    const timer = window.setTimeout(readAgain, Math.max(0, next - Date.now()));
    const onReturn = () => {
      if (document.visibilityState === "visible") readAgain();
    };
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onReturn);
    };
    // `reads` too: a timer that came early has the same moment to wait for again.
  }, [next, reads]);
  return now;
}
