import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowLeft, Eye, History, Loader2, MessageSquareText, RotateCcw, Save, Trash2, X } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { BAR_PRIMARY, BAR_SECONDARY } from "@/features/workflows/lib/builder/consts";
import { useTranslation } from "react-i18next";
import type { WorkflowsKey } from "@/features/workflows/lib/i18n";

/**
 * The builder's banners under its header: a draft the Workflow builder made
 * in a chat, not saved yet ("Draft from chat": Save / Discard, plan 50 R10),
 * a draft from a template not yet reviewed ("nothing runs until you
 * publish", plan 50 R5), and a kept version previewed read-only.
 */
export function BuilderBanners({
  chatDraft,
  draftNotice,
  onDismissDraftNotice,
  preview,
  mobile,
  restoring,
  onRestorePreview,
  onOpenHistory,
  onClosePreview,
}: {
  /**
   * A Workflow builder draft not saved yet: Save makes it a normal draft
   * (listed with the workflows), Discard deletes it, Back to chat (when it
   * was opened from its chat tile) returns to the conversation.
   */
  chatDraft?: {
    saving: boolean;
    onSave: () => void;
    onDiscard: () => void;
    onBackToChat: (() => void) | null;
  } | null;
  /** Where the unreviewed draft came from ("from a template"), or null for no banner. */
  /** What the draft came from, as a `workflows` key. */
  draftNotice: WorkflowsKey | null;
  onDismissDraftNotice: () => void;
  preview: number | null;
  mobile: boolean;
  restoring: number | null;
  onRestorePreview: () => void;
  onOpenHistory: () => void;
  onClosePreview: () => void;
}) {
  const { t } = useTranslation(["workflows", "common"]);
  const reduceMotion = useReducedMotion();
  return (
    <>
      <AnimatePresence initial={false}>
        {chatDraft && preview === null ? (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.2, ease: "easeOut" }}
            className="flex-shrink-0 border-b border-primary/20 bg-primary/[0.06]"
            role="status"
            data-testid="workflow-chat-draft-banner"
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2">
              {/* A phone puts the buttons on their own row, so the text keeps the width. */}
              <div className={cn("flex min-w-0 flex-1 items-center gap-3", mobile && "basis-full")}>
                <MessageSquareText className="h-4 w-4 flex-shrink-0 text-primary" aria-hidden />
                <p className="min-w-0 flex-1 text-[13px] text-foreground">
                  <span className="font-semibold">{t("banners.chatDraft")}</span>
                  <span className="text-muted-foreground">
                    {" "}
                    {t("banners.chatDraftHint")}
                  </span>
                </p>
              </div>
              <div className={cn("flex items-center gap-2", mobile && "ml-auto")}>
                {chatDraft.onBackToChat ? (
                  <button
                    type="button"
                    className={cn(BAR_SECONDARY, "px-3 py-1 text-xs")}
                    onClick={chatDraft.onBackToChat}
                  >
                    <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
                    {mobile ? t("banners.chat") : t("banners.backToChat")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className={cn(BAR_SECONDARY, "px-3 py-1 text-xs")}
                  onClick={chatDraft.onDiscard}
                  disabled={chatDraft.saving}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                  {t("ws.discard")}
                </button>
                <button
                  type="button"
                  className={cn(BAR_PRIMARY, "px-3 py-1 text-xs")}
                  onClick={chatDraft.onSave}
                  disabled={chatDraft.saving}
                >
                  {chatDraft.saving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  ) : (
                    <Save className="h-3.5 w-3.5" aria-hidden />
                  )}
                  {t("common:actions.save")}
                </button>
              </div>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {draftNotice && !chatDraft && preview === null ? (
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
                <span className="font-semibold">{t(draftNotice)}</span>
                <span className="text-muted-foreground"> {t("banners.draftHint")}</span>
              </p>
              <button
                type="button"
                onClick={onDismissDraftNotice}
                className="relative flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors after:absolute after:left-1/2 after:top-1/2 after:h-11 after:w-11 after:-translate-x-1/2 after:-translate-y-1/2 after:content-[''] hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring [@media(pointer:fine)]:after:hidden"
                aria-label={t("history.dismiss")}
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
                <span className="font-semibold">{t("banners.previewing", { n: preview })}</span>
                <span className="text-muted-foreground">
                  {" "}
                  {t("banners.previewHint")}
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
                {t("history.restoreThis")}
              </button>
              {mobile ? (
                <button type="button" className={cn(BAR_SECONDARY, "px-3 py-1 text-xs")} onClick={onOpenHistory}>
                  <History className="h-3.5 w-3.5" aria-hidden />
                  {t("banners.history")}
                </button>
              ) : null}
              <button type="button" className={cn(BAR_SECONDARY, "px-3 py-1 text-xs")} onClick={onClosePreview}>
                {t("banners.backToEditing")}
              </button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
