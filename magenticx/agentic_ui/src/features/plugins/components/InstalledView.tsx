import { useMemo, useState } from "react";
import { Braces, Search } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { ResponsiveModal } from "@/shared/ui/responsive-modal";
import { usePlatformSkills } from "@/shared/hooks/usePlatformSkills";
import { serverHost } from "@/shared/lib/mcpStatus";
import { cn } from "@/shared/lib/utils";
import type { UserSkill, UserSkillDetail } from "@/shared/lib/types";
import type { PluginsMcp } from "@/features/plugins/hooks/usePluginsMcp";
import { useRowMotion } from "@/features/plugins/hooks/useRowMotion";
import { categoryLabel, serverAttention } from "@/features/plugins/lib/mcpServers";
import { TOOLBAR_PILL, TOUCH_HIT_SM } from "@/features/plugins/lib/styles";
import { InstalledServerRow } from "./installed_parts/InstalledServerRow";
import { NeedsYou, type NeedsYouItem } from "./installed_parts/NeedsYou";
import { McpJsonPanel } from "./mcp_parts/McpJsonPanel";
import { McpServersError, McpServersSkeleton } from "./mcp_parts/McpServersStates";
import { KindHeading } from "./plugins_parts/KindHeading";
import { PluginsList } from "./plugins_parts/PluginsList";
import SkillsLibrary from "./skills_parts/SkillsLibrary";

/** The user's skill library, as the shell holds it (the same state an agent's Skills tab reads). */
export type InstalledSkills = {
  mySkills: UserSkill[];
  loading: boolean;
  details?: Record<string, UserSkillDetail>;
  isDetailLoading: (skillName: string) => boolean;
  onLoadDetail?: (skillName: string) => Promise<void>;
  onRemove?: (skillName: string) => Promise<void>;
};

/**
 * Plugins → Installed (plan 51): everything the user added. What needs them
 * leads ("N need you": a tool change to review, a sign-in, a key, a test);
 * then their MCP servers, each row opening its page with an on/off switch
 * beside it, and the `mcp.json` view of them; then their skills, with the
 * built-in ones folded below.
 */
export default function InstalledView({
  pmcp,
  compact,
  skills,
  onOpenServer,
  onBrowse,
  onNewSkill,
}: {
  pmcp: PluginsMcp;
  compact: boolean;
  skills: InstalledSkills;
  onOpenServer: (serverId: string) => void;
  onBrowse: () => void;
  onNewSkill: () => void;
}) {
  const rowMotion = useRowMotion(0.03);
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

  const subtitleOf = (catalogueId: string | null, url: string | null) => {
    const entry = catalogueId ? catalogue.find((row) => row.id === catalogueId) : undefined;
    return entry ? categoryLabel(entry.category) : serverHost(url);
  };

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

  const nothing = mcp.data !== null && servers.length === 0 && !skills.loading && skills.mySkills.length === 0;

  return (
    <div className="space-y-8">
      {needs.length ? (
        <NeedsYou
          items={needs}
          busy={(server) => mcp.isBusy(server.id) || pmcp.isConnecting(server.id)}
          onAct={act}
        />
      ) : null}

      {nothing ? (
        <div className="rounded-[1.4rem] border border-dashed border-border/70 px-6 py-14 text-center">
          <p className="text-sm font-semibold text-foreground">Nothing added yet</p>
          <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted-foreground">
            Add skills and MCP servers from the catalogue; your agents pick from what is here.
          </p>
          <Button type="button" onClick={onBrowse} className="mt-4 h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold">
            <Search aria-hidden />
            Browse the catalogue
          </Button>
        </div>
      ) : null}

      {mcp.loading || mcp.error || servers.length ? (
        <section aria-label="MCP servers">
          <KindHeading
            kind="mcp"
            title="MCP servers"
            count={mcp.data ? servers.length : null}
            description="Their tools start off on every agent: switch them on in an agent's Tools tab."
            action={
              servers.length ? (
                <button
                  type="button"
                  onClick={() => setJsonOpen(true)}
                  aria-haspopup="dialog"
                  className={cn(TOOLBAR_PILL, TOUCH_HIT_SM, "shrink-0 gap-2 pl-2.5 [&_svg]:text-primary")}
                >
                  <Braces aria-hidden />
                  <span className="font-mono">mcp.json</span>
                </button>
              ) : null
            }
          />
          {mcp.loading ? (
            <McpServersSkeleton />
          ) : !mcp.data ? (
            <McpServersError onRetry={mcp.retry} />
          ) : (
            <PluginsList label="MCP servers">
              {servers.map((server, index) => (
                <InstalledServerRow
                  key={server.id}
                  server={server}
                  subtitle={subtitleOf(server.catalogueId, server.url)}
                  busy={mcp.isBusy(server.id)}
                  onOpen={() => onOpenServer(server.id)}
                  onSetEnabled={(enabled) => void mcp.setEnabled(server, enabled)}
                  motionProps={rowMotion(index)}
                />
              ))}
            </PluginsList>
          )}
        </section>
      ) : null}

      {nothing ? null : (
        <SkillsLibrary
          mySkills={skills.mySkills}
          loading={skills.loading}
          details={skills.details}
          isDetailLoading={skills.isDetailLoading}
          onLoadDetail={skills.onLoadDetail}
          onRemove={skills.onRemove}
          platform={platform}
          onBrowseCatalogue={onBrowse}
          onNewSkill={onNewSkill}
        />
      )}

      <ResponsiveModal
        open={jsonOpen}
        onOpenChange={setJsonOpen}
        compact={compact}
        wide
        title="mcp.json"
        description="Your servers in the file every MCP client reads: Claude Code, Cursor, VS Code…"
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
