import { useMemo, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Plus, Search } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { ResponsiveModal } from "@/shared/ui/responsive-modal";
import { usePlatformSkills } from "@/shared/hooks/usePlatformSkills";
import { cn } from "@/shared/lib/utils";
import type { PluginsKind, UserSkill } from "@/shared/lib/types";
import { useBrowseState } from "@/features/plugins/hooks/useBrowseState";
import type { PluginsMcp } from "@/features/plugins/hooks/usePluginsMcp";
import { useRowMotion } from "@/features/plugins/hooks/useRowMotion";
import { filterMySkills, filterServers, serversOfKind } from "@/features/plugins/lib/browse";
import { serversNeedingYou } from "@/features/plugins/lib/mcpServers";
import { PLUGINS_PANEL_ID, kindTabId } from "@/features/plugins/lib/tabs";
import { FilterTokens } from "./browse_parts/FilterTokens";
import { RowSkeletons } from "./browse_parts/RowSkeletons";
import { ConnectorRow } from "./installed_parts/ConnectorRow";
import { InstalledServerRow } from "./installed_parts/InstalledServerRow";
import { NeedsYou, type NeedsYouItem } from "./installed_parts/NeedsYou";
import { McpJsonPanel } from "./mcp_parts/McpJsonPanel";
import { McpServersError } from "./mcp_parts/McpServersStates";
import { KindTabs } from "./plugins_parts/KindTabs";
import { PluginRow, RowGrid } from "./plugins_parts/PluginRow";
import { PluginsList } from "./plugins_parts/PluginsList";
import { SkillTile } from "./plugins_parts/SkillTile";
import BuiltInSkills from "./skills_parts/BuiltInSkills";

/** The user's skill library, as the shell holds it (the same state an agent's Skills tab reads). */
export type InstalledSkills = {
  mySkills: UserSkill[];
  loading: boolean;
};

/** The file's name: a file name, not words. */
const MCP_JSON = "mcp.json";

/** A skill's line on Installed: where it came from, and its folder. */
const skillLine = (skill: UserSkill, t: TFunction<"plugins">): string =>
  [
    skill.type === "custom" ? t("installed.custom") : (skill.provenance?.sourceLabel ?? t("installed.catalogue")),
    skill.category,
  ]
    .filter(Boolean)
    .join(" · ");

/** A word that acts, at text size: 44px tall for a finger. */
const QUIET_LINK =
  "relative rounded font-medium transition-colors hover:text-foreground hover:underline focus-ring after:absolute after:-inset-x-1 after:-inset-y-3 after:content-['']";

/**
 * The Plugins list with its filter on Installed (plan 51, v4): only what the
 * user added, under the same kind tabs; the search and the Needs choice
 * narrow it like the full list. On MCP servers what needs the user ("N need
 * you": a tool change to review, a sign-in, a key, a test) leads, its tab
 * carries a warning dot, and the line above the rows opens the `mcp.json`
 * view. On Skills the built-in skills are folded below; on Connectors the
 * rows are the user's accounts. The rows are the full list's, with no switch:
 * a row opens its page, which has them.
 */
