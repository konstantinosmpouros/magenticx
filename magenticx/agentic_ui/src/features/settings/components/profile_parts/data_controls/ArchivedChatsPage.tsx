import { useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveRestore } from "lucide-react";
import { useTranslation } from "react-i18next";

import { getArchivedConversations, getArchivedMonths } from "@/shared/lib/api";
import type { ConversationSummary } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { useBusyIds } from "@/features/settings/hooks/useBusyIds";
import { useDebouncedValue } from "@/shared/hooks/useDebouncedValue";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { RowsSkeleton, UsageError } from "../usage/UsageParts";
import { ListEmpty, ListSearch, shortDate } from "./ListParts";
import { MONTH_PAGE_SIZE, MonthGroups } from "./MonthGroups";

/** The row (`group`) is pointed at, or something in it has the keyboard's focus (then 4px are left for the ring). */
const OPENS = {
  pill: "group-hover:[clip-path:inset(0_round_999px)] group-hover:bg-[hsl(var(--hover-surface-strong))] group-hover:text-foreground group-hover:duration-300 group-has-[:focus-visible]:[clip-path:inset(-4px_round_999px)] group-has-[:focus-visible]:bg-[hsl(var(--hover-surface-strong))] group-has-[:focus-visible]:text-foreground",
  label: "group-hover:translate-x-0 group-hover:duration-300 group-has-[:focus-visible]:translate-x-0",
  word: "group-hover:opacity-100 group-hover:duration-300 group-has-[:focus-visible]:opacity-100",
};

/**
 * An icon at rest. When its row is pointed at, the icon slides left and draws the
 * word in behind it. The pill always has its full size and is only uncovered
 * (clip-path, transform), so nothing in the row moves. A phone, which has no
 * pointer to hover with, keeps the icon.
 */
function UnarchiveButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const { t } = useTranslation("settings");
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-label={t("dataControls.unarchive")}
      className={cn(
        "flex h-[--icon] min-w-[--icon] shrink-0 items-center rounded-full text-xs font-medium text-muted-foreground transition-all duration-200 ease-out [--icon:2rem] [clip-path:inset(0_0_0_calc(100%-var(--icon))_round_999px)] focus-ring disabled:opacity-50 motion-reduce:transition-none [@media(hover:none)]:[--icon:2.75rem]",
        OPENS.pill,
      )}
    >
      {/* As wide as the pill, so "100%" is the way from its left end to its right one. */}
      <span
        className={cn(
          "flex h-full min-w-full translate-x-[calc(100%-var(--icon))] items-center transition-transform duration-200 ease-out motion-reduce:transition-none",
          OPENS.label,
        )}
      >
        <span className="grid size-[--icon] shrink-0 place-items-center">
          <ArchiveRestore className="size-4" />
        </span>
        <span
          className={cn(
            "whitespace-nowrap pr-3 opacity-0 transition-opacity duration-200 ease-out motion-reduce:transition-none [@media(hover:none)]:hidden",
            OPENS.word,
          )}
        >
          {t("dataControls.unarchive")}
        </span>
      </span>
    </button>
  );
}

/** Settings → Data controls → Archived chats: find one, open it, or take it back to the sidebar. */
export function ArchivedChatsPage({
  userId,
  onOpen,
  onUnarchive,
}: {
  userId: string;
  onOpen: (conversation: ConversationSummary) => void;
  onUnarchive: (conversation: ConversationSummary) => Promise<void>;
}) {
  const { t } = useTranslation("settings");
  const format = useFormatters();
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState("");
  const query = useDebouncedValue(typed.trim(), 250);
  const busy = useBusyIds();
  const months = useQuery({
    queryKey: ["archived-chats", userId, "months", query],
    queryFn: () => getArchivedMonths(userId, query),
    placeholderData: keepPreviousData,
  });

  const unarchive = (conversation: ConversationSummary) =>
    busy.withBusy(conversation.id, async () => {
      await onUnarchive(conversation);
      await queryClient.invalidateQueries({ queryKey: ["archived-chats", userId] });
    });

  return (
    <div className="space-y-4">
      <ListSearch label={t("dataControls.archivedSearch")} value={typed} onChange={setTyped} />
      {months.isPending ? (
        <RowsSkeleton />
      ) : months.isError ? (
        <UsageError message={t("dataControls.loadFailed")} onRetry={() => void months.refetch()} />
      ) : months.data.total === 0 ? (
        <ListEmpty>{query ? t("dataControls.noMatches") : t("dataControls.archivedEmpty")}</ListEmpty>
      ) : (
        <MonthGroups
          key={query}
          months={months.data.months}
          searching={Boolean(query)}
          queryKey={["archived-chats", userId, "rows", query]}
          load={(month, page) => getArchivedConversations(userId, { month, query, page, size: MONTH_PAGE_SIZE })}
          renderRow={(conversation) => (
            <div className="group flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-[hsl(var(--hover-surface))]">
              <button
                type="button"
                onClick={() => onOpen(conversation)}
                className="min-w-0 flex-1 rounded-lg text-left focus-ring"
              >
                <span className="block truncate text-[13.5px] font-medium text-foreground">
                  {conversation.title?.trim() || t("dataControls.untitled")}
                </span>
                <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                  {t("dataControls.archivedOn", {
                    date: shortDate(format, conversation.archivedAt ?? conversation.updated_at),
                    agent: conversation.agent.name,
                  })}
                </span>
              </button>
              <UnarchiveButton disabled={busy.isBusy(conversation.id)} onClick={() => void unarchive(conversation)} />
            </div>
          )}
        />
      )}
    </div>
  );
}
