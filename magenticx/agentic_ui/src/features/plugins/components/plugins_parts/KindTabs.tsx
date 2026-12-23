import type { PluginsKind } from "@/shared/lib/types";
import { useTranslation } from "react-i18next";
import { UnderlineTabs } from "@/shared/ui/underline-tabs";
import { KIND_TABS } from "@/features/plugins/lib/browse";
import { PLUGINS_PANEL_ID, kindTabId } from "@/features/plugins/lib/tabs";

/**
 * The Plugins page's one row of tabs (plan 51, v4): MCP servers · Skills ·
 * Connectors, on the app's UnderlineTabs, held at the top while the list
 * scrolls under it. `counts` puts a number beside each (what a search
 * matches, or what is installed while the filter shows only that);
 * `attention` a warning dot on a kind with something that needs the user.
 */
export function KindTabs({
  value,
  counts,
  attention,
  onChange,
}: {
  value: PluginsKind;
  counts: Partial<Record<PluginsKind, number>> | null;
  attention?: Partial<Record<PluginsKind, number>>;
  onChange: (kind: PluginsKind) => void;
}) {
  const { t } = useTranslation("plugins");
  const tabs = KIND_TABS.map((tab) => {
    const warn = attention?.[tab.id] ?? 0;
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
