import { ChevronLeft, ChevronRight, Minus, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { PDF_ZOOM_STEPS } from "@/features/attachments/lib/pdfjs";
import { PREVIEW_GHOST_BUTTON } from "@/features/attachments/lib/previewStyles";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { cn } from "@/shared/lib/utils";

type PdfToolbarProps = {
  currentPage: number;
  pageCount: number;
  zoom: number;
  onPage: (page: number) => void;
  onZoom: (direction: 1 | -1) => void;
};

const BUTTON = cn(PREVIEW_GHOST_BUTTON, "h-8 w-8 rounded-full");

/**
 * The viewer's floating pill at the bottom centre: previous / next page with
 * "3 / 12", and zoom out / in around the fitted width (100%). It never wraps,
 * so it stays one compact row on a phone.
 */
export function PdfToolbar({ currentPage, pageCount, zoom, onPage, onZoom }: PdfToolbarProps) {
  const { t } = useTranslation("attachments");
  const { percent } = useFormatters();
  return (
    <div
      role="toolbar"
      aria-label={t("preview.pdfControls")}
      className="absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 whitespace-nowrap rounded-full border border-border/60 bg-background/90 px-1.5 py-1 text-[13px] text-foreground shadow-elegant backdrop-blur"
    >
      <button
        type="button"
        aria-label={t("preview.previousPage")}
        className={BUTTON}
        disabled={currentPage <= 1}
        onClick={() => onPage(currentPage - 1)}
      >
        <ChevronLeft className="h-4 w-4" aria-hidden />
      </button>
      <span className="px-1 tabular-nums text-muted-foreground">
        {currentPage} / {pageCount}
      </span>
      <button
        type="button"
        aria-label={t("preview.nextPage")}
        className={BUTTON}
        disabled={currentPage >= pageCount}
        onClick={() => onPage(currentPage + 1)}
      >
        <ChevronRight className="h-4 w-4" aria-hidden />
      </button>
      <span className="mx-1 h-4 w-px bg-border/70" aria-hidden />
      <button
        type="button"
        aria-label={t("preview.zoomOut")}
        className={BUTTON}
        disabled={zoom <= PDF_ZOOM_STEPS[0]}
        onClick={() => onZoom(-1)}
      >
        <Minus className="h-4 w-4" aria-hidden />
      </button>
      <span className="min-w-[3.25rem] px-1 text-center tabular-nums text-muted-foreground">
        {percent(Math.round(zoom * 100) / 100)}
      </span>
      <button
        type="button"
        aria-label={t("preview.zoomIn")}
        className={BUTTON}
        disabled={zoom >= PDF_ZOOM_STEPS[PDF_ZOOM_STEPS.length - 1]}
        onClick={() => onZoom(1)}
      >
        <Plus className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}
