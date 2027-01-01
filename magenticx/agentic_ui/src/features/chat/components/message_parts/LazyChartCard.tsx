import { lazy, Suspense, useEffect } from "react";
import type { ChartBlock } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { CHART_FRAME, CHART_HEIGHT, ChartCaption } from "./ChartFrame";

// Charts pull in recharts (~300 KB) and most conversations never draw one, so
// the card is its own chunk (plan 45), fetched the first time a chart shows.
const loadChartCard = () => import("./ChartCard");
const ChartCard = lazy(() => loadChartCard().then((m) => ({ default: m.ChartCard })));

/** Bars of a chart that is not there yet, as shares of its height. */
const BARS = ["h-2/5", "h-3/5", "h-1/2", "h-4/5", "h-2/3", "h-full", "h-3/4"];

/** The chart's card with a skeleton for its drawing: the same frame, words and height. */
function ChartPlace({ title, subtitle, className }: { title: string; subtitle?: string; className?: string }) {
  return (
    <figure className={cn(CHART_FRAME, "w-full", className)} aria-busy data-testid="chart-place">
      <ChartCaption title={title} subtitle={subtitle} />
      <div aria-hidden className={cn("flex items-end gap-[6%] px-[4%] pb-6 pt-4", CHART_HEIGHT)}>
        {BARS.map((height) => (
          <span key={height} className={cn("loading-skeleton flex-1 rounded-t-md", height)} />
        ))}
      </div>
    </figure>
  );
}

/** A chart while the agent writes it: its title as it comes. The code that draws it is fetched meanwhile. */
export function ChartDraftCard({ title, subtitle }: { title: string; subtitle?: string }) {
  useEffect(() => {
    // Offline, the card fetches it again when it shows, and says so there.
    loadChartCard().catch(() => undefined);
  }, []);
  return <ChartPlace title={title} subtitle={subtitle} className="motion-safe:animate-in motion-safe:fade-in" />;
}

/**
 * A chart block as it appears in an answer: the real ChartCard once its chunk
 * has loaded, and until then its place, so the text below it doesn't jump when
 * the chart arrives.
 */
export function LazyChartCard({ block }: { block: ChartBlock }) {
  return (
    <Suspense fallback={<ChartPlace title={block.title} subtitle={block.subtitle} />}>
      <ChartCard block={block} />
    </Suspense>
  );
}
