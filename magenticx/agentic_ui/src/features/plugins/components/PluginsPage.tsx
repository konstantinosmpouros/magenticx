import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { InfoCard } from "@/shared/ui/surfaces";
import { ScrollArea } from "@/shared/ui/scroll-area";
import { SidebarTrigger } from "@/shared/ui/sidebar";
import { StepUpNotice } from "@/shared/ui/step-up-notice";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import type { CustomSkillCreatePayload, McpServer, PluginsTab, SkillsSubView, UserSkill } from "@/shared/lib/types";
import { usePluginsMcp, type McpDialog } from "@/features/plugins/hooks/usePluginsMcp";
import { serverAttention } from "@/features/plugins/lib/mcpServers";
import { serverPageModel } from "@/features/plugins/lib/serverPage";
import { PLUGINS_PANEL_ID, PLUGINS_TAB_ITEMS, pluginsTabId } from "@/features/plugins/lib/tabs";
import BrowseView from "./BrowseView";
import InstalledView, { type InstalledSkills } from "./InstalledView";
import McpServerPage from "./McpServerPage";
import { ConnectKeyModal } from "./mcp_parts/ConnectKeyModal";
import { McpServerDialog, type McpServerDialogMode } from "./mcp_parts/McpServerDialog";
import { NewMenu } from "./plugins_parts/NewMenu";
import { PluginsBreadcrumb } from "./plugins_parts/PluginsBreadcrumb";
import { PluginsTabs } from "./plugins_parts/PluginsTabs";
import SkillBuilder from "./skills_parts/SkillBuilder";

/** The shell's skill library and its writes, as the page needs them. */
export type PluginsSkills = InstalledSkills & {
  /** Resolves true when the skill landed in the list. */
  onAddRemoteSkillToPool?: (sourceId: string, skillId: string) => Promise<boolean>;
  onCreateCustomSkill?: (payload: CustomSkillCreatePayload) => Promise<UserSkill | null>;
  /** Re-read the list from the server (an agent may have written to it). */
  onRefreshMySkills: () => Promise<void>;
};

const NO_DIALOG: McpServerDialogMode = { kind: "new" };

/**
 * The Plugins page (`/plugins`, plans 39 and 51): one catalogue of what
 * agents can use and the user's library of it. Two tabs — Browse (skills and
 * MCP servers, one search and filter) and Installed (what needs the user
 * first) — and inner pages that replace the tabs with a breadcrumb: an MCP
 * server's page and the skill builder. "+ New" adds an MCP server by its URL
 * or makes a skill. The MCP dialogs and the remove confirmation live here, so
 * every view opens the same ones.
 */
