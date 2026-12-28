/**
 * What the steps about the user's conversations open to (plan 57): the ones a
 * change touched, and those it left alone with the reason; the ones a list
 * found, with the day each was last used.
 */
import { useTranslation } from "react-i18next";
import { ArrowRight } from "lucide-react";

import {
  namedConversations,
  parseConversationChange,
  parseConversationList,
} from "@/features/chat/lib/conversationTools";
import type { ToolArgs } from "@/features/chat/lib/toolPresentation";
import { useFormatters } from "@/shared/hooks/useFormatters";
import type { TimelineToolExecution } from "@/shared/lib/types";

const LIST = "scrollbar-muted max-h-60 space-y-1 overflow-y-auto border-l border-border pl-3 text-[13px] leading-5";

/** A rename, a pin or an archive: before it ran, the conversations it names. */
export function ConversationChangeView({ tool, args }: { tool: TimelineToolExecution; args: ToolArgs }) {
  const { t } = useTranslation("chat");
  const change = parseConversationChange(tool.result);
  const done = change
    ? change.done.map((row) => ({ id: row.id, title: row.was ?? row.title, newTitle: row.was ? row.title : undefined }))
    : namedConversations(args);
  return (
    <div className="space-y-2">
      {done.length ? (
        <ul className={LIST}>
          {done.map((row) => (
            <li key={row.id} className="flex min-w-0 flex-wrap items-center gap-x-1.5">
              <span className={row.newTitle ? "text-muted-foreground" : undefined}>{row.title}</span>
              {row.newTitle ? (
                <>
                  <ArrowRight aria-hidden className="h-3 w-3 shrink-0 text-muted-foreground" />
                  <span>{row.newTitle}</span>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {change?.skipped.length ? (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">{t("conversationTools.skipped")}</p>
          <ul className={LIST}>
            {change.skipped.map((row) => (
              <li key={row.id}>
                {row.title} <span className="text-muted-foreground">· {row.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** `list_conversations`: titles and days; anything else as it came. */
export function ConversationListView({ tool }: { tool: TimelineToolExecution }) {
  const { date } = useFormatters();
  const list = parseConversationList(tool.result);
  if (!list) return tool.result ? <p className="text-xs text-muted-foreground">{tool.result}</p> : null;
  if (!list.rows.length) return null;
  return (
    <ul className={LIST}>
      {list.rows.map((row) => (
        <li key={row.id} className="flex min-w-0 items-baseline justify-between gap-3">
          <span className="truncate">{row.title}</span>
          {row.lastUsed ? <span className="shrink-0 text-xs text-muted-foreground">{date(row.lastUsed)}</span> : null}
        </li>
      ))}
    </ul>
  );
}
