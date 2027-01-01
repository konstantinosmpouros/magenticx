/**
 * The header over an open live page: the way back to the side panel when it was
 * opened from there, its title (a menu of its versions, when
 * there are more), Page | Files, download, cover the chat (not where it always
 * does) and close. The height, the buttons and their hints are the canvas's,
 * since both stand in the same place.
 */
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronDown, Download, LoaderCircle, Maximize2, Minimize2, X } from "lucide-react";

import { CanvasHint } from "@/features/canvas/components/canvas_parts/CanvasHint";
import { HEADER_ICON_BUTTON } from "@/features/canvas/lib/headerButton";
import type { LivePageSlot, LivePageVersion } from "@/shared/lib/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Segmented } from "@/shared/ui/segmented";

export type LivePageView = "page" | "files";

export function LivePageHeader({
  page,
  versions,
  view,
  onView,
  downloading,
  onDownload,
  onSelectVersion,
  onBack,
  slot,
}: {
  /** Null while the conversation loads, or when it has no such page. */
  page: LivePageVersion | null;
  /** The same page's versions, newest first. */
  versions: readonly LivePageVersion[];
  view: LivePageView;
  onView: (view: LivePageView) => void;
  downloading: boolean;
  onDownload: () => void;
  onSelectVersion: (versionId: string) => void;
  /** Back to where the page was opened from; null when closing it is the only way. */
  onBack: (() => void) | null;
  slot: LivePageSlot;
}) {
  const { t } = useTranslation(["livepages", "common"]);
  const title = page?.title || t("card.kind");
  const cover = slot.fullscreen ? t("panel.exitFullscreen") : t("panel.fullscreen");
  return (
    <header className="flex h-14 shrink-0 items-center gap-1 border-b border-border/70 px-2 sm:px-3 md:h-[var(--canvas-header-h,4rem)]">
      {onBack ? (
        <CanvasHint label={t("panel.back")}>
          <button type="button" className={HEADER_ICON_BUTTON} aria-label={t("panel.back")} onClick={onBack}>
            <ArrowLeft />
          </button>
        </CanvasHint>
      ) : null}
      {page && versions.length > 1 ? (
        <DropdownMenu>
          <CanvasHint label={t("panel.versions")}>
            <DropdownMenuTrigger
              className="group flex min-w-0 items-center gap-1 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted focus-ring [@media(pointer:coarse)]:min-h-11"
              aria-label={t("panel.versionsOf", { title, version: page.version })}
            >
              <span className="truncate text-[15px] font-semibold text-foreground">{title}</span>
              <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
            </DropdownMenuTrigger>
          </CanvasHint>
          <DropdownMenuContent align="start" className="max-h-80 w-64 overflow-y-auto">
            <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">{t("panel.versions")}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={page.versionId} onValueChange={onSelectVersion}>
              {versions.map((one, index) => (
                <DropdownMenuRadioItem key={one.versionId} value={one.versionId}>
                  {t(index === 0 ? "panel.versionLatest" : "panel.version", { version: one.version })}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <h2 className="min-w-0 truncate px-2 text-[15px] font-semibold text-foreground">{title}</h2>
      )}

      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        {page ? (
          <>
            <div className="mr-1 w-[9.5rem]">
              <Segmented
                size="sm"
                value={view}
                onChange={onView}
                ariaLabel={t("panel.view")}
                options={[
                  { id: "page", label: t("panel.page") },
                  { id: "files", label: t("panel.files") },
                ]}
              />
            </div>
            <CanvasHint label={t("download.short")}>
              <button
                type="button"
                className={HEADER_ICON_BUTTON}
                aria-label={t("download.label", { title })}
                aria-busy={downloading || undefined}
                onClick={onDownload}
              >
                {downloading ? <LoaderCircle className="motion-safe:animate-spin" /> : <Download />}
              </button>
            </CanvasHint>
          </>
        ) : null}
        {slot.canToggleFullscreen ? (
          <CanvasHint label={cover}>
            <button type="button" className={HEADER_ICON_BUTTON} aria-label={cover} onClick={slot.onToggleFullscreen}>
              {slot.fullscreen ? <Minimize2 /> : <Maximize2 />}
            </button>
          </CanvasHint>
        ) : null}
        <CanvasHint label={t("common:actions.close")}>
          <button type="button" className={HEADER_ICON_BUTTON} aria-label={t("panel.close")} onClick={slot.onClose}>
            <X />
          </button>
        </CanvasHint>
      </div>
    </header>
  );
}
