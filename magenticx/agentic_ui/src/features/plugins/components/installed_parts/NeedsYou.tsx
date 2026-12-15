import { AlertTriangle, ChevronRight, KeyRound, Loader2, LogIn, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { McpServerTile } from "@/shared/ui/McpServerTile";
import type { McpAttention, McpServer } from "@/shared/lib/types";
import { attentionLine } from "@/features/plugins/lib/mcpServers";

export type NeedsYouItem = { server: McpServer; attention: McpAttention };

type ActionKey = "needs.actions.review" | "needs.actions.test" | "needs.actions.open" | "needs.actions.signIn" | "needs.actions.addKey";

/** The action word on a row (a "plugins" key): what one click there does. */
const actionOf = (server: McpServer, attention: McpAttention): { labelKey: ActionKey; icon?: LucideIcon } => {
  if (attention === "review") return { labelKey: "needs.actions.review" };
  if (attention === "untested") return { labelKey: "needs.actions.test" };
  if (attention === "blocked") return { labelKey: "needs.actions.open" };
  if (server.authType === "oauth") return { labelKey: "needs.actions.signIn", icon: LogIn };
  return { labelKey: "needs.actions.addKey", icon: KeyRound };
};

/**
 * Installed's "N need you" block (plan 51): every added server that cannot
 * run as it is, first on the page, each with its one action — review a tool
 * change, sign in, add a key, test it. The whole row is that action.
 */
export function NeedsYou({
  items,
  busy,
  onAct,
}: {
  items: NeedsYouItem[];
  /** Whether a server's action is running (a sign-in, a test). */
  busy: (server: McpServer) => boolean;
  onAct: (item: NeedsYouItem) => void;
}) {
  const { t } = useTranslation("plugins");
  return (
    <section aria-label={t("needs.title")} className="rounded-2xl border border-warning/40 bg-warning/5 p-1.5">
      <p className="flex items-center gap-2 px-3 pb-1 pt-2 text-[13px] font-semibold text-foreground">
        <AlertTriangle className="h-4 w-4 text-warning" aria-hidden />
        {t("page.needsYou", { count: items.length })}
      </p>
      <ul>
        {items.map((item) => {
          const action = actionOf(item.server, item.attention);
          const working = busy(item.server);
          const Icon = working ? Loader2 : action.icon;
          return (
            <li key={item.server.id}>
              <button
                type="button"
                onClick={() => onAct(item)}
                disabled={working}
                aria-busy={working || undefined}
                className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-warning/10 focus-ring disabled:cursor-wait [@media(pointer:coarse)]:min-h-11"
              >
                <McpServerTile host={item.server.logoHost} name={item.server.name} className="h-7 w-7 rounded-lg" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-medium text-foreground">{item.server.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {attentionLine(item.server, item.attention)}
                  </span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-primary">
                  {Icon ? <Icon className={working ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} aria-hidden /> : null}
                  {t(action.labelKey)}
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
