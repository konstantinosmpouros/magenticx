import type { PluginsKind } from "@/shared/lib/types";
import { UnderlineTabs } from "@/shared/ui/underline-tabs";
import { KIND_TABS } from "@/features/plugins/lib/browse";

/**
 * The kind tabs on Browse and Installed alike (plan 51, v4): MCP servers ·
 * Skills · Connectors, on the app's UnderlineTabs. `counts` puts a number
 * beside each (what a search matches on Browse, what is added on Installed);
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
  const tabs = KIND_TABS.map((tab) => {
    const warn = attention?.[tab.id] ?? 0;
    return {
      id: tab.id,
      label: tab.label,
      count: counts?.[tab.id],
      dot: warn ? ("warning" as const) : undefined,
      dotLabel: warn ? `${warn} need you` : undefined,
    };
  });
  return (
    <UnderlineTabs
      tabs={tabs}
      value={value}
      onChange={onChange}
      label="Kind"
      className="-mx-4 px-4 sm:mx-0 sm:px-0"
    />
  );
}
