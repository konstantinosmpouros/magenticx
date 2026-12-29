import { useState } from "react";
import { ArrowRight, FolderGit2, Hand, ShieldCheck, Unplug, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { McpServerTile } from "@/shared/ui/McpServerTile";
import { ResponsiveModal } from "@/shared/ui/responsive-modal";
import { cn } from "@/shared/lib/utils";
import type { ConnectorAccess, McpCatalogueEntry } from "@/shared/lib/types";
import { toolsFor } from "@/features/plugins/lib/connectorAccess";
import { PILL_BUTTON, TOUCH_HIT } from "@/features/plugins/lib/styles";
import { AccessChoice } from "../server_parts/AccessChoice";
import { ConnectorTools } from "../server_parts/ConnectorTools";

/**
 * A connector's Connect (plan 53): what the service gives the agents — how
 * much, where the user can choose, and every tool that covers — and what
 * holds: they ask before they act, the sign-in stays encrypted, it can be cut
 * at any time. Then on to the provider's own page.
 */
export function ConnectDialog({
  open,
  onOpenChange,
  compact,
  entry,
  onContinue,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  compact: boolean;
  entry: McpCatalogueEntry;
  /** Opens the provider's sign-in: called inside the click, or the browser blocks its window. */
  onContinue: (access?: ConnectorAccess) => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const name = entry.name;
  const levels = entry.accessLevels;
  // The least one first: the user widens it, never the other way round.
  const [access, setAccess] = useState<ConnectorAccess | null>(levels[0] ?? null);
  const tools = toolsFor(entry.toolsPreview, access);
  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      compact={compact}
      title={t("connect.title", { name })}
      description={t(levels.length ? "connect.descriptionLevels" : "connect.description", { name })}
    >
      <div className="space-y-4 overflow-y-auto px-5 pb-5 pt-1">
        <div className="flex items-center gap-3 rounded-2xl p-3.5 ring-1 ring-inset ring-border/70">
          <McpServerTile host={entry.logoHost} name={name} size="lg" />
          <p className="min-w-0 text-[13px] leading-relaxed text-muted-foreground">{entry.description}</p>
        </div>
        {levels.length > 1 ? (
          <div>
            <AccessChoice levels={levels} value={access} onChange={setAccess} />
            {access === "read" && !entry.reviewed ? (
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{t("connect.readByService", { name })}</p>
            ) : null}
          </div>
        ) : null}
        {tools.length ? (
          <div>
            <p className="mb-2 flex items-baseline justify-between gap-3 text-[13px] font-medium text-foreground">
              {t("connectors.included")}
              {/* An unreviewed service's list is what its documentation names, maybe not all: not counted. */}
              {entry.reviewed ? (
                <span className="font-normal tabular-nums text-muted-foreground">{t("serverTools.count", { count: tools.length })}</span>
              ) : null}
            </p>
            <ConnectorTools name={name} tools={tools} dense partial={!entry.reviewed} />
          </div>
        ) : null}
        <ul className="space-y-2.5">
          <Held icon={Hand}>{t(access === "read" ? "connectors.readOnlyNow" : entry.reviewed ? "connect.asksReviewed" : "connect.asks")}</Held>
          {entry.repositoriesUrl ? <Held icon={FolderGit2}>{t("connectors.scopeRepositories", { name })}</Held> : null}
          <Held icon={ShieldCheck}>{t("connect.encrypted")}</Held>
          <Held icon={Unplug}>{t("connect.disconnect")}</Held>
        </ul>
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-border/70 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 sm:pb-4">
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)} className={cn(PILL_BUTTON, TOUCH_HIT)}>
          {t("common:actions.cancel")}
        </Button>
        <Button type="button" onClick={() => onContinue(access ?? undefined)} className={cn(PILL_BUTTON, TOUCH_HIT)}>
          {t("connect.continueTo", { name })}
          <ArrowRight aria-hidden />
        </Button>
      </div>
    </ResponsiveModal>
  );
}

/** One thing that holds, with its icon. */
function Held({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <li className="flex items-start gap-2.5 text-[13px] leading-relaxed text-muted-foreground">
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
      {children}
    </li>
  );
}
