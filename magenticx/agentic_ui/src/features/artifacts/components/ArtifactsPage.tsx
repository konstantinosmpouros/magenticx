import { useEffect, useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { LayoutGrid, List, LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";

import { PRODUCT_NAME } from "@/shared/lib/consts/languages";

import { cn } from "@/shared/lib/utils";
import { ImageLightbox } from "@/shared/ui/ImageLightbox";
import { SidebarTrigger } from "@/shared/ui/sidebar";
import AttachmentPreviewPanel from "@/features/attachments/components/AttachmentPreviewPanel";
import { ArtifactList } from "@/features/artifacts/components/artifacts_parts/ArtifactList";
import {
  ArtifactsEmpty,
  ArtifactsError,
  ArtifactsSkeleton,
} from "@/features/artifacts/components/artifacts_parts/ArtifactsStates";
import { ArtifactsToolbar } from "@/features/artifacts/components/artifacts_parts/ArtifactsToolbar";
import { SegmentedToggle } from "@/features/artifacts/components/artifacts_parts/SegmentedToggle";
import { useArtifactActions } from "@/features/artifacts/hooks/useArtifactActions";
import { useArtifactsView } from "@/features/artifacts/hooks/useArtifactsView";
import { useDebouncedValue } from "@/features/artifacts/hooks/useDebouncedValue";
import { useLoadMoreSentinel } from "@/features/artifacts/hooks/useLoadMoreSentinel";
import { useThumbnailStore } from "@/shared/hooks/useThumbnailStore";
import { useUserFiles } from "@/features/artifacts/hooks/useUserFiles";
import {
  SEARCH_DEBOUNCE_MS,
  type KindFilter,
  type TypeFilter,
} from "@/features/artifacts/lib/fileFilters";

const EASE = [0.22, 1, 0.36, 1] as const;

const VIEW_OPTIONS = [
  { id: "grid", labelKey: "page.gridView", icon: LayoutGrid },
  { id: "list", labelKey: "page.listView", icon: List },
] as const;

/**
 * The toolbar's sticky frame: pinned to the top of the page's scroll box, and
 * given a background and an edge only once it is actually stuck (a sentinel
 * just above it leaves the viewport), so at rest it sits flat in the page. Its
 * own component, so the stuck flag re-renders the bar alone, never the list.
 */
function StickyBar({ children }: { children: ReactNode }) {
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setStuck(!entry.isIntersecting), {
      root: sentinel.closest("[data-artifacts-scroll]"),
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <div ref={sentinelRef} aria-hidden className="h-px" />
      <div
        className={cn(
          "sticky top-0 z-20 -mx-4 border-b px-4 py-3 transition-[background-color,border-color] duration-200 sm:-mx-8 sm:px-8",
          stuck ? "border-border bg-background/90 backdrop-blur-md" : "border-transparent bg-transparent",
        )}
      >
        <div className="mx-auto w-full max-w-5xl">{children}</div>
      </div>
    </>
  );
}

/**
 * The Artifacts page (plan 44): every file of the user's in one place — what
 * they attached and what agents made for them, across all their
 * conversations, newest first, under date headings.
 *
 * The title and the Grid / List switch, a pinned bar (search, origin, type —
 * a Filter sheet on a phone), then the files: cards whose preview is the file
 * itself where it can be (an image's own picture, loaded lazily), or one row
 * per file.
 *
 * Filters and the search run on the bridge, so they cover every file, not
 * just the pages loaded so far; scrolling near the end (or "Load more")
 * follows its cursor. A file opens where it always has: an image in the
 * lightbox, a generated document in its conversation's canvas, anything else
 * in the preview panel.
 */
export default function ArtifactsPage({
  userId,
  onOpenConversation,
  onOpenCanvas,
  onStartChat,
}: {
  userId: string | null;
  onOpenConversation: (conversationId: string, messageId: string) => void;
  /** Opens a canvas document in its conversation (plan 44, Phase 4.1). */
  onOpenCanvas: (conversationId: string, path: string) => void;
  onStartChat: () => void;
}) {
  const { t } = useTranslation(["artifacts", "common"]);
  const reduceMotion = useReducedMotion();
  const [kind, setKind] = useState<KindFilter>("all");
  const [type, setType] = useState<TypeFilter>("all");
  const [query, setQuery] = useState("");
  const [view, setView] = useArtifactsView();
  const debouncedQuery = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);
  const files = useUserFiles(userId, { kind, type, query: debouncedQuery });
  const thumbnails = useThumbnailStore(userId, "[data-artifacts-scroll]");
  const actions = useArtifactActions(userId);
  // Scrolling near the end loads the next page by itself; the button below
  // is the same action for keyboards and for browsers without the observer.
  const loadMoreRef = useLoadMoreSentinel<HTMLDivElement>(
    files.hasMore && !files.loadingMore && !files.loading && !files.error,
    files.loadMore,
  );

  // The tab reads like the sidebar entry while the page is open; the chat's own
  // title comes back on the way out.
  useEffect(() => {
    const previous = document.title;
    document.title = t("page.documentTitle", { product: PRODUCT_NAME });
    return () => {
      document.title = previous;
    };
  }, [t]);

  const filtered = kind !== "all" || type !== "all" || debouncedQuery.trim() !== "";
  const resetFilters = () => {
    setKind("all");
    setType("all");
  };
  const clearFilters = () => {
    resetFilters();
    setQuery("");
  };
  const showSkeleton = files.loading && !files.loaded;
  // A filter change keeps the previous files on screen (dimmed) until the new
  // page lands, instead of flashing the skeleton on every keystroke.
  const refreshing = files.loading && files.loaded;

  return (
    <div className="relative flex h-full flex-col">
      {/* The list's scroll box: ArtifactList virtualizes its entries against it. */}
      <div
        data-artifacts-scroll
        className="scrollbar-muted relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 sm:px-8"
      >
        <motion.header
          initial={reduceMotion ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, ease: EASE }}
          className="mx-auto flex w-full max-w-5xl items-center gap-2 pt-3.5 sm:gap-4 sm:pt-10"
        >
          {/* On mobile the sidebar is an overlay sheet and this page covers the
              chat header's own trigger — the same md:hidden toggle Automations
              and Agents carry, so there is always a way back to the sidebar. */}
          <SidebarTrigger
            aria-label={t("page.toggleSidebar")}
            className="-ml-2.5 inline-flex h-11 w-11 flex-shrink-0 rounded-xl bg-transparent text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground active:bg-[hsl(var(--hover-surface-strong))] focus-ring md:hidden [&_svg]:size-5"
          />
          <h1 className="min-w-0 flex-1 truncate text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            {t("page.title")}
          </h1>
          <SegmentedToggle
            ariaLabel={t("page.layout")}
            options={VIEW_OPTIONS.map((option) => ({ ...option, label: t(option.labelKey) }))}
            value={view}
            onChange={setView}
          />
        </motion.header>

        <StickyBar>
          <ArtifactsToolbar
            query={query}
            onQueryChange={setQuery}
            kind={kind}
            onKindChange={setKind}
            type={type}
            onTypeChange={setType}
            onResetFilters={resetFilters}
          />
        </StickyBar>

        <div className="relative mx-auto w-full max-w-5xl pb-12">
          {files.error && files.items.length === 0 ? (
            <div className="pt-4">
              <ArtifactsError message={files.error} onRetry={files.reload} />
            </div>
          ) : showSkeleton ? (
            <ArtifactsSkeleton view={view} />
          ) : files.loaded && files.items.length === 0 && !files.loading ? (
            <div className="pt-4">
              <ArtifactsEmpty filtered={filtered} onClearFilters={clearFilters} onStartChat={onStartChat} />
            </div>
          ) : (
            <>
              {/* Keyed by layout: switching Grid / List is a new list whose files
                  rise in. A filter's new files rise in anyway, as they mount. */}
              <ArtifactList
                key={view}
                items={files.items}
                view={view}
                refreshing={refreshing}
                loadingImageId={actions.loadingImageId}
                thumbnails={thumbnails}
                onPreview={actions.openPreview}
                onDownload={actions.download}
                onOpenConversation={onOpenConversation}
                onOpenCanvas={onOpenCanvas}
              />
              {files.error ? (
                <p role="alert" className="pt-4 text-center text-sm text-destructive">
                  {files.error}
                </p>
              ) : null}
              {files.hasMore ? (
                <div ref={loadMoreRef} className="flex justify-center pt-6">
                  <button
                    type="button"
                    onClick={files.loadMore}
                    disabled={files.loadingMore}
                    className="inline-flex h-11 items-center gap-2 rounded-full border border-border bg-background px-5 text-sm font-medium text-foreground transition-[background-color,transform] hover:bg-[hsl(var(--hover-surface))] active:scale-[0.98] focus-ring disabled:opacity-60"
                  >
                    {files.loadingMore ? (
                      <LoaderCircle size={15} aria-hidden className="animate-spin" />
                    ) : null}
                    {files.loadingMore ? t("common:status.loading") : t("page.loadMore")}
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>

      {/* The chat's own preview surfaces, pointed at the file's conversation. */}
      <AttachmentPreviewPanel
        preview={actions.filePreview}
        userId={userId}
        conversationId={actions.previewFile?.conversationId ?? null}
        onClose={actions.closePreview}
        onDownload={() => {
          if (actions.previewFile) actions.download(actions.previewFile);
        }}
      />
      <ImageLightbox
        src={actions.imageSrc}
        filename={actions.imageName}
        onClose={actions.closeImage}
      />
    </div>
  );
}
