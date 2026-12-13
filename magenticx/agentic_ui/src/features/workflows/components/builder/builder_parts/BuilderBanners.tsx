import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Eye, History, Loader2, RotateCcw, X } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { BAR_PRIMARY, BAR_SECONDARY } from "@/features/workflows/lib/builder/consts";

/**
 * The builder's banners under its header: a draft from a template not yet
 * reviewed ("nothing runs until you publish", plan 50 R5), and a kept
 * version previewed read-only.
 */
export function BuilderBanners({
  draftNotice,
  onDismissDraftNotice,
  preview,
  mobile,
  restoring,
  onRestorePreview,
  onOpenHistory,
  onClosePreview,
}: {
  /** Where the unreviewed draft came from ("from a template"), or null for no banner. */
  draftNotice: string | null;
  onDismissDraftNotice: () => void;
  preview: number | null;
  mobile: boolean;
  restoring: number | null;
  onRestorePreview: () => void;
  onOpenHistory: () => void;
  onClosePreview: () => void;
}) {
  const reduceMotion = useReducedMotion();
  return (
    <>
      <AnimatePresence initial={false}>
        {draftNotice && preview === null ? (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.2, ease: "easeOut" }}
            className="flex-shrink-0 border-b border-primary/20 bg-primary/[0.06]"
            role="status"
            data-testid="workflow-draft-banner"
          >
            <div className="flex items-center gap-3 px-4 py-2">
              <p className="min-w-0 flex-1 text-[13px] text-foreground">
                <span className="font-semibold">Draft {draftNotice}</span>
                <span className="text-muted-foreground"> · review it; nothing runs until you publish.</span>
              </p>
              <button
                type="button"
                onClick={onDismissDraftNotice}
                className="relative flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors after:absolute after:left-1/2 after:top-1/2 after:h-11 after:w-11 after:-translate-x-1/2 after:-translate-y-1/2 after:content-[''] hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring [@media(pointer:fine)]:after:hidden"
                aria-label="Dismiss"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {preview !== null ? (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ duration: reduceMotion ? 0 : 0.2, ease: "easeOut" }}
            className="flex-shrink-0 border-b border-border/60 bg-muted/40"
            role="status"
            data-testid="workflow-preview-banner"
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
              <Eye className="h-4 w-4 flex-shrink-0 text-primary" aria-hidden />
              <p className="min-w-0 flex-1 text-[13px] text-foreground">
                <span className="font-semibold">Previewing version {preview}</span>
                <span className="text-muted-foreground">
                  {" "}
                  · read-only. Your draft is kept underneath.
                </span>
              </p>
              <button
                type="button"
                className={cn(BAR_PRIMARY, "px-3 py-1 text-xs")}
                onClick={onRestorePreview}
                disabled={restoring !== null}
              >
                {restoring === preview ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                )}
                Restore this version
              </button>
              {mobile ? (
                <button type="button" className={cn(BAR_SECONDARY, "px-3 py-1 text-xs")} onClick={onOpenHistory}>
                  <History className="h-3.5 w-3.5" aria-hidden />
                  History
                </button>
              ) : null}
              <button type="button" className={cn(BAR_SECONDARY, "px-3 py-1 text-xs")} onClick={onClosePreview}>
                Back to editing
              </button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
