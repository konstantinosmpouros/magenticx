import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Eye, Hand, Pencil, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { getConnectorActivity } from "@/shared/lib/api";
import { useFormatters } from "@/shared/hooks/useFormatters";
import type { ConnectorActivityItem, McpServer, McpServerTool, McpToolRule } from "@/shared/lib/types";
import { InfoCard } from "@/shared/ui/surfaces";
import { toolGroups } from "@/features/plugins/lib/connectorAccess";
import { toolWords } from "@/features/plugins/lib/toolWords";
import { AsideRows } from "./AsideRows";

/** Rows shown before "Show all". */
const SHOWN = 4;
const ICONS: Record<McpToolRule, LucideIcon> = { read: Eye, write: Pencil, guarded: Hand };

/**
 * "Recent activity" on a connector's page: what the agents did in the user's
 * account and in which chat, newest first. Which tool, never what it sent or
 * read: that is only in the chat a row opens.
 */
export function ConnectorActivity({
  userId,
  server,
  tools,
}: {
  userId: string | null;
  server: McpServer;
  tools: readonly McpServerTool[];
}) {
  const { t } = useTranslation("plugins");
  const [all, setAll] = useState(false);
  const { data, isError } = useQuery({
    queryKey: ["connector-activity", userId, server.id],
    queryFn: () => getConnectorActivity(userId as string, server.id),
    enabled: Boolean(userId),
    // An agent may have worked since the last visit.
    staleTime: 0,
  });
  if (!data && !isError) return null;

  const items = data ?? [];
  const rules = new Map(toolGroups(tools).flatMap(({ rule, tools: inGroup }) => inGroup.map((tool) => [tool.name, rule] as const)));
  return (
    <InfoCard title={t("activity.title")} className="[&>div:last-child]:mt-3">
      <AsideRows>
        {data?.length ? null : (
          <p className="px-4 py-3 text-[13px] leading-relaxed text-muted-foreground">{t(isError && !data ? "activity.failed" : "activity.empty")}</p>
        )}
        {(all ? items : items.slice(0, SHOWN)).map((item) => (
          <ActivityRow key={item.id} item={item} icon={ICONS[rules.get(item.tool) ?? "write"]} />
        ))}
        {!all && items.length > SHOWN ? (
          <button
            type="button"
            onClick={() => setAll(true)}
            className="flex min-h-11 w-full items-center justify-center text-[13px] font-medium text-primary transition-colors hover:bg-foreground/[0.04] focus-ring"
          >
            {t("activity.showAll", { count: items.length })}
          </button>
        ) : null}
      </AsideRows>
    </InfoCard>
  );
}

/** One row: what was done, how it went, and the chat it opens (a private chat is not named or opened). */
function ActivityRow({ item, icon: Icon }: { item: ConnectorActivityItem; icon: LucideIcon }) {
  const { t } = useTranslation("plugins");
  const format = useFormatters();
  const chat = item.conversationId ? item.conversationTitle || t("activity.untitled") : t("activity.privateChat");
  const body = (
    <>
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-foreground">
          {toolWords(item.tool)}
          {item.calls > 1 ? <span className="font-normal text-muted-foreground"> · {t("activity.times", { count: item.calls })}</span> : null}
          {item.errors ? <span className="font-normal text-destructive"> · {t("activity.failedCalls", { count: item.errors })}</span> : null}
        </span>
        <span className="mt-0.5 flex text-xs text-muted-foreground">
          <span className="truncate">{chat}</span>
          <span className="shrink-0 whitespace-pre"> · {format.relative(item.at)}</span>
        </span>
      </span>
    </>
  );
  const row = "flex items-start gap-3 px-4 py-2.5";
  if (!item.conversationId) return <div className={row}>{body}</div>;
  return (
    <Link to={`/c/${item.conversationId}`} className={`${row} transition-colors hover:bg-foreground/[0.04] focus-ring`}>
      {body}
      <ChevronRight className="h-4 w-4 shrink-0 self-center text-muted-foreground" aria-hidden />
    </Link>
  );
}
