import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Eye, History, Loader2, RotateCcw } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { formatSavedAt } from "@/shared/lib/savedAt";
import type { StoredWorkflowDraft } from "@/features/workflows/lib/builder/draftStorage";
import { BAR_PRIMARY, BAR_SECONDARY } from "@/features/workflows/lib/builder/consts";

/**
 * The builder's two banners under its header: unsaved edits an earlier visit
 * left (restore / discard), and a kept version previewed read-only.
 */
export function BuilderBanners({
  autosaveOffer,
  onRestoreAutosave,
  onDiscardAutosave,
  preview,
  version,
  dirty,
  mobile,
  restoring,
  onRestorePreview,
  onOpenHistory,
  onClosePreview,
}: {
  autosaveOffer: StoredWorkflowDraft | null;
  onRestoreAutosave: () => void;
  onDiscardAutosave: () => void;
  preview: number | null;
  version: number | null;
  dirty: boolean;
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
        {autosaveOffer ? (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.22, ease: "easeOut" }}
            className="flex-shrink-0 overflow-hidden border-b border-primary/20 bg-primary/[0.06]"
            role="status"
            data-testid="workflow-restore-banner"
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
              <History className="h-4 w-4 flex-shrink-0 text-primary" aria-hidden />
              <p className="min-w-0 flex-1 text-[13px] text-foreground">
                Restore unsaved changes from {formatSavedAt(autosaveOffer.savedAt)}?
              </p>
              <button type="button" className={cn(BAR_PRIMARY, "px-3 py-1 text-xs")} onClick={onRestoreAutosave}>
                Restore
              </button>
              <button type="button" className={cn(BAR_SECONDARY, "px-3 py-1 text-xs")} onClick={onDiscardAutosave}>
                Discard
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
                  · read-only{dirty ? ". Your unsaved changes are kept underneath." : "."}
                </span>
              </p>
              {preview !== version ? (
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
              ) : null}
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
