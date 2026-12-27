import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Archive, ChevronRight, Clock, Link2, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { getArchivedMonths, getShareMonths } from "@/shared/lib/api";
import type { AutoArchiveMonths, ConversationShareListItem, ConversationSummary } from "@/shared/lib/types";
import { usePanelHeader } from "@/features/settings/panel-header-context";
import { useAutoArchive } from "@/features/settings/hooks/useAutoArchive";
import { PREMIUM_MENU_CLASS } from "@/shared/ui/premium-modal-shell";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { Skeleton } from "@/shared/ui/skeleton";
import { InfoCard, SoftPanel } from "@/shared/ui/surfaces";
import { ArchivedChatsPage } from "./data_controls/ArchivedChatsPage";
import { SharedLinksPage } from "./data_controls/SharedLinksPage";
import { ExportDataCard } from "./ExportDataCard";

type DataControlsTabProps = {
  userId?: string | null;
  onSelectArchivedConversation: (conversation: ConversationSummary) => void;
  onUnarchiveConversation: (conversation: ConversationSummary) => Promise<void>;
  onSelectSharedConversation: (share: ConversationShareListItem) => void;
  onRevokeSharedConversation: (share: ConversationShareListItem) => Promise<void>;
};

/** The choices of auto-archive, in months; 0 = never. */
const AUTO_ARCHIVE_MONTHS: AutoArchiveMonths[] = [0, 1, 3, 6];

const ROW = "flex w-full items-center gap-3 px-4 py-3 text-left";

/** What a row of the Chats card says: an icon, its name and one line about it (a skeleton until known). */
function RowText({ icon: Icon, title, detail }: { icon: LucideIcon; title: string; detail: ReactNode }) {
  return (
    <>
      <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-xl bg-muted/60 text-muted-foreground">
        <Icon className="size-[17px]" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-medium text-foreground">{title}</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {detail ?? <Skeleton className="my-0.5 h-3 w-20" />}
        </span>
      </span>
    </>
  );
}

function PageRow({ onClick, ...text }: { icon: LucideIcon; title: string; detail: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`${ROW} group transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring`}
    >
      <RowText {...text} />
      <ChevronRight
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
      />
    </button>
  );
}

function AutoArchiveRow({ userId }: { userId: string | null }) {
  const { t } = useTranslation("settings");
  const { months, saving, change } = useAutoArchive(userId);
  const label = (value: AutoArchiveMonths) =>
    value === 0 ? t("dataControls.autoArchiveNever") : t("dataControls.autoArchiveAfter", { count: value });
  return (
    <div className={ROW}>
      <RowText icon={Clock} title={t("dataControls.autoArchive")} detail={t("dataControls.autoArchiveHint")} />
      {months === undefined ? null : (
        <Select
          value={String(months)}
          disabled={saving}
          onValueChange={(next) => change(Number(next) as AutoArchiveMonths)}
        >
          <SelectTrigger
            aria-label={t("dataControls.autoArchive")}
            className="h-8 w-auto shrink-0 gap-1.5 rounded-full border-0 bg-muted px-3 text-xs font-medium [@media(pointer:coarse)]:h-11"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent
            className={`${PREMIUM_MENU_CLASS} z-[90] rounded-xl border border-border/60 bg-popover text-foreground shadow-lg`}
          >
            {AUTO_ARCHIVE_MONTHS.map((value) => (
              <SelectItem key={value} value={String(value)} className="rounded-lg text-xs">
                {label(value)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  );
}

/**
 * Settings → Data controls: the archived chats and the shared links (each a page
 * of its own, there may be hundreds), when unused chats are archived, and export.
 */
export default function DataControlsTab({
  userId = null,
  onSelectArchivedConversation,
  onUnarchiveConversation,
  onSelectSharedConversation,
  onRevokeSharedConversation,
}: DataControlsTabProps) {
  const { t } = useTranslation("settings");
  const [page, setPage] = useState<"archived" | "shared" | null>(null);
  // Counted again each time the tab opens: chats are archived from the sidebar too.
  const archived = useQuery({
    queryKey: ["archived-chats", userId, "months", ""],
    queryFn: () => getArchivedMonths(userId!, ""),
    enabled: Boolean(userId),
    refetchOnMount: "always",
  });
  const shared = useQuery({
    queryKey: ["shared-links", userId, "months", ""],
    queryFn: () => getShareMonths(userId!, ""),
    enabled: Boolean(userId),
    refetchOnMount: "always",
  });

  usePanelHeader(
    page === null
      ? null
      : {
          title: page === "archived" ? t("dataControls.archived") : t("dataControls.shared"),
          description:
            page === "shared"
              ? t("dataControls.sharedHint")
              : t("dataControls.archivedHint", { count: archived.data?.total ?? 0 }),
          backLabel: t("sections.dataControls.title"),
          onBack: () => setPage(null),
        },
  );

  if (userId && page === "archived") {
    return (
      <ArchivedChatsPage userId={userId} onOpen={onSelectArchivedConversation} onUnarchive={onUnarchiveConversation} />
    );
  }
  if (userId && page === "shared") {
    return (
      <SharedLinksPage userId={userId} onOpen={onSelectSharedConversation} onRevoke={onRevokeSharedConversation} />
    );
  }

  // A count that could not be read is left out; its page says what went wrong.
  const count = (query: { isError: boolean }, text: string | undefined) => text ?? (query.isError ? "" : undefined);
  return (
    <div className="animate-fade-in space-y-8 motion-reduce:animate-none">
      <InfoCard title={t("dataControls.chats")}>
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          <PageRow
            icon={Archive}
            title={t("dataControls.archived")}
            detail={count(archived, archived.data && t("dataControls.archivedCount", { count: archived.data.total }))}
            onClick={() => setPage("archived")}
          />
          <PageRow
            icon={Link2}
            title={t("dataControls.shared")}
            detail={count(shared, shared.data && t("dataControls.sharedCount", { count: shared.data.activeTotal }))}
            onClick={() => setPage("shared")}
          />
          <AutoArchiveRow userId={userId} />
        </SoftPanel>
      </InfoCard>

      <ExportDataCard userId={userId} />
    </div>
  );
}
