import { groupWorkedDurationMs } from "@/features/chat/lib/workedRow";
import type { WorkedLeg } from "@/shared/lib/types";

/**
 * How long an answer worked, in ms, for its "Worked for …" row: one leg per
 * run — one for a plain answer, one per message of an answer group — summed.
 * Null when no run left any times.
 *
 * Nothing ticks: a live row shows only "Working…" (no clock), so the figure is
 * read when the component renders and matters once every leg has settled.
 */
export function useRunDuration(legs: readonly WorkedLeg[]): number | null {
  return groupWorkedDurationMs(legs, Date.now());
}
