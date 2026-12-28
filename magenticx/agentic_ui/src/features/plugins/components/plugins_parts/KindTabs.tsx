import type { PluginsKind } from "@/shared/lib/types";
import { useTranslation } from "react-i18next";
import { UnderlineTabs } from "@/shared/ui/underline-tabs";
import { KIND_TABS } from "@/features/plugins/lib/browse";
import { PLUGINS_PANEL_ID, kindTabId } from "@/features/plugins/lib/tabs";

/**
 * The Plugins page's two tabs (plan 58): Connectors · Skills, on the app's
 * UnderlineTabs, held at the top while the list scrolls under them. `counts`
 * puts what a search matches beside each; `attention` a warning dot on
 * Connectors while one of the user's needs them.
 */
export function KindTabs({
  value,
  counts,
  attention,
  onChange,
}: {
  value: PluginsKind;
  counts: Partial<Record<PluginsKind, number>> | null;
  /** How many of the user's connectors need them. */
  attention: number;
  onChange: (kind: PluginsKind) => void;
}) {
  const { t } = useTranslation("plugins");
  const tabs = KIND_TABS.map((tab) => {
    const warn = tab.id === "connector" ? attention : 0;
    return {
      id: tab.id,
      label: t(`kinds.${tab.id}`),
      count: counts?.[tab.id],
      dot: warn ? ("warning" as const) : undefined,
      dotLabel: warn ? t("page.needsYou", { count: warn }) : undefined,
    };
  });
  return (
    <UnderlineTabs
      tabs={tabs}
      value={value}
      onChange={onChange}
      label={t("kindTabs.label")}
      panelId={PLUGINS_PANEL_ID}
      tabIdFor={kindTabId}
      data-tour="plugins-tabs"
      className="sticky top-0 z-20 -mx-4 bg-background px-4 sm:mx-0 sm:px-0"
    />
  );
}
