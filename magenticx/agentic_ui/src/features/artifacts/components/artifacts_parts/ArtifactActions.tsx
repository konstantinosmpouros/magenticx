/**
 * A file's actions on the Artifacts page, in the two shapes the page needs:
 *
 * - `ArtifactRowActions` — a list row's Open and Download, for a pointer. They
 *   sit quiet (dimmed) until the row is hovered or focused.
 * - `ArtifactActionMenu` — every action in one ⋯ menu: Open, Download, Open
 *   chat. A row shows it only on a touch screen (`@media (hover: none)`),
 *   where it replaces the row's buttons; a card shows it on every device, as
 *   its only actions besides opening — on a pointer it appears with the
 *   card's hover or focus.
 *
 * "Open" opens what the card or row opens: a generated `.md` in its
 * conversation's canvas, an image in the lightbox, anything else in the
 * preview panel.
 */
import { memo, useState } from "react";
import { Download, LoaderCircle, MessageSquareText, MoreHorizontal, PanelRight, SquareArrowOutUpRight } from "lucide-react";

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
import { openArtifact } from "@/features/artifacts/lib/fileView";

/** A row's Open and Download, for a pointer; hidden on a touch screen (the ⋯ menu takes over). */
export const ArtifactRowActions = memo(function ArtifactRowActions({
  file,
  canvasPath,
  previewBusy,
  onPreview,
  onDownload,
  onOpenCanvas,
}: Pick<ArtifactHandlers, "onPreview" | "onDownload" | "onOpenCanvas"> & {
  file: UserFile;
  canvasPath: string | null;
  previewBusy: boolean;
}) {
  return (
    <div className="relative z-10 flex flex-shrink-0 items-center gap-0.5 opacity-60 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:hidden">
      <button
        type="button"
        onClick={() => openArtifact(file, canvasPath, { onPreview, onOpenCanvas })}
        disabled={previewBusy}
        aria-busy={previewBusy || undefined}
        aria-label={canvasPath ? `Open ${file.fileName} in canvas` : `Open ${file.fileName}`}
        className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-foreground transition-[background-color,transform] duration-150 hover:bg-[hsl(var(--hover-surface-strong))] active:scale-[0.97] focus-ring disabled:opacity-60"
      >
        {previewBusy ? <LoaderCircle size={14} aria-hidden className="animate-spin" /> : null}
        Open
      </button>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={() => onDownload(file)}
            aria-label={`Download ${file.fileName}`}
            className="grid h-9 w-9 place-items-center rounded-[10px] text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-[hsl(var(--hover-surface-strong))] hover:text-foreground active:scale-[0.94] focus-ring"
          >
            <Download size={17} aria-hidden />
          </button>
        </TooltipTrigger>
        <TooltipContent>Download</TooltipContent>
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
  const [open, setOpen] = useState(false);
  const touchMenuTrigger = useTouchMenuTrigger();

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild {...touchMenuTrigger(() => setOpen((v) => !v))}>
        <button
          type="button"
          aria-label={`Actions for ${file.fileName}`}
          className={cn(
            "relative z-10 grid flex-shrink-0 place-items-center text-muted-foreground transition-[background-color,color,opacity] duration-150 hover:text-foreground focus-ring",
            placement === "row" &&
              "h-11 w-11 rounded-xl hover:bg-[hsl(var(--hover-surface))] data-[state=open]:bg-[hsl(var(--hover-surface))] [@media(hover:hover)]:hidden",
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
        <DropdownMenuItem
          className="min-h-11 gap-2.5"
          disabled={previewBusy}
          onSelect={() => openArtifact(file, canvasPath, { onPreview, onOpenCanvas })}
        >
          {canvasPath ? <PanelRight size={16} aria-hidden /> : <SquareArrowOutUpRight size={16} aria-hidden />}
          {canvasPath ? "Open in canvas" : "Open"}
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-11 gap-2.5" onSelect={() => onDownload(file)}>
          <Download size={16} aria-hidden /> Download
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-11 gap-2.5" onSelect={() => onOpenConversation(file.conversationId)}>
          <MessageSquareText size={16} aria-hidden /> Open chat
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
});
