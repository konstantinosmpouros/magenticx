/**
 * A file the agent presented (`present_artifact`), inline at its place in the
 * run timeline, as a small "paper thumbnail": a 150px tile with a preview box
 * — an image's own picture, a PDF / Word file's first page, a presentation's
 * first slide, a text file's first lines, a workbook's first cells, else its
 * type's icon —
 * then its title on one line and "MD · 11.1 KB" under it. Several presented
 * files in a row sit side by side and wrap (`ArtifactTileRow`, grouped by
 * `TimelineSequence`).
 *
 * The bytes live on the message's matching generated attachment (stored when
 * the run finishes); the tile reconciles to it by file name. Until it exists
 * (mid-stream) the tile is a skeleton saying "Preparing…", with no action.
 *
 * The whole tile is one button. A presented `.md` is a canvas document (plan
 * 44): where the chat has a canvas beside it, the tile opens it there (on a
 * phone too, where it fills the screen); an image opens larger in the shared
 * lightbox; anything else previews where the preview panel can show it
 * (desktop), else downloads. A ⤓ in the preview's corner downloads it — shown
 * on hover or keyboard focus with a pointer, always on a touch screen — unless
 * download is already what the tile does. The agent's summary is the tile's
 * tooltip and its accessible description, not a line of its own.
 *
 * In a read-only render (a public share: no message handlers) the tile shows
 * the file without actions, and no preview is fetched (no thumbnail store).
 *
 * Built from the shared previews (`FileThumbnail`, `FilePageSnippet`, `FileSheetGrid`, the
 * view's `ThumbnailStore`) the Artifacts page uses, so a file looks the same
 * in both places; the tile chrome itself is ours — no shadcn/Radix primitive
 * is a file tile.
 */
import { useTranslation } from "react-i18next";
import { useState, type ReactNode } from "react";
import { Download, LoaderCircle } from "lucide-react";

import type { ArtifactBlock, AttachmentOut, MessageOut, ThumbnailFile } from "@/shared/lib/types";
import { THUMBNAIL_TILE_WIDTH } from "@/shared/lib/consts";
import { canvasDocumentPath } from "@/shared/lib/canvasDocuments";
import { fileExtension, fileIcon, fileIconTone, filePreviewKind, fileTypeOf } from "@/shared/lib/fileKind";
import { cn } from "@/shared/lib/utils";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { useAttachmentObjectUrl } from "@/shared/hooks/useAttachmentObjectUrl";
import { FilePageSnippet } from "@/shared/ui/file-page-snippet";
import { FileSheetGrid } from "@/shared/ui/file-sheet-grid";
import { FileThumbnail } from "@/shared/ui/file-thumbnail";
import { ImageLightbox } from "@/shared/ui/ImageLightbox";
import {
  classifyAttachmentPreview,
  formatBytes,
} from "@/features/attachments/components/attachment_preview_parts/registry";
import { useCanvasOpener } from "@/features/chat/lib/canvasOpener";
import { useChatThumbnails } from "@/features/chat/lib/thumbnailContext";

type ArtifactCardProps = {
  block: ArtifactBlock;
  // The owning assistant message + attachment handlers, threaded from
  // ChatMessage. Absent in read-only contexts (e.g. a public share render),
  // where the tile shows the file without actions.
  message?: MessageOut;
  onDownload?: (attachment: AttachmentOut, message: MessageOut) => void;
  onPreview?: (attachment: AttachmentOut, message: MessageOut) => void;
  /** Fetches the full bytes: an image opens larger in the lightbox. */
  onLoad?: (attachment: AttachmentOut, message: MessageOut) => Promise<Blob>;
};

/** The tile's frame: a fixed width, so a row of tiles wraps into a tidy grid. */
const TILE = "relative w-[150px] shrink-0 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1";
/** The preview box: a page-like rounded rectangle above the words. */
const PREVIEW_BOX = "relative h-24 w-full overflow-hidden rounded-xl border border-border/60 bg-muted/40";

/** A file with no picture or page: its type's icon, centred on the quiet box. */
function TypeIconTile({ type, name }: { type: ReturnType<typeof fileTypeOf>; name: string }) {
  const Icon = fileIcon(type, name);
  return (
    <div className="flex h-full w-full items-center justify-center bg-muted/60">
      <Icon size={26} strokeWidth={1.5} aria-hidden className={fileIconTone(type, name)} />
    </div>
  );
}

/**
 * A run of presented files, side by side; they wrap onto new lines rather
 * than scroll sideways, at any width.
 */
export function ArtifactTileRow({ children }: { children: ReactNode }) {
  return (
    <div data-testid="artifact-tile-row" className="flex flex-wrap gap-3">
      {children}
    </div>
  );
}

