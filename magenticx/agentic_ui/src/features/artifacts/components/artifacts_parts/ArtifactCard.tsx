/**
 * One file as a card in the Artifacts grid: a 16:10 preview with the file's
 * type on a badge, then its title and one meta line (origin · age · size).
 *
 * The preview is the file itself where it can be, loaded lazily: an image
 * shows its own picture, a PDF or Word file its first page, a presentation
 * its first slide (FileThumbnail); a text file (Markdown, plain text, code,
 * JSON, CSV) shows its first lines as a page (FilePageSnippet); a workbook
 * its first cells as a tiny spreadsheet (FileSheetGrid); the rest — and any
 * of these the bridge cannot render — show their type's icon on a quiet
 * tile. The whole card opens the file — the title button's
 * hit area is stretched over it — and the ⋯ menu (Open, Download, Open chat)
 * sits above that layer, shown on hover or focus for a pointer, always for a
 * finger.
 *
 * Built for a long, virtualized grid (plan 45): memoized; the hover lift and
 * the picture's zoom are CSS transforms; only the entrance uses framer-motion,
 * and only when the card mounts.
 */
import { memo } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";

import { THUMBNAIL_CARD_WIDTH } from "@/shared/lib/consts";
import { cn } from "@/shared/lib/utils";
import type { ArtifactHandlers, UserFile } from "@/shared/lib/types";
import { ArtifactActionMenu } from "@/features/artifacts/components/artifacts_parts/ArtifactActions";
import { FilePageSnippet } from "@/shared/ui/file-page-snippet";
import { FileSheetGrid } from "@/shared/ui/file-sheet-grid";
import { FileThumbnail } from "@/shared/ui/file-thumbnail";
import { describeFile, type FileView } from "@/features/artifacts/lib/fileView";
import type { ThumbnailStore } from "@/shared/lib/thumbnailStore";

const EASE = [0.22, 1, 0.36, 1] as const;

/** A file that is not a picture: its type's icon, centred on a neutral tile. */
function TypePreview({ view }: { view: FileView }) {
  const { Icon } = view;
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-muted/60">
      <Icon size={30} strokeWidth={1.5} aria-hidden className={view.iconTone} />
      {/* The format, unless the badge already says it (PDF). */}
      {view.extension && view.extension !== view.badge ? (
        <span className="font-mono text-[11px] font-medium tracking-wide text-muted-foreground">{view.extension}</span>
      ) : null}
    </div>
  );
}

function ArtifactCardImpl({
  file,
  thumbnails,
  previewBusy,
  introDelay,
  ...handlers
}: ArtifactHandlers & {
  file: UserFile;
  thumbnails: ThumbnailStore;
  previewBusy: boolean;
  /** Seconds to wait before rising in, or null to appear at once (scrolled into view later). */
  introDelay: number | null;
}) {
  const { t } = useTranslation("artifacts");
  const reduceMotion = useReducedMotion();
  const view = describeFile(file, t);
  // The hover name: the title, and the file name under it when they differ (user content).
  const fullTitle = view.title === file.fileName ? view.title : [view.title, file.fileName].join("\n");

  return (
    <motion.article
      data-testid="artifact-item"
      initial={reduceMotion || introDelay === null ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: EASE, delay: introDelay ?? 0 }}
      className="h-full"
    >
      <div
        className={cn(
          "group relative isolate flex h-full flex-col gap-3 rounded-[1.125rem] border border-border bg-card p-1.5 pb-3.5",
          "transition-[transform,border-color] duration-200 ease-out hover:-translate-y-0.5 hover:border-primary/35 motion-reduce:transition-none motion-reduce:hover:translate-y-0",
          // The lifted shadow lives on a layer that only fades in: animating
          // box-shadow itself would repaint the card on every frame.
          "before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:rounded-[inherit] before:opacity-0 before:shadow-[0_14px_30px_-22px_hsl(var(--foreground)/0.4)] before:transition-opacity before:duration-200 hover:before:opacity-100",
        )}
      >
        <div className="relative aspect-[16/10] w-full overflow-hidden rounded-[0.8rem]">
          <div className="h-full w-full transition-transform duration-300 ease-out group-hover:scale-[1.02] motion-reduce:transition-none motion-reduce:group-hover:scale-100">
            {view.thumbnail ? (
              <FileThumbnail
                file={view.preview}
                store={thumbnails}
                width={THUMBNAIL_CARD_WIDTH}
                fallback={<TypePreview view={view} />}
                fit={view.thumbnail}
                className="h-full w-full"
              />
            ) : view.grid ? (
              <FileSheetGrid file={view.preview} store={thumbnails} fallback={<TypePreview view={view} />} />
            ) : view.snippet ? (
              <FilePageSnippet
                file={view.preview}
                store={thumbnails}
                raw={view.snippet === "raw"}
                fallback={<TypePreview view={view} />}
              />
            ) : (
              <TypePreview view={view} />
            )}
          </div>
          <span className="absolute left-2 top-2 z-[1] rounded-full bg-background/85 px-2 py-0.5 text-[11px] font-semibold text-foreground ring-1 ring-border/50 backdrop-blur-sm">
            {view.badge}
          </span>
          {previewBusy ? (
            <span className="absolute inset-0 z-[1] grid place-items-center bg-background/40">
              <LoaderCircle size={20} aria-label={t("actions.opening")} className="animate-spin text-foreground" />
            </span>
          ) : null}
          <ArtifactActionMenu
            placement="card"
            file={file}
            canvasPath={view.canvasPath}
            previewBusy={previewBusy}
            {...handlers}
          />
        </div>

        <div className="min-w-0 px-2">
          <button
            type="button"
            onClick={() => handlers.onPreview(file)}
            title={fullTitle}
            className={cn(
              "block max-w-full truncate rounded-md text-left text-sm font-semibold leading-snug text-foreground focus-visible:outline-none",
              // Stretched over the card: the whole card is this button's target.
              "after:absolute after:inset-0 after:z-[2] after:rounded-[1.125rem] after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-primary/60",
            )}
          >
            {view.title}
          </button>
          <p className="mt-0.5 truncate text-xs tabular-nums text-muted-foreground">
            {view.origin}
            {view.age ? (
              <>
                {" · "}
                <time dateTime={file.createdAt} title={view.date}>
                  {view.age}
                </time>
              </>
            ) : null}
            {view.size ? ` · ${view.size}` : null}
          </p>
        </div>
      </div>
    </motion.article>
  );
}

export const ArtifactCard = memo(ArtifactCardImpl);
