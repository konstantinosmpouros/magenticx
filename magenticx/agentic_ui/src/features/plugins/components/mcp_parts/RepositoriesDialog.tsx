import { ExternalLink } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { McpServerTile } from "@/shared/ui/McpServerTile";
import { ResponsiveModal } from "@/shared/ui/responsive-modal";
import { cn } from "@/shared/lib/utils";
import type { McpCatalogueEntry } from "@/shared/lib/types";
import { PILL_BUTTON, TOUCH_HIT } from "@/features/plugins/lib/styles";

/**
 * The step after a sign-in that is not the end of it (GitHub): the agents see
 * only the repositories picked on the provider's own page, so without this one
 * the connector looks ready and finds nothing private.
 */
export function RepositoriesDialog({
  open,
  onOpenChange,
  compact,
  entry,
  url,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  compact: boolean;
  entry: McpCatalogueEntry;
  /** The provider's page where the repositories are picked. */
  url: string;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const name = entry.name;
  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      compact={compact}
      title={t("repositories.title")}
      description={t("oauth.connectedTo", { name })}
    >
      <div className="px-5 pb-5 pt-1">
        <div className="flex items-center gap-3 rounded-2xl p-3.5 ring-1 ring-inset ring-border/70">
          <McpServerTile host={entry.logoHost} name={name} size="lg" />
          <p className="min-w-0 text-[13px] leading-relaxed text-muted-foreground">{t("repositories.text", { name })}</p>
        </div>
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-border/70 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 sm:pb-4">
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)} className={cn(PILL_BUTTON, TOUCH_HIT)}>
          {t("repositories.later")}
        </Button>
        <Button asChild className={cn(PILL_BUTTON, TOUCH_HIT)}>
          <a href={url} target="_blank" rel="noopener noreferrer" onClick={() => onOpenChange(false)}>
            {t("connectors.chooseRepositories")}
            <ExternalLink aria-hidden />
          </a>
        </Button>
      </div>
    </ResponsiveModal>
  );
}
