/**
 * One file as a row in the Artifacts list view, for scanning many files: a
 * 48×36 leading tile (an image's own picture or a document's first page or
 * slide, loaded lazily, or the type's
 * icon), the title, one meta line (origin · chat · age · size), then Open and
 * Download.
 *
 * The rows of one date section read as one bordered list: the first rounds
 * the top, the last the bottom, the rest are split by a hairline. The whole
 * row opens the file (the title's hit area is stretched over it) and the chat
 * name is a link of its own. On a touch screen the buttons give way to the ⋯
 * menu, and the title may wrap to two lines while the meta stays on one.
 * Memoized for the virtualized list.
 */
import { memo } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";

import { THUMBNAIL_ROW_WIDTH } from "@/shared/lib/consts";
import { cn } from "@/shared/lib/utils";
import type { ArtifactHandlers, UserFile } from "@/shared/lib/types";
import {
  ArtifactActionMenu,
  ArtifactRowActions,
} from "@/features/artifacts/components/artifacts_parts/ArtifactActions";
import { FileThumbnail } from "@/shared/ui/file-thumbnail";
import { describeFile, type FileView } from "@/features/artifacts/lib/fileView";
import type { ThumbnailStore } from "@/shared/lib/thumbnailStore";

const EASE = [0.22, 1, 0.36, 1] as const;

function TypeTile({ view }: { view: FileView }) {
  const { Icon } = view;
  return (
    <span className="grid h-full w-full place-items-center bg-muted" title={view.badge}>
      <Icon size={17} aria-hidden className={view.iconTone} />
      <span className="sr-only">{view.badge}</span>
    </span>
  );
}

function ArtifactRowImpl({
  file,
  thumbnails,
  previewBusy,
  introDelay,
  first,
  last,
  ...handlers
}: ArtifactHandlers & {
  file: UserFile;
  thumbnails: ThumbnailStore;
  previewBusy: boolean;
  introDelay: number | null;
  /** The first / last row of its date section: it rounds the list's corners. */
  first: boolean;
  last: boolean;
}) {
  const { t } = useTranslation("artifacts");
  const reduceMotion = useReducedMotion();
  const view = describeFile(file, t);
  // The hover name: the title, and the file name under it when they differ (user content).
  const fullTitle = view.title === file.fileName ? view.title : [view.title, file.fileName].join("\n");
  const { onOpenConversation } = handlers;

  return (
    <motion.div
      data-testid="artifact-item"
      initial={reduceMotion || introDelay === null ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: EASE, delay: introDelay ?? 0 }}
      className={cn(
        "group relative isolate flex min-h-[60px] items-center gap-3 border-x border-border bg-card py-2.5 pl-3.5 pr-1.5 transition-colors duration-150 hover:bg-[hsl(var(--hover-surface))] sm:gap-3.5 sm:pl-5 sm:pr-3",
        first ? "rounded-t-[1.25rem] border-t" : "border-t border-t-border/60",
        last && "rounded-b-[1.25rem] border-b",
      )}
    >
      <div className="h-9 w-12 flex-shrink-0 overflow-hidden rounded-[9px]">
        {view.thumbnail ? (
          <FileThumbnail
            file={view.preview}
            store={thumbnails}
            width={THUMBNAIL_ROW_WIDTH}
            fallback={<TypeTile view={view} />}
            fit={view.thumbnail}
            className="h-full w-full"
          />
        ) : (
          <TypeTile view={view} />
        )}
      </div>

      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={() => handlers.onPreview(file)}
          title={fullTitle}
          className="block max-w-full rounded text-left text-sm font-semibold leading-snug text-foreground focus-visible:outline-none after:absolute after:inset-0 after:z-[1] after:rounded-[inherit] after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-primary/60"
        >
          <span className="line-clamp-2 break-words sm:line-clamp-1">{view.title}</span>
        </button>
        <p className="mt-0.5 flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
          <span className="flex-shrink-0">{view.origin}</span>
          {/* The chat is a link on a wide screen; on a phone the ⋯ menu opens it, and the line stays one line. */}
          <span aria-hidden className="max-sm:hidden">·</span>
          <button
            type="button"
            onClick={() => onOpenConversation(file.conversationId, file.messageId)}
            aria-label={t("actions.openChat", { title: view.conversation })}
            title={view.conversation}
            className="relative z-10 min-w-0 truncate rounded transition-colors hover:text-foreground hover:underline focus-ring max-sm:hidden"
          >
            {view.conversation}
          </button>
          {view.age ? (
            <>
              <span aria-hidden>·</span>
              <time dateTime={file.createdAt} title={view.date} className="flex-shrink-0">
                {view.age}
              </time>
            </>
          ) : null}
          {view.size ? (
            <>
              <span aria-hidden>·</span>
              <span className="flex-shrink-0">{view.size}</span>
            </>
          ) : null}
        </p>
      </div>

      <ArtifactRowActions
        file={file}
        previewBusy={previewBusy}
        onPreview={handlers.onPreview}
        onDownload={handlers.onDownload}
      />
      <ArtifactActionMenu
        placement="row"
        file={file}
        canvasPath={view.canvasPath}
        previewBusy={previewBusy}
        {...handlers}
      />
    </motion.div>
  );
}

export const ArtifactRow = memo(ArtifactRowImpl);
