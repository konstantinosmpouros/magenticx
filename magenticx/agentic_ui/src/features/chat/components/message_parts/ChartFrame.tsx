/**
 * A chart's card around its drawing: the frame, its label, its title. Shared
 * by the chart itself and by its place before it is there (`LazyChartCard`), so
 * one becomes the other without moving anything under it. In a file of its own
 * because the chart's pulls in recharts.
 */
import { useTranslation } from "react-i18next";
import { BarChart3 } from "lucide-react";

export const CHART_FRAME =
  "group/chart relative overflow-hidden rounded-2xl border border-border/50 bg-gradient-to-br from-muted/40 to-muted/5 p-3.5";
/** The drawing's height. */
export const CHART_HEIGHT = "h-56";

/** The words over a chart; while its title is not known, a bar in its place. */
export function ChartCaption({ title, subtitle }: { title: string; subtitle?: string }) {
  const { t } = useTranslation("chat");
  return (
    <figcaption className="mb-2 pr-9">
      <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-primary/70">
        <BarChart3 size={11} aria-hidden="true" />
        <span>{t("chart.label")}</span>
      </div>
      {title ? (
        <div className="mt-1.5 truncate text-sm font-semibold text-foreground">{title}</div>
      ) : (
        <div className="mt-1.5 flex h-5 items-center">
          <div className="loading-skeleton h-3 w-2/5 rounded" />
        </div>
      )}
      {subtitle ? <div className="mt-0.5 line-clamp-2 text-xs leading-snug text-muted-foreground/80">{subtitle}</div> : null}
    </figcaption>
  );
}
