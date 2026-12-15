import { useMemo, useState, type UIEvent } from "react";
import { Check, Copy, ExternalLink, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { cn } from "@/shared/lib/utils";
import type { ConversationShareListItem, ConversationSummary } from "@/shared/lib/types";
import { PrefToggleRow } from "./shared";
import { InfoCard, SoftPanel } from "@/shared/ui/surfaces";
import { ExportDataCard } from "./ExportDataCard";

type DataControlsTabProps = {
  archivedConversations: ConversationSummary[];
  archivedConversationsLoading?: boolean;
  archivedConversationsHasMore?: boolean;
  onLoadMoreArchivedConversations?: () => void;
  onSelectArchivedConversation?: (conversation: ConversationSummary) => void;
  onUnarchiveConversation?: (conversation: ConversationSummary) => void;
  sharedConversations?: ConversationShareListItem[];
  sharedConversationsLoading?: boolean;
  sharedConversationsHasMore?: boolean;
  onLoadMoreSharedConversations?: () => void;
  onSelectSharedConversation?: (share: ConversationShareListItem) => void;
  onRevokeSharedConversation?: (share: ConversationShareListItem) => void;
  improveModel?: boolean;
  onToggleImproveModel?: () => void;
  preferencesSaving?: boolean;
  userId?: string | null;
};

/** A shared link's icon actions (copy, open, revoke): quiet squares with a 44px hit area on touch. */
const ICON_BUTTON =
  "relative grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring disabled:pointer-events-none disabled:opacity-40 after:absolute after:-inset-1.5 after:content-[''] [@media(pointer:coarse)]:size-11";

const sharedTooltipClass =
  "!opacity-100 bg-background text-foreground border border-border shadow-card px-2 py-1 rounded-md";

/** A list card: rows split by hairlines; a long list scrolls inside it (the app's scrollbar, styles/scrollbars.css). */
const dataControlListClass =
  "max-h-[22rem] divide-y divide-border/40 overflow-y-auto rounded-2xl bg-muted/25";

/** A card's title with its count beside it (archived chats, active links). */
function CountedTitle({ title, count }: { title: string; count: number }) {
  return (
    <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
      {title}
      <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold tabular-nums text-muted-foreground">
        {count}
      </span>
    </h3>
  );
}

export default function DataControlsTab({
  archivedConversations,
  archivedConversationsLoading = false,
  archivedConversationsHasMore = false,
  onLoadMoreArchivedConversations,
  onSelectArchivedConversation,
  onUnarchiveConversation,
  sharedConversations = [],
  sharedConversationsLoading = false,
  sharedConversationsHasMore = false,
  onLoadMoreSharedConversations,
  onSelectSharedConversation,
  onRevokeSharedConversation,
  improveModel = false,
  onToggleImproveModel,
  preferencesSaving = false,
  userId = null,
}: DataControlsTabProps) {
  const { t } = useTranslation("settings");
  const format = useFormatters();
  const [copiedShareId, setCopiedShareId] = useState<string | null>(null);

  const activeSharedCount = useMemo(
    () => sharedConversations.filter((share) => share.status === "active").length,
    [sharedConversations],
  );

  const handleArchivedScroll = (event: UIEvent<HTMLDivElement>) => {
    if (!archivedConversationsHasMore || archivedConversationsLoading) {
      return;
    }

    const node = event.currentTarget;
    if (node.scrollTop + node.clientHeight >= node.scrollHeight - 24) {
      onLoadMoreArchivedConversations?.();
    }
  };

  const handleSharedScroll = (event: UIEvent<HTMLDivElement>) => {
    if (!sharedConversationsHasMore || sharedConversationsLoading) {
      return;
    }

    const node = event.currentTarget;
    if (node.scrollTop + node.clientHeight >= node.scrollHeight - 24) {
      onLoadMoreSharedConversations?.();
    }
  };

  const handleCopyShareLink = (share: ConversationShareListItem) => {
    const url =
      typeof window !== "undefined"
        ? new URL(share.shareUrl, window.location.origin).toString()
        : share.shareUrl;
    void navigator.clipboard?.writeText(url);
    setCopiedShareId(share.id);
    window.setTimeout(() => setCopiedShareId(null), 1200);
  };

  return (
    <div className="space-y-8 animate-fade-in">
      <section className="space-y-4">
        <CountedTitle title={t("dataControls.archived")} count={archivedConversations.length} />
        <div className={dataControlListClass} onScroll={handleArchivedScroll}>
          {archivedConversations.length === 0 && !archivedConversationsLoading ? (
            <p className="px-4 py-4 text-[12.5px] text-muted-foreground">
              {t("dataControls.archivedEmpty")}
            </p>
          ) : (
            archivedConversations.map((conversation) => (
              <div key={conversation.id} className="flex items-center gap-3 px-4 py-2.5">
                <button
                  type="button"
                  onClick={() => onSelectArchivedConversation?.(conversation)}
                  className="min-w-0 flex-1 rounded-lg text-left focus-ring"
                >
                  <span className="block truncate text-[13.5px] font-medium text-foreground">
                    {conversation.title?.trim() || t("dataControls.untitled")}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {t("dataControls.archivedOn", {
                      date: format.date(conversation.archivedAt ?? conversation.updated_at),
                      agent: conversation.agent.name,
                    })}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onUnarchiveConversation?.(conversation)}
                  className="relative shrink-0 rounded-full bg-muted px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-[hsl(var(--hover-surface-strong))] focus-ring after:absolute after:-inset-1.5 after:content-['']"
                >
                  {t("dataControls.unarchive")}
                </button>
              </div>
            ))
          )}
          {archivedConversationsLoading ? (
            <p className="px-4 py-3 text-xs text-muted-foreground">{t("dataControls.archivedLoading")}</p>
          ) : null}
        </div>
      </section>

      <section className="space-y-4">
        <CountedTitle title={t("dataControls.shared")} count={activeSharedCount} />
        <div className={dataControlListClass} onScroll={handleSharedScroll}>
          {sharedConversations.length === 0 && !sharedConversationsLoading ? (
            <p className="px-4 py-4 text-[12.5px] text-muted-foreground">
              {t("dataControls.sharedEmpty")}
            </p>
          ) : (
            sharedConversations.map((share) => {
              const what =
                share.shareMode === "message"
                  ? t("dataControls.modeMessage")
                  : share.shareMode === "branch"
                    ? t("dataControls.modeBranch")
                    : t("dataControls.modeFull");
              const state =
                share.status === "active"
                  ? t("dataControls.expires", { date: share.expiresAt ? format.date(share.expiresAt) : "" })
                  : share.status === "expired"
                    ? t("dataControls.expired")
                    : t("dataControls.revoked");
              return (
                <div key={share.id} className="flex items-center gap-1 px-4 py-2.5">
                  <button
                    type="button"
                    onClick={() => onSelectSharedConversation?.(share)}
                    className="mr-2 min-w-0 flex-1 rounded-lg text-left focus-ring"
                  >
                    <span
                      className={cn(
                        "block truncate text-[13.5px] font-medium",
                        share.status === "active" ? "text-foreground" : "text-muted-foreground",
                      )}
                    >
                      {share.title?.trim() || t("dataControls.untitled")}
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                      {t("dataControls.sharedOn", { date: format.date(share.createdAt), what, state })}
                    </span>
                  </button>
                  <Tooltip delayDuration={0}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={(event) => {
                          event.stopPropagation();
                          handleCopyShareLink(share);
                        }}
                        className={ICON_BUTTON}
                        aria-label={copiedShareId === share.id ? t("dataControls.copied") : t("dataControls.copyShareLink")}
                      >
                        <span className="relative inline-block size-4">
                          <Copy
                            className={cn(
                              "absolute inset-0 size-4 transition-all duration-200",
                              copiedShareId === share.id ? "scale-75 opacity-0" : "scale-100 opacity-100",
                            )}
                          />
                          <Check
                            className={cn(
                              "absolute inset-0 size-4 transition-all duration-200",
                              copiedShareId === share.id ? "scale-100 opacity-100" : "scale-75 opacity-0",
                            )}
                          />
                        </span>
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className={sharedTooltipClass}>
                      <p>{copiedShareId === share.id ? t("dataControls.copied") : t("dataControls.copyLink")}</p>
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip delayDuration={0}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={(event) => {
                          event.stopPropagation();
                          window.open(
                            new URL(share.shareUrl, window.location.origin).toString(),
                            "_blank",
                            "noopener,noreferrer",
                          );
                        }}
                        className={ICON_BUTTON}
                        aria-label={t("dataControls.openShareLink")}
                      >
                        <ExternalLink className="size-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className={sharedTooltipClass}>
                      <p>{t("dataControls.openLink")}</p>
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip delayDuration={0}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        disabled={share.status !== "active"}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={(event) => {
                          event.stopPropagation();
                          onRevokeSharedConversation?.(share);
                        }}
                        className={cn(ICON_BUTTON, "text-destructive/80 hover:text-destructive")}
                        aria-label={t("dataControls.revokeShareLink")}
                      >
                        <X className="size-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className={sharedTooltipClass}>
                      <p>{t("dataControls.revoke")}</p>
                    </TooltipContent>
                  </Tooltip>
                </div>
              );
            })
          )}
          {sharedConversationsLoading ? (
            <p className="px-4 py-3 text-xs text-muted-foreground">{t("dataControls.sharedLoading")}</p>
          ) : null}
        </div>
      </section>

      <InfoCard title={t("dataControls.privacy")}>
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          <PrefToggleRow
            title={t("dataControls.improveModel")}
            description={t("dataControls.improveModelHint")}
            checked={improveModel}
            disabled={preferencesSaving}
            onToggle={onToggleImproveModel}
          />
        </SoftPanel>
      </InfoCard>

      <ExportDataCard userId={userId} />

    </div>
  );
}
