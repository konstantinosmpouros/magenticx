import { useTranslation } from "react-i18next";

import { McpServerTile } from "@/shared/ui/McpServerTile";
import type { McpCatalogueEntry } from "@/shared/lib/types";

const CHIP = "inline-flex h-9 items-center gap-2 rounded-full border border-dashed border-border text-[13px] text-muted-foreground";

/**
 * The Connectors tab's last section: a quiet line of what is coming, the
 * services that only wait for this installation's own app there. Each opens its
 * page, where its tools are already listed. With none waiting it is not there.
 */
export function ConnectorsLater({ entries, onOpen }: { entries: readonly McpCatalogueEntry[]; onOpen: (id: string) => void }) {
  const { t } = useTranslation("plugins");
  if (!entries.length) return null;
  return (
    <section aria-label={t("connectors.later")} className="mb-8">
      <h2 className="mb-2.5 text-[15px] font-semibold tracking-tight text-foreground">{t("connectors.later")}</h2>
      <ul className="flex flex-wrap gap-2">
        {entries.map((entry) => (
          <li key={entry.id}>
            <button
              type="button"
              onClick={() => onOpen(entry.id)}
              className={`${CHIP} relative pl-1.5 pr-3.5 transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring after:absolute after:-inset-y-1 after:inset-x-0 after:content-['']`}
            >
              <McpServerTile host={entry.logoHost} name={entry.name} size="sm" />
              {entry.name}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
