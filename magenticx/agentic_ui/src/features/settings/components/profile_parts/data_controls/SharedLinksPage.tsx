import { useState, type ReactNode } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { getShareMonths, getSharedConversationLinks } from "@/shared/lib/api";
import type { ConversationShareListItem, ShareState } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { useBusyIds } from "@/features/settings/hooks/useBusyIds";
import { useDebouncedValue } from "@/shared/hooks/useDebouncedValue";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { RowsSkeleton, Segmented, UsageError } from "../usage/UsageParts";
import { ListEmpty, ListSearch, shortDate } from "./ListParts";
import { MONTH_PAGE_SIZE, MonthGroups } from "./MonthGroups";

const MODE_KEYS = {
  message: "dataControls.modeMessage",
  branch: "dataControls.modeBranch",
  full: "dataControls.modeFull",
} as const;

const absoluteUrl = (share: ConversationShareListItem) =>
  new URL(share.shareUrl, window.location.origin).toString();

/** One of a link's quiet icon actions, named in a tooltip. */
function LinkAction({
  label,
  onClick,
  disabled,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Tooltip delayDuration={0}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          className={cn(
            "grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface-strong))] hover:text-foreground focus-ring disabled:pointer-events-none disabled:opacity-40 [@media(pointer:coarse)]:size-11",
            className,
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        className="!opacity-100 rounded-md border border-border bg-background px-2 py-1 text-foreground shadow-card"
      >
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

/** Settings → Data controls → Shared links: the ones that open, and the ones that expired or were revoked. */
export function SharedLinksPage({
  userId,
  onOpen,
  onRevoke,
}: {
  userId: string;
  /** Open the chat a link was made from. */
  onOpen: (share: ConversationShareListItem) => void;
  onRevoke: (share: ConversationShareListItem) => Promise<void>;
}) {
  const { t } = useTranslation("settings");
  const format = useFormatters();
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState("");
  const query = useDebouncedValue(typed.trim(), 250);
  const [state, setState] = useState<ShareState>("active");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const busy = useBusyIds();
  const months = useQuery({
    queryKey: ["shared-links", userId, "months", query],
    queryFn: () => getShareMonths(userId, query),
    placeholderData: keepPreviousData,
  });

  const copy = (share: ConversationShareListItem) => {
    void navigator.clipboard?.writeText(absoluteUrl(share));
    setCopiedId(share.id);
    window.setTimeout(() => setCopiedId(null), 1200);
  };
  const revoke = (share: ConversationShareListItem) =>
    busy.withBusy(share.id, async () => {
      await onRevoke(share);
      await queryClient.invalidateQueries({ queryKey: ["shared-links", userId] });
    });
  const status = (share: ConversationShareListItem) => {
    if (share.status === "expired") return t("dataControls.expired");
    if (share.status === "revoked") return t("dataControls.revoked");
    return share.expiresAt ? t("dataControls.expires", { date: shortDate(format, share.expiresAt) }) : null;
  };

  return (
    <div className="space-y-4">
      <ListSearch label={t("dataControls.sharedSearch")} value={typed} onChange={setTyped} />
      {months.isPending ? (
        <RowsSkeleton />
      ) : months.isError ? (
        <UsageError message={t("dataControls.loadFailed")} onRetry={() => void months.refetch()} />
      ) : (
        <>
          <Segmented
            label={t("dataControls.shared")}
            size="sm"
            value={state}
            onChange={setState}
            options={[
              { value: "active", label: t("dataControls.activeLinks", { total: format.number(months.data.activeTotal) }) },
              { value: "ended", label: t("dataControls.endedLinks", { total: format.number(months.data.endedTotal) }) },
            ]}
          />
          {months.data[state].length === 0 ? (
            <ListEmpty>
              {query
                ? t("dataControls.noMatches")
                : state === "active"
                  ? t("dataControls.sharedEmpty")
                  : t("dataControls.endedEmpty")}
            </ListEmpty>
          ) : (
            <MonthGroups
              key={`${state} ${query}`}
              months={months.data[state]}
              searching={Boolean(query)}
              queryKey={["shared-links", userId, "rows", state, query]}
              load={(month, page) =>
                getSharedConversationLinks(userId, { state, month, query, page, size: MONTH_PAGE_SIZE })
              }
              renderRow={(share) => (
                <div className="group flex min-h-[3.25rem] items-center gap-1 px-4 py-2.5 transition-colors hover:bg-[hsl(var(--hover-surface))]">
                  <button
                    type="button"
                    onClick={() => onOpen(share)}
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
                      {[t(MODE_KEYS[share.shareMode]), status(share)].filter(Boolean).join(" · ")}
                    </span>
                  </button>
                  {/* A link that ended opens for nobody, so it has nothing to do with it. */}
                  {share.status === "active" ? (
                    <div className="flex shrink-0 gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
                      <LinkAction
                        label={copiedId === share.id ? t("dataControls.copied") : t("dataControls.copyLink")}
                        onClick={() => copy(share)}
                      >
                        {copiedId === share.id ? <Check className="size-4" /> : <Copy className="size-4" />}
                      </LinkAction>
                      <LinkAction
                        label={t("dataControls.openLink")}
                        onClick={() => window.open(absoluteUrl(share), "_blank", "noopener,noreferrer")}
                      >
                        <ExternalLink className="size-4" />
                      </LinkAction>
                      <LinkAction
                        label={t("dataControls.revoke")}
                        disabled={busy.isBusy(share.id)}
                        onClick={() => void revoke(share)}
                        className="text-destructive/80 hover:text-destructive"
                      >
                        <X className="size-4" />
                      </LinkAction>
                    </div>
                  ) : null}
                </div>
              )}
            />
          )}
        </>
      )}
    </div>
  );
}
