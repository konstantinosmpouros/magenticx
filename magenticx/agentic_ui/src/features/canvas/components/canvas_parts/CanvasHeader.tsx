/**
 * The canvas panel's header: the document title (a menu of the
 * conversation's documents), the save status when there is something to say
 * (Phase 4.2: nothing once everything is saved), Export (Phase 4.5), full
 * screen (not on a phone, where the canvas is always full screen) and close.
 * Minimal chrome: no formatting here, the document owns the panel. Find sits
 * in the document row and the version history opens from the byline's
 * version chip. On a phone the header starts with the outline toggle, which
 * the document row keeps on wider screens.
 */
import { Check, ChevronDown, FileText, Maximize2, Minimize2, PanelLeft, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ReactNode } from "react";

import type { CanvasDocumentSummary } from "@/shared/lib/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";

import { CanvasHint } from "./CanvasHint";
import { documentTitle } from "../../lib/documentTitle";

const iconButton =
  "flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground focus-ring disabled:pointer-events-none disabled:opacity-40 [@media(pointer:coarse)]:size-11 [&_svg]:size-[18px]";

export function CanvasHeader({
  title,
  documents,
  activePath,
  showOutlineToggle,
  showFullscreenToggle,
  fullscreen,
  canFind,
  status,
  exportMenu,
  onSelectDocument,
  onToggleOutline,
  onToggleFullscreen,
  onClose,
}: {
  /** The open document's title (shown before the list has loaded). */
  title: string;
  /** The conversation's documents, newest first; empty while loading. */
  documents: CanvasDocumentSummary[];
  activePath: string;
  /** Phone layout: the outline toggle comes first, here. */
  showOutlineToggle: boolean;
  /** Not when the canvas already covers the chat (a phone, a narrow window). */
  showFullscreenToggle: boolean;
  fullscreen: boolean;
  /** The outline needs a loaded document. */
  canFind: boolean;
  /** The save status and Save button, while there is something to say about saving. */
  status: ReactNode;
  /** The Export button and its menu. */
  exportMenu: ReactNode;
  onSelectDocument: (path: string) => void;
  onToggleOutline: () => void;
  onToggleFullscreen: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(["canvas", "common"]);
  // Docked beside the chat, the dock sets --canvas-header-h to the chat
  // header's measured height, so the two rows of buttons line up across the split.
  return (
    <header className="flex h-14 shrink-0 items-center gap-1 border-b border-border/70 px-2 sm:px-3 md:h-[var(--canvas-header-h,4rem)]">
      {showOutlineToggle ? (
        <CanvasHint label={t("outline.title")}>
          <button
            type="button"
            className={iconButton}
            aria-label={t("outline.title")}
            disabled={!canFind}
            onClick={onToggleOutline}
          >
            <PanelLeft />
          </button>
        </CanvasHint>
      ) : null}

      <DropdownMenu>
        <CanvasHint label={t("header.switch")}>
          <DropdownMenuTrigger
            className="group flex min-w-0 items-center gap-1 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted focus-ring [@media(pointer:coarse)]:min-h-11"
            aria-label={t("header.switchLabel", { title })}
          >
            <span className="truncate text-[15px] font-semibold text-foreground">{title}</span>
            <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
          </DropdownMenuTrigger>
        </CanvasHint>
        <DropdownMenuContent align="start" className="max-h-80 w-72 overflow-y-auto">
          <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
            {t("header.documents")}
          </DropdownMenuLabel>
          {documents.length === 0 ? (
            <DropdownMenuItem disabled className="gap-2">
              <FileText className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{title}</span>
            </DropdownMenuItem>
          ) : (
            documents.map((doc) => (
              <DropdownMenuItem
                key={doc.path}
                onSelect={() => onSelectDocument(doc.path)}
                className="gap-2"
              >
                <FileText className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{documentTitle(doc.name)}</span>
                {doc.path === activePath ? (
                  <Check className="size-4 shrink-0 text-primary" aria-label={t("header.open")} />
                ) : null}
              </DropdownMenuItem>
            ))
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        {status}
        {exportMenu}
        {showFullscreenToggle ? (
          <CanvasHint label={fullscreen ? t("header.exitFullscreen") : t("header.fullscreen")}>
            <button
              type="button"
              className={iconButton}
              aria-label={fullscreen ? t("header.exitFullscreen") : t("header.fullscreen")}
              onClick={onToggleFullscreen}
            >
              {fullscreen ? <Minimize2 /> : <Maximize2 />}
            </button>
          </CanvasHint>
        ) : null}
        <CanvasHint label={t("common:actions.close")}>
          <button
            type="button"
            className={iconButton}
            aria-label={t("header.close")}
            onClick={onClose}
          >
            <X />
          </button>
        </CanvasHint>
      </div>
    </header>
  );
}
