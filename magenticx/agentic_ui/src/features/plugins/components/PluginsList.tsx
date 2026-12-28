import { useMemo } from "react";

import type { PlatformSkillsState } from "@/shared/hooks/usePlatformSkills";
import type { PluginsKind } from "@/shared/lib/types";
import type { useBrowseState } from "@/features/plugins/hooks/useBrowseState";
import { useCatalogueSearch } from "@/features/plugins/hooks/useCatalogueSearch";
import type { PluginsMcp } from "@/features/plugins/hooks/usePluginsMcp";
import { browseEntries, searchEntries, yourConnectors, yourSkills } from "@/features/plugins/lib/browse";
import { serverAttention } from "@/features/plugins/lib/mcpServers";
import type { SkillLibrary } from "@/features/plugins/lib/skillLibrary";
import { PLUGINS_PANEL_ID, kindTabId } from "@/features/plugins/lib/tabs";
import { ConnectorsList } from "./ConnectorsList";
import { SkillsList } from "./SkillsList";
import { KindTabs } from "./plugins_parts/KindTabs";

/**
 * The Plugins page's list (plan 58): the two tabs over the open one's rows.
 * While the user searches, each tab says how many it matches, so words that
 * find nothing here still show that the other tab has them.
 */
export function PluginsList({
  browse,
  pmcp,
  library,
  platform,
  compact,
  onOpenConnector,
  onOpenSkill,
  onAddConnector,
  onCreateSkill,
}: {
  browse: ReturnType<typeof useBrowseState>;
  pmcp: PluginsMcp;
  library: SkillLibrary;
  platform: PlatformSkillsState;
  compact: boolean;
  onOpenConnector: (serverId: string) => void;
  onOpenSkill: (skillId: string, sourceId?: string) => void;
  onAddConnector: () => void;
  onCreateSkill: (name: string) => void;
}) {
  const { kind, setKind, query } = browse;
  const { data } = pmcp.mcp;
  const searching = Boolean(query.trim());
  const found = useCatalogueSearch(query, 1);
  const attention = useMemo(() => (data?.servers ?? []).filter((server) => serverAttention(server)).length, [data]);
  const counts = useMemo(() => {
    if (!searching) return null;
    const out: Partial<Record<PluginsKind, number>> = {};
    if (data) {
      out.connector = yourConnectors(data.servers, query).length + searchEntries(browseEntries(data.catalogue), query).length;
    }
    if (!found.loading && !found.error) {
      // A skill added from the catalogue is already among the catalogue's own matches.
      const own = library.mySkills.filter((skill) => skill.type === "custom" || !found.remoteEnabled);
      out.skill = yourSkills(own, platform.skills, query).length + found.total;
    }
    return out;
  }, [searching, data, query, found, library.mySkills, platform.skills]);

  return (
    <div>
      <KindTabs value={kind} counts={counts} attention={attention} onChange={setKind} />
      <div id={PLUGINS_PANEL_ID} role="tabpanel" aria-labelledby={kindTabId(kind)} className="pt-6">
        {kind === "connector" ? (
          <ConnectorsList pmcp={pmcp} compact={compact} browse={browse} onOpen={onOpenConnector} onAddOwn={onAddConnector} />
        ) : (
          <SkillsList library={library} platform={platform} compact={compact} browse={browse} onOpen={onOpenSkill} onCreate={onCreateSkill} />
        )}
      </div>
    </div>
  );
}
