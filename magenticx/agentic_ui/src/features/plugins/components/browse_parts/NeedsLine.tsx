import { AlertTriangle } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { McpServer } from "@/shared/lib/types";

/**
 * With everything shown, the one line that says some installed servers need
 * the user (a sign-in, a tool change to review): how many, which, and Show,
 * which filters the tab to what is installed, where each has its action
 * (`NeedsYou`).
 */
export function NeedsLine({ servers, onShow }: { servers: readonly McpServer[]; onShow: () => void }) {
  const { t } = useTranslation("plugins");
  return (
    <button
      type="button"
      onClick={onShow}
      className="mb-6 flex min-h-11 w-full items-center gap-2.5 rounded-xl border border-warning/40 bg-warning/5 px-3.5 text-left text-[13px] transition-colors hover:bg-warning/10 focus-ring"
    >
      <AlertTriangle className="h-4 w-4 shrink-0 text-warning" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        <span className="font-semibold text-foreground">{t("page.needsYou", { count: servers.length })}</span>
        {" · "}
        {servers.map((server) => server.name).join(", ")}
      </span>
      <span className="shrink-0 text-xs font-semibold text-primary">{t("browse.showNeeds")}</span>
    </button>
  );
}
