import { NAV_ITEMS } from "@/features/settings/components/profile_parts/ProfileSidebar";
import type { PluginsTab } from "@/shared/lib/types";

/** Pre-taxonomy tab ids (persisted in UI snapshots) → their new section. */
export const LEGACY_TAB_MAP: Record<string, string> = {
  profile: "account",
  appearance: "personalization",
  archived: "data-controls",
  // Agents left Settings for their own section (/agents). A stored or linked
  // "agents" tab opens on General: the panel cannot take you to a route, and
  // the sidebar's Agents entry is one click away.
  agents: "general",
  // Memories moved to each agent's page too (Agents → an agent → Memory); the
  // switches for memory stay in Personalization, so a stored tab opens there.
  memories: "personalization",
  // Plan 47: the section was first called "Keys & providers"; its old id and
  // a link that says "keys" still open Providers.
  "keys-providers": "providers",
  keys: "providers",
};

/**
 * Settings tabs that left the panel for the Plugins page (plan 39), and the
 * Plugins tab each one became. Opening Settings on one of these ids goes to
 * `/plugins?tab=…` instead (useSettingsPanels), so an old link, a `/skills`
 * command or a stored id still lands where that content lives now.
 */
export const PLUGINS_TAB_FOR_SETTINGS_TAB: Readonly<Record<string, PluginsTab>> = {
  skills: "skills",
  mcp: "mcp",
  // The old "coming soon" stub promised connectors, but Skills is what a
  // Plugins link most likely wants.
  plugins: "skills",
};

/** The Plugins tab an old Settings tab id now lives on, or null if it is still a Settings section. */
export const pluginsTabForSettingsTab = (tab: string): PluginsTab | null =>
  Object.prototype.hasOwnProperty.call(PLUGINS_TAB_FOR_SETTINGS_TAB, tab)
    ? PLUGINS_TAB_FOR_SETTINGS_TAB[tab]
    : null;

const VALID_SECTION_IDS = new Set<string>(NAV_ITEMS.map((item) => item.id));

/**
 * The section a stored or linked tab id opens. Persisted ids from before the
 * ChatGPT-taxonomy rename keep working — remapped to their new section — and
 * anything else that is not a section in the nav (an old snapshot's "agents", a
 * typo, a tab that moved to Plugins) opens General rather than an empty panel.
 */
export function resolveSettingsTab(tab: string): string {
  const remapped = LEGACY_TAB_MAP[tab] ?? tab;
  return VALID_SECTION_IDS.has(remapped) ? remapped : "general";
}