export default function InstalledView({
  pmcp,
  compact,
  skills,
  onOpenServer,
  onOpenSkill,
  onNewSkill,
}: {
  pmcp: PluginsMcp;
  compact: boolean;
  skills: InstalledSkills;
  onOpenServer: (serverId: string) => void;
  /** Open one of the user's skills by its name. */
  onOpenSkill: (skillName: string) => void;
  onNewSkill: () => void;
}) {
  const { t } = useTranslation("plugins");
  const { kind, setKind, query, filter, setFilter, clearAll } = useBrowseState();
  const rowMotion = useRowMotion(0.025);
  const [jsonOpen, setJsonOpen] = useState(false);
  const platform = usePlatformSkills();
  const { mcp } = pmcp;
  const servers = useMemo(() => mcp.data?.servers ?? [], [mcp.data]);
  const catalogue = useMemo(() => mcp.data?.catalogue ?? [], [mcp.data]);
  // The open tab's part of them: MCP servers, or the accounts (connectors).
  const kindServers = useMemo(() => serversOfKind(servers, kind), [servers, kind]);
  const shownServers = useMemo(
    () => filterServers(kindServers, catalogue, query, filter.need),
    [kindServers, catalogue, query, filter.need],
  );
  const matchesOf = (of: PluginsKind) => filterServers(serversOfKind(servers, of), catalogue, query, filter.need);
  const shownSkills = useMemo(
    () => filterMySkills(skills.mySkills, query, filter.need),
    [skills.mySkills, query, filter.need],
  );
  const needs = useMemo(() => serversNeedingYou(shownServers), [shownServers]);
  const attentionOf = (of: PluginsKind) => serversNeedingYou(serversOfKind(servers, of)).length;
  const narrowed = Boolean(query.trim()) || filter.need !== "any";

  const act = ({ server, attention }: NeedsYouItem) => {
    if (attention === "untested") {
      pmcp.test(server);
      return;
    }
    if (attention === "sign_in" && server.authType === "oauth") {
      pmcp.connect(server);
      return;
    }
    if (attention === "sign_in") {
      const entry = server.catalogueId ? catalogue.find((row) => row.id === server.catalogueId) : undefined;
      pmcp.setDialog(entry ? { kind: "key", entry, server } : { kind: "edit", server });
      return;
    }
    onOpenServer(server.id);
  };

  const counts: Partial<Record<PluginsKind, number>> = {
    ...(mcp.data ? { mcp: matchesOf("mcp").length, connector: matchesOf("connector").length } : {}),
    ...(skills.loading && !skills.mySkills.length ? {} : { skill: shownSkills.length }),
  };

  const empty = (
    <div className="rounded-[1.4rem] border border-dashed border-border/70 px-6 py-14 text-center">
      <p className="text-sm font-semibold text-foreground">{t(`installed.empty.${kind}`)}</p>
      <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted-foreground">
        {t("installed.emptyBody")}
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <Button type="button" onClick={() => setFilter({ ...filter, show: "all" })} className="h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold">
          <Search aria-hidden />
          {t(`installed.browse.${kind}`)}
        </Button>
        {kind === "skill" ? (
          <Button
            type="button"
            variant="outline"
            onClick={onNewSkill}
            className="h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold"
          >
            <Plus aria-hidden />
            {t("installed.newSkill")}
          </Button>
        ) : null}
      </div>
    </div>
  );

  // Something is installed, but the words or the Needs choice leave none of it.
  const nothing = (
    <div className="rounded-[1.4rem] border border-dashed border-border/70 px-6 py-14 text-center">
      <p className="text-sm font-semibold text-foreground">{t("browse.nothingTitle")}</p>
      <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted-foreground">{t("browse.nothing")}</p>
      <Button
        type="button"
        variant="outline"
        onClick={clearAll}
        className="mt-4 h-9 rounded-full px-4 text-[13px] font-semibold"
      >
        {t("browse.clearAll")}
      </Button>
    </div>
  );

  const mcpBody = () => {
    if (!mcp.data) {
      return mcp.loading ? (
        <RowGrid label={t("browse.loadingServers")}>
          <RowSkeletons count={2} />
        </RowGrid>
      ) : (
        <McpServersError onRetry={mcp.retry} />
      );
    }
    if (!kindServers.length) return empty;
    if (!shownServers.length) return nothing;
    return (
      <div className="space-y-5">
        {needs.length ? (
          <NeedsYou
            items={needs}
            busy={(server) => mcp.isBusy(server.id) || pmcp.isConnecting(server.id)}
            onAct={act}
          />
        ) : null}
        <RowGrid label={t(kind === "connector" ? "connectors.accounts" : "kinds.mcp")}>
          {shownServers.map((server, index) =>
            kind === "connector" ? (
              <ConnectorRow key={server.id} server={server} onOpen={() => onOpenServer(server.id)} motionProps={rowMotion(index)} />
            ) : (
              <InstalledServerRow
                key={server.id}
                server={server}
                description={catalogue.find((entry) => entry.id === server.catalogueId)?.description ?? null}
                onOpen={() => onOpenServer(server.id)}
                motionProps={rowMotion(index)}
              />
            ),
          )}
        </RowGrid>
      </div>
    );
  };

  const skillBody = () => {
    if (skills.loading && !skills.mySkills.length) {
      return (
        <RowGrid label={t("installed.loadingSkills")}>
          <RowSkeletons count={2} />
        </RowGrid>
      );
    }
    return (
      <div className="space-y-6">
        {shownSkills.length ? (
          <RowGrid label={t("installed.yourSkills")}>
            {shownSkills.map((skill, index) => (
              <PluginRow
                key={skill.name}
                tile={<SkillTile />}
                name={skill.name}
                line={skillLine(skill, t)}
                onOpen={() => onOpenSkill(skill.name)}
                motionProps={rowMotion(index)}
              />
            ))}
          </RowGrid>
        ) : skills.mySkills.length ? (
          nothing
        ) : (
          empty
        )}
        {!narrowed && (platform.loading || platform.error || platform.skills.length) ? (
          <PluginsList label={t("installed.builtIn")}>
            <BuiltInSkills platform={platform} />
          </PluginsList>
        ) : null}
      </div>
    );
  };

  return (
    <div>
      <KindTabs value={kind} counts={counts} attention={{ mcp: attentionOf("mcp"), connector: attentionOf("connector") }} onChange={setKind} />
      <div id={PLUGINS_PANEL_ID} role="tabpanel" aria-labelledby={kindTabId(kind)} className="pt-6">
        {/* What the list is, the way back to everything, and (MCP servers) the file behind it, on one line. */}
        <div className="mb-3 flex min-h-8 items-center justify-between gap-4 text-[13px] text-muted-foreground">
          <p>
            <span className="tabular-nums">{t("installed.count", { count: counts[kind] ?? 0 })}</span>
            <span aria-hidden className="mx-1.5 opacity-50">·</span>
            <button type="button" onClick={() => setFilter({ ...filter, show: "all" })} className={cn(QUIET_LINK, "text-foreground")}>
              {t("installed.showAll")}
            </button>
          </p>
          {kind === "mcp" && kindServers.length ? (
            <button type="button" onClick={() => setJsonOpen(true)} aria-haspopup="dialog" className={QUIET_LINK}>
              {t("installed.editJson")}
            </button>
          ) : null}
        </div>
        <FilterTokens filter={{ ...filter, show: "all" }} onChange={(next) => setFilter({ ...next, show: filter.show })} />
        {kind === "skill" ? skillBody() : mcpBody()}
      </div>

      <ResponsiveModal
        open={jsonOpen}
        onOpenChange={setJsonOpen}
        compact={compact}
        wide
        title={MCP_JSON}
        description={t("installed.jsonDescription")}
      >
        <div
          className={cn(
            "min-h-0 flex-1 overflow-y-auto",
            compact ? "px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-2" : "px-5 pb-5 pt-1",
          )}
        >
          <McpJsonPanel userId={pmcp.userId} secretsWindow={pmcp.secretsWindow} />
        </div>
      </ResponsiveModal>
    </div>
  );
}
