import { RotateCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { cn } from "@/shared/lib/utils";
import { TOUCH_HIT } from "@/features/plugins/lib/styles";
import { PluginsList } from "../plugins_parts/PluginsList";

/**
 * The MCP servers tab's non-list states: the first load (skeleton rows in the
 * rows' own shape, or the code block's for the JSON view), a failed request
 * (with Try again; never the raw backend text), and no servers yet (with the
 * one action that fixes it).
 */

export function McpServersSkeleton() {
  const { t } = useTranslation("plugins");
  return (
    <div aria-busy="true" aria-label={t("states.loadingServers")}>
      <PluginsList label={t("states.servers")}>
        {[0, 1].map((row) => (
          <li key={row} className="flex items-center gap-3 px-5 py-4">
            <Skeleton className="h-9 w-9 shrink-0 rounded-[10px]" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-3.5 w-36" />
              <Skeleton className="h-3 w-2/3" />
            </div>
            <Skeleton className="h-5 w-9 shrink-0 rounded-full" />
          </li>
        ))}
      </PluginsList>
    </div>
  );
}

/** The JSON view's first load: a code block's shape. */
export function McpJsonSkeleton() {
  const { t } = useTranslation("plugins");
  return (
    <div
      aria-busy="true"
      aria-label={t("states.loadingJson")}
      className="space-y-2.5 rounded-2xl border border-border/60 bg-muted/25 px-4 py-4"
    >
      {["w-10", "w-40", "w-28", "w-64", "w-56", "w-24", "w-10"].map((width, index) => (
        <Skeleton key={index} className={cn("h-3", width)} />
      ))}
    </div>
  );
}

export function McpServersError({
  onRetry,
  message,
}: {
  onRetry: () => void;
  message?: string;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 rounded-[1.4rem] border border-border/70 px-5 py-5 text-sm text-foreground"
    >
      {message ?? t("states.loadFailed")}
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={onRetry}
        className={cn("h-8 gap-1.5 rounded-full px-3 text-xs", TOUCH_HIT)}
      >
        <RotateCw aria-hidden />
        {t("common:actions.retry")}
      </Button>
    </div>
  );
}
