import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Check, ChevronRight, CircleAlert, Loader2, MessageSquarePlus } from "lucide-react";

import { parseStartedConversation } from "@/features/chat/lib/conversationTools";
import { useBackgroundTasksContext } from "@/features/inference";
import type { ConversationSummary, TimelineToolExecution } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { HEAD, TalkRow } from "./AgentTalk";

const STATUS = {
  working: { icon: Loader2, tone: "", motion: "animate-spin motion-reduce:animate-none" },
  waiting: { icon: CircleAlert, tone: "text-warning", motion: "" },
  finished: { icon: Check, tone: "text-success", motion: "" },
} as const;

/** Where it stands, from its row in the sidebar; null when the sidebar does not have it (archived, deleted). */
const statusOf = (row: ConversationSummary | undefined): keyof typeof STATUS | null => {
  if (!row) return null;
  if (row.isWaiting) return "waiting";
  return row.isStreaming || row.hasActiveTasks ? "working" : "finished";
};

/**
 * A conversation the agent started (plan 57): its title and where it stands now,
 * on one line that opens it. The same row as the talk between agents.
 */
export function StartedConversationRow({ tool }: { tool: TimelineToolExecution }) {
  const { t } = useTranslation("chat");
  const navigate = useNavigate();
  const started = parseStartedConversation(tool.result);
  const row = useWorkspaceStore((s) => s.conversations.find((conversation) => conversation.id === started?.id));
  // A shared view has no tasks context: the other conversation is not shared with it.
  const canOpen = useBackgroundTasksContext() !== null;
  if (!started) return null;
  const title = row?.title?.trim() || started.title;
  const status = canOpen ? statusOf(row) : null;
  const Icon = status ? STATUS[status].icon : null;
  const line = (
    <>
      <span className="shrink-0">{t("conversationTools.start")}</span>
      <span className="min-w-0 truncate font-medium text-foreground">{title}</span>
      {status && Icon ? (
        <span className={cn("flex shrink-0 items-center gap-1 text-xs", STATUS[status].tone)}>
          <Icon aria-hidden className={cn("h-3 w-3", STATUS[status].motion)} />
          {t(`conversationTools.status.${status}`)}
        </span>
      ) : null}
    </>
  );
  return (
    <TalkRow icon={MessageSquarePlus}>
      {canOpen ? (
        <button
          type="button"
          onClick={() => navigate(`/c/${encodeURIComponent(started.id)}`)}
          className={cn(
            HEAD,
            "focus-ring group flex w-full min-w-0 items-center gap-x-2 rounded-sm text-left transition-colors hover:text-foreground",
          )}
        >
          {line}
          <ChevronRight
            aria-hidden
            className="h-3.5 w-3.5 shrink-0 transition-transform duration-200 group-hover:translate-x-0.5 motion-reduce:transition-none"
          />
        </button>
      ) : (
        <p className={cn(HEAD, "flex min-w-0 items-center gap-x-2")}>{line}</p>
      )}
    </TalkRow>
  );
}
