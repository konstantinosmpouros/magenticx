import type { CompanionState } from "@/shared/lib/types";
import { Companion } from "@/shared/ui/companion";
import { ProgressRing } from "@/shared/ui/progress-ring";

type PetProgressProps = {
  settled: number;
  total: number;
  /** Edge length of the ring, in px. */
  size: number;
};

/** The ring's stroke and the air between it and the pet. */
const STROKE = 2;
const INSET = 1.5;

/**
 * The checklist's progress as the platform's pet inside a gradient ring that
 * fills as lessons are settled: the same Companion as the chat's greeting, at
 * icon size (compact: no shadow, no effects), idling. Its own CSS holds every
 * pose still under reduced motion. Decorative: the card says the numbers.
 */
export function PetProgress({ settled, total, size }: PetProgressProps) {
  const state: CompanionState = "idle";
  return (
    <ProgressRing completed={settled} total={total} size={size} strokeWidth={STROKE} gradient>
      <Companion compact size={size - 2 * (STROKE + INSET)} state={state} />
    </ProgressRing>
  );
}
