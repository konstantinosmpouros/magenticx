/**
 * A workflow row's run strip (the preview's `wf-hist`): its last runs as
 * small ticks, oldest left — a failure stands taller and red, a run in
 * progress pulses (motion allowed). Read as one image with a spoken summary
 * ("Last runs: succeeded, failed"), so colour is never the only signal.
 * Built here because nothing ready-made draws a run sparkline this small; it
 * is a few spans.
 */
import type { WorkflowRunTick } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { RUN_TICK, runStripLabel } from "@/features/automations/lib/runStrip";

export function RunStrip({
  ticks,
  className,
}: {
  ticks: readonly WorkflowRunTick[];
  className?: string;
}) {
  if (!ticks.length) return null;
  return (
    <span
      role="img"
      aria-label={runStripLabel(ticks)}
      title={runStripLabel(ticks)}
      data-testid="run-strip"
      className={cn("inline-flex h-4 flex-shrink-0 items-end gap-0.5", className)}
    >
      {ticks.map((tick) => (
        <i
          key={tick.id}
          data-run-status={tick.status}
          className={cn("block w-1 rounded-sm", RUN_TICK[tick.status].className)}
          style={{ height: RUN_TICK[tick.status].height }}
        />
      ))}
    </span>
  );
}