export default function PluginsPage({
  tab,
  onTabChange,
  view,
  serverId,
  from,
  onOpenServer,
  onOpenBuilder,
  onBack,
  userId,
  skills,
}: {
  tab: PluginsTab;
  onTabChange: (tab: PluginsTab) => void;
  /** The skill builder, or none. */
  view: SkillsSubView;
  /** The MCP server page open, if any. */
  serverId: string | null;
  /** The tab an inner page was opened from, for its breadcrumb (none when opened from a link). */
  from: PluginsTab | null;
  onOpenServer: (serverId: string) => void;
  onOpenBuilder: () => void;
  /** Leave an inner page. */
  onBack: () => void;
  userId: string | null;
  skills: PluginsSkills;
}) {
  const reduceMotion = useReducedMotion();
  const compact = useIsMobile();
  const pmcp = usePluginsMcp(userId);
  const { mcp, oauth } = pmcp;
  const [builderName, setBuilderName] = useState("");

  // The list may have changed since the last visit (an agent's `create_skill`
  // tool writes to it, and nothing tells the client), so it is read again.
  const { onRefreshMySkills } = skills;
  useEffect(() => {
    void onRefreshMySkills();
  }, [onRefreshMySkills]);

  const servers = useMemo(() => mcp.data?.servers ?? [], [mcp.data]);
  const attention = servers.filter((server) => serverAttention(server) !== null).length;
  const installed = mcp.data ? servers.length + skills.mySkills.length : null;
  const serverModel = serverId && mcp.data ? serverPageModel(serverId, servers, mcp.data.catalogue) : null;
  const serverName = serverModel?.name ?? serverId ?? "";
  // Opened from a link, an added server reads as part of Installed, one not added as part of the catalogue.
  const serverCrumb =
    from === "installed" || (from === null && serverModel?.server) ? "Installed" : "MCP servers";
  const mySkillIds = useMemo(() => new Set(skills.mySkills.map((skill) => skill.name)), [skills.mySkills]);

  useEffect(() => {
    const previous = document.title;
    document.title = serverId ? `${serverName} · Plugins · mAgenticX` : "Plugins · mAgenticX";
    return () => {
      document.title = previous;
    };
  }, [serverId, serverName]);

  // The dialogs keep their last content while they close.
  const [lastDialog, setLastDialog] = useState<McpDialog | null>(null);
  useEffect(() => {
    if (pmcp.dialog) setLastDialog(pmcp.dialog);
  }, [pmcp.dialog]);
  const dialogMode: McpServerDialogMode =
    lastDialog && lastDialog.kind !== "key" ? lastDialog : NO_DIALOG;
  const keyDialog = lastDialog?.kind === "key" ? lastDialog : null;
  const replacement =
    dialogMode.kind === "duplicate" && dialogMode.duplicate.existingKind === "remote" && dialogMode.duplicate.catalogueId
      ? (mcp.data?.catalogue.find((entry) => entry.id === dialogMode.duplicate.catalogueId) ?? null)
      : null;
  const closeDialog = (open: boolean) => {
    if (!open) pmcp.setDialog(null);
  };
  const saved = (server: McpServer) => {
    mcp.upsert(server);
    pmcp.setDialog(null);
  };
  const removing = pmcp.removing;

  const openBuilder = (name = "") => {
    setBuilderName(name);
    onOpenBuilder();
  };

  const inner = serverId ? "server" : view === "create" ? "builder" : null;
  const viewKey = inner === "server" ? `server-${serverId}` : inner ?? tab;
  const fade = {
    initial: reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6 },
    animate: { opacity: 1, y: 0, transition: { duration: 0.22, ease: "easeOut" as const } },
    exit: { opacity: 0, transition: { duration: 0.12, ease: "easeIn" as const } },
  };

  return (
    <div className="flex h-full flex-col bg-background">
      <header className="relative flex-shrink-0 px-4 pt-4 sm:px-6 sm:pt-8">
        <div className={`mx-auto flex min-h-11 w-full max-w-5xl items-center gap-2 sm:min-h-9 sm:gap-3 ${inner ? "border-b border-border/60 pb-3" : ""}`}>
          {/* On mobile the sidebar is an overlay sheet and this page covers
              ChatHeader's own trigger, so the page carries its own. */}
          <SidebarTrigger
            aria-label="Toggle sidebar"
            className="-ml-1.5 inline-flex h-10 w-10 flex-shrink-0 rounded-xl bg-transparent text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground active:bg-[hsl(var(--hover-surface-strong))] focus-visible:ring-2 focus-visible:ring-ring md:hidden [&_svg]:size-5"
          />
          {inner ? (
            <PluginsBreadcrumb
              from={inner === "server" ? serverCrumb : null}
              current={inner === "server" ? serverName : "New skill"}
              onBack={onBack}
            />
          ) : (
            <>
              <h1 className="min-w-0 flex-1 text-xl font-semibold tracking-tight text-foreground sm:text-2xl">Plugins</h1>
              <NewMenu onNewServer={() => pmcp.setDialog({ kind: "new" })} onNewSkill={() => openBuilder()} />
            </>
          )}
        </div>
        {inner ? null : (
          <div className="mx-auto mt-3 w-full max-w-5xl border-b border-border/60 pb-3 sm:mt-5">
            <PluginsTabs
              tabs={PLUGINS_TAB_ITEMS}
              value={tab}
              onChange={onTabChange}
              installed={installed}
              attention={attention}
            />
          </div>
        )}
      </header>

      {/* A Radix scroll area, not a plain overflow div: the skill builder sizes
          itself to the room left in the nearest Radix viewport. */}
      <ScrollArea key={viewKey} className="min-h-0 flex-1">
        <div className="px-4 sm:px-6">
          <div
            id={inner ? undefined : PLUGINS_PANEL_ID}
            role={inner ? undefined : "tabpanel"}
            aria-labelledby={inner ? undefined : pluginsTabId(tab)}
            className="mx-auto w-full max-w-5xl pb-16 pt-6"
          >
            {oauth.pending && !oauth.stepUpPending ? (
              <StepUpNotice onCancel={oauth.cancel} className="mb-5">
                {`Finish signing in to ${oauth.pending.serverName} in the window that opened.`}
              </StepUpNotice>
            ) : null}
            {oauth.stepUpPending ? <StepUpNotice onCancel={oauth.cancel} className="mb-5" /> : null}
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={viewKey} {...fade}>
                {inner === "server" && serverId ? (
                  <McpServerPage serverId={serverId} pmcp={pmcp} onBack={onBack} />
                ) : inner === "builder" ? (
                  <InfoCard>
                    <SkillBuilder
                      mySkills={skills.mySkills}
                      initialName={builderName}
                      onCreate={skills.onCreateCustomSkill ?? (async () => null)}
                      onClose={onBack}
                      prefersReducedMotion={reduceMotion}
                    />
                  </InfoCard>
                ) : tab === "installed" ? (
                  <InstalledView
                    pmcp={pmcp}
                    compact={compact}
                    skills={skills}
                    onOpenServer={onOpenServer}
                    onBrowse={() => onTabChange("browse")}
                    onNewSkill={() => openBuilder()}
                  />
                ) : (
                  <BrowseView
                    pmcp={pmcp}
                    compact={compact}
                    mySkillIds={mySkillIds}
                    onAddSkill={skills.onAddRemoteSkillToPool}
                    onOpenServer={onOpenServer}
                    onNewServer={() => pmcp.setDialog({ kind: "new" })}
                    onCreateSkill={openBuilder}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </ScrollArea>

      <McpServerDialog
        open={pmcp.dialog !== null && pmcp.dialog.kind !== "key"}
        mode={dialogMode}
        onOpenChange={closeDialog}
        compact={compact}
        userId={userId}
        secretsWindow={pmcp.secretsWindow}
        replacement={replacement}
        replacing={replacement !== null && pmcp.catalogueAdd.addingId === replacement.id}
        stepUp={pmcp.catalogueAdd.stepUp}
        onReplace={(entry, existingServerId) => void pmcp.catalogueAdd.replace(entry, existingServerId)}
        onSaved={saved}
        onConnect={(request) => void oauth.connect({ ...request, secretsWindow: pmcp.secretsWindow })}
        onDuplicate={(duplicate) => pmcp.setDialog({ kind: "duplicate", duplicate })}
      />

      {keyDialog ? (
        <ConnectKeyModal
          key={`${keyDialog.entry.id}-${keyDialog.server?.id ?? "new"}`}
          open={pmcp.dialog?.kind === "key"}
          onOpenChange={closeDialog}
          compact={compact}
          userId={userId}
          entry={keyDialog.entry}
          server={keyDialog.server}
          secretsWindow={pmcp.secretsWindow}
          adding={pmcp.catalogueAdd.addingId === keyDialog.entry.id}
          stepUp={pmcp.catalogueAdd.stepUp}
          onAdd={(key) => void pmcp.catalogueAdd.add(keyDialog.entry, key || undefined)}
          onSaved={saved}
        />
      ) : null}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : pmcp.setRemoving(null))}
        title={removing ? `Remove ${removing.name}?` : "Remove server?"}
        confirmLabel="Remove"
        description={
          <>
            This removes the server, its saved key or sign-in (revoked at the provider when it allows) and its
            tool choices on every agent.
            {mcp.stepUp.pending ? <StepUpNotice onCancel={mcp.stepUp.cancel} className="mt-3" /> : null}
          </>
        }
        onConfirm={async () => {
          if (!removing) return;
          const gone = await mcp.remove(removing);
          // A server added by URL has no page left; a catalogue one shows its Add again.
          if (gone && serverId && removing.kind === "remote") onBack();
        }}
      />
    </div>
  );
}