export function ArtifactCard({ block, message, onDownload, onPreview, onLoad }: ArtifactCardProps) {
  const { t } = useTranslation("chat");
  const isMobile = useIsMobile();
  const openCanvas = useCanvasOpener();
  const store = useChatThumbnails();
  const [expanded, setExpanded] = useState(false);

  // Every file the agent wrote is stored now, so two can share a name (a/x.md,
  // b/x.md): prefer the one it presented.
  const named = (message?.attachments ?? []).filter(
    (a) => a.origin === "generated" && a.name === block.filename,
  ) as AttachmentOut[];
  const attachment = named.find((a) => a.presented) ?? named[0];

  const ready = Boolean(attachment?.blobId);
  const primary = block.title || block.filename;
  const mime = block.mime || attachment?.mime || "";
  const type = fileTypeOf(mime, block.filename);
  const { thumbnail, snippet, grid } = filePreviewKind(type, mime, block.filename);
  const meta = [fileExtension(block.filename), formatBytes(attachment?.size)].filter(Boolean).join(" · ");
  const tooltip = block.summary ? `${primary}\n${block.summary}` : primary;

  const actionable = Boolean(ready && attachment && message);
  const canDownload = actionable && Boolean(onDownload);
  const canPreview =
    actionable &&
    Boolean(onPreview) &&
    !isMobile &&
    classifyAttachmentPreview({ name: block.filename, mime, size: attachment?.size }).previewable;
  const canvasPath =
    actionable && openCanvas && attachment
      ? canvasDocumentPath({ fileName: attachment.name, sourcePath: attachment.sourcePath })
      : null;
  // Only a photo opens larger in the lightbox; a document's page previews as the document.
  const canEnlarge = actionable && thumbnail === "image" && Boolean(onLoad);

  // The full image is fetched only once it is opened larger (the tile shows
  // the bridge's small thumbnail); a failed fetch just closes it again.
  const fullImage = useAttachmentObjectUrl(
    expanded && canEnlarge && attachment && message && onLoad ? () => onLoad(attachment, message) : null,
    expanded && canEnlarge ? (attachment?.blobId ?? null) : null,
    () => setExpanded(false),
  );
  const opening = expanded && !fullImage;

  const download = () => {
    if (attachment && message) onDownload?.(attachment, message);
  };
  // What the tile does: the canvas, a larger image, a preview, else a download.
  const action: { label: string; run: (anchor: HTMLElement) => void } | null = canvasPath
    ? { label: t("artifact.openCanvas", { name: primary }), run: (anchor) => openCanvas?.(canvasPath, anchor) }
    : canEnlarge
      ? { label: t("artifact.viewLarger", { name: primary }), run: () => setExpanded(true) }
      : canPreview
        ? { label: t("artifact.preview", { name: primary }), run: () => attachment && message && onPreview?.(attachment, message) }
        : canDownload
          ? { label: t("artifact.download", { name: primary }), run: download }
          : null;
  // The corner ⤓, unless downloading is already what the tile itself does.
  const cornerDownload = canDownload && !(action && action.run === download);

  // Previews are fetched only for the owner's ready file (a render with the
  // message's handlers), through the chat's store.
  const owner = Boolean(onDownload || onPreview || onLoad);
  const previewFile: ThumbnailFile | null =
    store && owner && actionable && attachment
      ? { attachmentId: attachment.id, name: attachment.name, mime, size: attachment.size }
      : null;
  const icon = <TypeIconTile type={type} name={block.filename} />;
  const preview = !ready ? (
    <div aria-hidden className="loading-skeleton absolute inset-0" />
  ) : previewFile && store && thumbnail ? (
    <FileThumbnail
      file={previewFile}
      store={store}
      width={THUMBNAIL_TILE_WIDTH}
      fallback={icon}
      fit={thumbnail}
      className="h-full w-full"
    />
  ) : previewFile && store && grid ? (
    <FileSheetGrid file={previewFile} store={store} fallback={icon} compact />
  ) : previewFile && store && snippet ? (
    <FilePageSnippet file={previewFile} store={store} raw={snippet === "raw"} fallback={icon} compact />
  ) : (
    icon
  );

  const body = (
    <>
      <div className={PREVIEW_BOX}>
        <div className="h-full w-full transition-transform duration-200 ease-out group-hover/tile:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover/tile:scale-100">
          {preview}
        </div>
        {opening ? (
          <span className="absolute inset-0 grid place-items-center bg-background/40">
            <LoaderCircle size={18} aria-label={t("artifact.opening")} className="animate-spin text-foreground" />
          </span>
        ) : null}
      </div>
      <span className="mt-1.5 block truncate px-0.5 text-left text-[13px] font-medium leading-snug text-foreground">
        {primary}
      </span>
      <span className="block truncate px-0.5 text-left text-[11px] tabular-nums text-muted-foreground">
        {ready ? meta || t("artifact.file") : t("artifact.preparing")}
      </span>
    </>
  );

  return (
    <div data-testid="artifact-tile" data-state={ready ? "ready" : "preparing"} className={cn(TILE, "group/tile")}>
      {action ? (
        <button
          type="button"
          title={tooltip}
          aria-label={action.label}
          aria-description={block.summary || undefined}
          onClick={(e) => action.run(e.currentTarget)}
          className="block w-full rounded-xl text-left focus-ring"
        >
          {body}
        </button>
      ) : (
        <div title={tooltip} aria-busy={!ready || undefined} aria-description={block.summary || undefined}>
          {body}
        </div>
      )}
      {cornerDownload ? (
        <button
          type="button"
          aria-label={t("artifact.download", { name: primary })}
          title={t("artifact.downloadShort")}
          onClick={download}
          className={cn(
            "touch-hit absolute right-1.5 top-1.5 z-[1] flex h-7 w-7 items-center justify-center rounded-full border border-border/50 bg-background/90 text-foreground shadow-sm backdrop-blur-sm transition hover:text-primary focus-ring",
            // A pointer reveals it on hover or keyboard focus; a touch screen has no hover, so it stays.
            "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/tile:opacity-100 [@media(hover:hover)]:group-focus-within/tile:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100",
          )}
        >
          <Download size={14} aria-hidden />
        </button>
      ) : null}
      {canEnlarge ? (
        <ImageLightbox
          src={expanded ? fullImage : null}
          filename={block.filename}
          alt={block.summary || primary}
          onClose={() => setExpanded(false)}
        />
      ) : null}
    </div>
  );
}
