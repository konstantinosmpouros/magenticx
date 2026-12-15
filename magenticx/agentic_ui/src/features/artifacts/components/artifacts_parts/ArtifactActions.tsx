/**
 * A file's actions on the Artifacts page, in the two shapes the page needs:
 *
 * - `ArtifactRowActions` — a list row's Open and Download, for a pointer. They
 *   sit quiet (dimmed) until the row is hovered or focused.
 * - `ArtifactActionMenu` — every action in one ⋯ menu: Preview, Open in canvas
 *   (a canvas document), Download, Open in chat. Rows and cards show it on
 *   every device; on a pointer a card's appears with its hover or focus.
 *
 * A click on a card or row only previews the file (an image in the lightbox,
 * anything else in the preview panel), never leaves the page: going to the
 * canvas or to the chat — at the message the file belongs to — is the menu's.
 */
import { memo, useState } from "react";
import { Download, Eye, LoaderCircle, MessageSquareText, MoreHorizontal, PanelRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import type { ArtifactHandlers, UserFile } from "@/shared/lib/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";

/** A row's Open and Download, for a pointer; hidden on a touch screen (the ⋯ menu takes over). */
export const ArtifactRowActions = memo(function ArtifactRowActions({
  file,
  previewBusy,
  onPreview,
  onDownload,
}: Pick<ArtifactHandlers, "onPreview" | "onDownload"> & {
  file: UserFile;
  previewBusy: boolean;
}) {
  const { t } = useTranslation(["artifacts", "common"]);
  return (
    <div className="relative z-10 flex flex-shrink-0 items-center gap-0.5 opacity-60 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:hidden">
      <button
        type="button"
        onClick={() => onPreview(file)}
        disabled={previewBusy}
        aria-busy={previewBusy || undefined}
        aria-label={t("actions.openFile", { name: file.fileName })}
        className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-foreground transition-[background-color,transform] duration-150 hover:bg-[hsl(var(--hover-surface-strong))] active:scale-[0.97] focus-ring disabled:opacity-60"
      >
        {previewBusy ? <LoaderCircle size={14} aria-hidden className="animate-spin" /> : null}
        {t("common:actions.open")}
      </button>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={() => onDownload(file)}
            aria-label={t("actions.downloadFile", { name: file.fileName })}
            className="grid h-9 w-9 place-items-center rounded-[10px] text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-[hsl(var(--hover-surface-strong))] hover:text-foreground active:scale-[0.94] focus-ring"
          >
            <Download size={17} aria-hidden />
          </button>
        </TooltipTrigger>
        <TooltipContent>{t("actions.download")}</TooltipContent>
      </Tooltip>
    </div>
  );
});

/** Every action in one menu, opened on a tap's click (useTouchMenuTrigger). */
export const ArtifactActionMenu = memo(function ArtifactActionMenu({
  file,
  canvasPath,
  previewBusy,
  placement,
  onPreview,
  onDownload,
  onOpenConversation,
  onOpenCanvas,
}: ArtifactHandlers & {
  file: UserFile;
  canvasPath: string | null;
  previewBusy: boolean;
  /** `row`: touch screens only. `card`: on a card's preview, every device. */
  placement: "row" | "card";
}) {
  const { t } = useTranslation(["artifacts", "common"]);
  const [open, setOpen] = useState(false);
  const touchMenuTrigger = useTouchMenuTrigger();

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild {...touchMenuTrigger(() => setOpen((v) => !v))}>
        <button
          type="button"
          aria-label={t("actions.menuFor", { name: file.fileName })}
          className={cn(
            "relative z-10 grid flex-shrink-0 place-items-center text-muted-foreground transition-[background-color,color,opacity] duration-150 hover:text-foreground focus-ring",
            placement === "row" &&
              "h-9 w-9 rounded-xl hover:bg-[hsl(var(--hover-surface))] data-[state=open]:bg-[hsl(var(--hover-surface))] [@media(pointer:coarse)]:size-11",
            placement === "card" &&
              "absolute right-2 top-2 z-[3] h-8 w-8 rounded-lg bg-background/85 text-foreground shadow-sm ring-1 ring-border/60 backdrop-blur-sm [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100 [@media(pointer:coarse)]:size-11",
          )}
        >
          {previewBusy ? (
            <LoaderCircle size={16} aria-hidden className="animate-spin" />
          ) : (
            <MoreHorizontal size={18} aria-hidden />
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[13rem]">
        <DropdownMenuItem className="min-h-11 gap-2.5" disabled={previewBusy} onSelect={() => onPreview(file)}>
          <Eye size={16} aria-hidden /> {t("actions.preview")}
        </DropdownMenuItem>
        {canvasPath ? (
          <DropdownMenuItem className="min-h-11 gap-2.5" onSelect={() => onOpenCanvas(file.conversationId, canvasPath)}>
            <PanelRight size={16} aria-hidden /> {t("actions.openInCanvas")}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem className="min-h-11 gap-2.5" onSelect={() => onDownload(file)}>
          <Download size={16} aria-hidden /> {t("actions.download")}
        </DropdownMenuItem>
        <DropdownMenuItem
          className="min-h-11 gap-2.5"
          onSelect={() => onOpenConversation(file.conversationId, file.messageId)}
        >
          <MessageSquareText size={16} aria-hidden /> {t("actions.openInChat")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
});
