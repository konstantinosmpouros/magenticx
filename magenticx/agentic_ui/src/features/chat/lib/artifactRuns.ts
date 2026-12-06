/**
 * Splits a sequence of rendered blocks into runs of presented files and
 * everything else: consecutive `artifact` blocks share one row of tiles
 * (`ArtifactTileRow`), which wraps, rather than stacking one tile per line.
 * Pure, so the run timeline (`TimelineSequence`) and a folded answer group's
 * deliverables (`DeliverableFlow`) group the same way.
 */
import type { TimelineBlock } from "@/shared/lib/types";

export type BlockRun<T> = { kind: "artifacts"; items: T[] } | { kind: "single"; item: T };

export function artifactRuns<T>(items: readonly T[], blockOf: (item: T) => Pick<TimelineBlock, "kind">): BlockRun<T>[] {
  const runs: BlockRun<T>[] = [];
  let open: T[] | null = null;
  for (const item of items) {
    if (blockOf(item).kind === "artifact") {
      if (!open) {
        open = [];
        runs.push({ kind: "artifacts", items: open });
      }
      open.push(item);
      continue;
    }
    open = null;
    runs.push({ kind: "single", item });
  }
  return runs;
}
