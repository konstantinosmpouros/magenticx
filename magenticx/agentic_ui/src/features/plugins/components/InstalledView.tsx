import { useMemo, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Braces, ChevronRight, Plus, Search } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { ResponsiveModal } from "@/shared/ui/responsive-modal";
import { usePlatformSkills } from "@/shared/hooks/usePlatformSkills";
import { cn } from "@/shared/lib/utils";
import type { PluginsKind, UserSkill } from "@/shared/lib/types";
import { useBrowseState } from "@/features/plugins/hooks/useBrowseState";
import type { PluginsMcp } from "@/features/plugins/hooks/usePluginsMcp";
import { useRowMotion } from "@/features/plugins/hooks/useRowMotion";
import { serverAttention } from "@/features/plugins/lib/mcpServers";
import { TOOLBAR_PILL, TOUCH_HIT_SM } from "@/features/plugins/lib/styles";
import { RowSkeletons } from "./browse_parts/RowSkeletons";
import { InstalledServerRow } from "./installed_parts/InstalledServerRow";
import { NeedsYou, type NeedsYouItem } from "./installed_parts/NeedsYou";
import { McpJsonPanel } from "./mcp_parts/McpJsonPanel";
import { McpServersError } from "./mcp_parts/McpServersStates";
import { ConnectorsSoon } from "./plugins_parts/ConnectorsSoon";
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

/**
 * Plugins → Installed (plan 51, v4): what the user added, under the same kind
 * tabs as Browse (the chosen tab carries over). Each tab lists its own kind in
 * compact rows. On MCP servers what needs the user ("N need you": a tool
 * change to review, a sign-in, a key, a test) leads, its tab carries a
 * warning dot, every row has its on/off switch and opens the server's page,
 * and the `mcp.json` view sits above them. On Skills each row opens the
 * skill's page, the built-in skills folded below.
 */
export default function InstalledView({
  pmcp,
  compact,
  skills,
  onOpenServer,
  onOpenSkill,
  onBrowse,
  onNewSkill,
}: {
  pmcp: PluginsMcp;
  compact: boolean;
  skills: InstalledSkills;
  onOpenServer: (serverId: string) => void;
  /** Open one of the user's skills by its name. */
  onOpenSkill: (skillName: string) => void;
  /** Browse the open kind. */
  onBrowse: () => void;
  onNewSkill: () => void;
}) {
  const { t } = useTranslation("plugins");
  const { kind, setKind } = useBrowseState();
  const rowMotion = useRowMotion(0.025);
  const [jsonOpen, setJsonOpen] = useState(false);
  const platform = usePlatformSkills();
  const { mcp } = pmcp;
  const servers = useMemo(() => mcp.data?.servers ?? [], [mcp.data]);
  const catalogue = useMemo(() => mcp.data?.catalogue ?? [], [mcp.data]);
  const needs = useMemo(
    () =>
      servers.flatMap((server): NeedsYouItem[] => {
        const attention = serverAttention(server);
        return attention ? [{ server, attention }] : [];
      }),
    [servers],
  );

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
    ...(mcp.data ? { mcp: servers.length } : {}),
    ...(skills.loading && !skills.mySkills.length ? {} : { skill: skills.mySkills.length }),
    connector: 0,
  };

  const empty = (
    <div className="rounded-[1.4rem] border border-dashed border-border/70 px-6 py-14 text-center">
      <p className="text-sm font-semibold text-foreground">{t(`installed.empty.${kind}`)}</p>
      <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted-foreground">
        {t("installed.emptyBody")}
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <Button type="button" onClick={onBrowse} className="h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold">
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
    if (!servers.length) return empty;
    return (
      <div className="space-y-5">
        {needs.length ? (
          <NeedsYou
            items={needs}
            busy={(server) => mcp.isBusy(server.id) || pmcp.isConnecting(server.id)}
            onAct={act}
          />
        ) : null}
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setJsonOpen(true)}
            aria-haspopup="dialog"
            className={cn(TOOLBAR_PILL, TOUCH_HIT_SM, "shrink-0 gap-2 pl-2.5 [&_svg]:text-primary")}
          >
            <Braces aria-hidden />
            <span className="font-mono">{MCP_JSON}</span>
          </button>
        </div>
        <RowGrid label={t("kinds.mcp")}>
          {servers.map((server, index) => (
            <InstalledServerRow
              key={server.id}
              server={server}
              busy={mcp.isBusy(server.id)}
              onOpen={() => onOpenServer(server.id)}
              onSetEnabled={(enabled) => void mcp.setEnabled(server, enabled)}
              motionProps={rowMotion(index)}
            />
          ))}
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
        {skills.mySkills.length ? (
          <RowGrid label={t("installed.yourSkills")}>
            {skills.mySkills.map((skill, index) => (
              <PluginRow
                key={skill.name}
                tile={<SkillTile />}
                name={skill.name}
                line={skillLine(skill, t)}
                onOpen={() => onOpenSkill(skill.name)}
                motionProps={rowMotion(index)}
                end={
                  <ChevronRight
                    className="pointer-events-none h-4 w-4 text-muted-foreground/70 transition-transform group-hover/row:translate-x-0.5 motion-reduce:transition-none"
                    aria-hidden
                  />
                }
              />
            ))}
          </RowGrid>
        ) : (
          empty
        )}
        {platform.loading || platform.error || platform.skills.length ? (
          <PluginsList label={t("installed.builtIn")}>
            <BuiltInSkills platform={platform} />
          </PluginsList>
        ) : null}
      </div>
    );
  };

  return (
    <div>
      <KindTabs value={kind} counts={counts} attention={{ mcp: needs.length }} onChange={setKind} />
      <div className="pt-6">
        {kind === "mcp" ? mcpBody() : kind === "skill" ? skillBody() : <ConnectorsSoon />}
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
