import * as React from "react";
import { Minus, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { SHEET_ZOOM_STEPS } from "@/features/attachments/lib/sheetZoom";
import { PREVIEW_GHOST_BUTTON } from "@/features/attachments/lib/previewStyles";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { cn } from "@/shared/lib/utils";

type SheetTabsBarProps = {
  sheets: string[];
  active: number;
  onSelect: (index: number) => void;
  zoom: number;
  onZoom: (direction: 1 | -1) => void;
};

const ZOOM_BUTTON = cn(PREVIEW_GHOST_BUTTON, "h-8 w-8 rounded-full");

/**
 * The workbook's bottom bar, as in Excel: the sheet tabs on the left (a strip
 * that scrolls sideways when there are many), the zoom pill on the right in
 * the PDF toolbar's look. Arrow keys move between tabs.
 */
export function SheetTabsBar({ sheets, active, onSelect, zoom, onZoom }: SheetTabsBarProps) {
  const { t } = useTranslation("attachments");
  const { percent } = useFormatters();
  const tabRefs = React.useRef<(HTMLButtonElement | null)[]>([]);

  // The active tab scrolls into the strip when it changes.
  React.useEffect(() => {
    tabRefs.current[active]?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const jump = event.key === "Home" ? 0 : event.key === "End" ? sheets.length - 1 : null;
    if (!step && jump === null) return;
    event.preventDefault();
    const next = jump ?? (active + step + sheets.length) % sheets.length;
    onSelect(next);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className="flex h-12 shrink-0 items-center gap-2 border-t border-border/50 bg-background pl-2 pr-2 sm:pl-3">
      <div
        role="tablist"
        aria-label={t("preview.sheets")}
        onKeyDown={handleKeyDown}
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overscroll-x-contain py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {sheets.map((name, index) => {
          const selected = index === active;
          return (
            <button
              key={`${index}:${name}`}
              ref={(el) => {
                tabRefs.current[index] = el;
              }}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => onSelect(index)}
              className={cn(
                "relative h-8 max-w-[12rem] shrink-0 truncate rounded-full px-3.5 text-[13px] transition-colors after:absolute after:-inset-y-1.5 after:inset-x-0 after:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                selected
                  ? "bg-muted font-medium text-foreground shadow-[inset_0_0_0_1px_hsl(var(--border))]"
                  : "text-muted-foreground hover:bg-[hsl(var(--hover-surface))] hover:text-foreground",
              )}
            >
              {name}
            </button>
          );
        })}
      </div>
      <div
        role="toolbar"
        aria-label={t("preview.zoom")}
        className="flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full border border-border/60 bg-background/90 px-1 py-0.5 text-[13px] text-foreground shadow-elegant"
      >
        <button
          type="button"
          aria-label={t("preview.zoomOut")}
          className={ZOOM_BUTTON}
          disabled={zoom <= SHEET_ZOOM_STEPS[0]}
          onClick={() => onZoom(-1)}
        >
          <Minus className="h-4 w-4" aria-hidden />
        </button>
        <span className="min-w-[3rem] text-center tabular-nums text-muted-foreground">{percent(Math.round(zoom * 100) / 100)}</span>
        <button
          type="button"
          aria-label={t("preview.zoomIn")}
          className={ZOOM_BUTTON}
          disabled={zoom >= SHEET_ZOOM_STEPS[SHEET_ZOOM_STEPS.length - 1]}
          onClick={() => onZoom(1)}
        >
          <Plus className="h-4 w-4" aria-hidden />
        </button>
      </div>
    </div>
  );
}
