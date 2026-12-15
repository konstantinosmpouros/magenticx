import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Search } from "lucide-react";

import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { InfoCard } from "@/shared/ui/surfaces";
import { ScrollArea } from "@/shared/ui/scroll-area";
import { SidebarTrigger } from "@/shared/ui/sidebar";
import { StepUpNotice } from "@/shared/ui/step-up-notice";
import { UnderlineTabs } from "@/shared/ui/underline-tabs";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { PRODUCT_NAME } from "@/shared/lib/consts/languages";
import { cn } from "@/shared/lib/utils";
import type {
  Agent,
  AgentSkillAssignments,
  CustomSkillCreatePayload,
  McpServer,
  PluginsTab,
  SkillsSubView,
  UserSkill,
  UserSkillDetail,
} from "@/shared/lib/types";
import { useBrowseState } from "@/features/plugins/hooks/useBrowseState";
import { usePluginsMcp, type McpDialog } from "@/features/plugins/hooks/usePluginsMcp";
import { useSkillPage } from "@/features/plugins/hooks/useSkillPage";
import { filterEntries, needCounts } from "@/features/plugins/lib/browse";
import { serverAttention } from "@/features/plugins/lib/mcpServers";
import { serverPageModel } from "@/features/plugins/lib/serverPage";
import { PLUGINS_PANEL_ID, PLUGINS_TAB_ITEMS, pluginsTabId } from "@/features/plugins/lib/tabs";
import BrowseView from "./BrowseView";
import InstalledView, { type InstalledSkills } from "./InstalledView";
import McpServerPage from "./McpServerPage";
import SkillPage from "./SkillPage";
import { FilterControl } from "./browse_parts/FilterControl";
import { ConnectKeyModal } from "./mcp_parts/ConnectKeyModal";
import { McpServerDialog, type McpServerDialogMode } from "./mcp_parts/McpServerDialog";
import { AddMenu } from "./plugins_parts/AddMenu";
import { PluginsBreadcrumb } from "./plugins_parts/PluginsBreadcrumb";
import { SearchField } from "./plugins_parts/SearchField";
import SkillBuilder from "./skills_parts/SkillBuilder";

/** The shell's skill library and its writes, as the page needs them. */
export type PluginsSkills = InstalledSkills & {
  details?: Record<string, UserSkillDetail>;
  onLoadDetail?: (skillName: string) => Promise<void>;
  onRemove?: (skillName: string) => Promise<void>;
  /** Resolves true when the skill landed in the list. */
  onAddRemoteSkillToPool?: (sourceId: string, skillId: string) => Promise<boolean>;
  onCreateCustomSkill?: (payload: CustomSkillCreatePayload) => Promise<UserSkill | null>;
  /** Re-read the list from the server (an agent may have written to it). */
  onRefreshMySkills: () => Promise<void>;
};

const NO_DIALOG: McpServerDialogMode = { kind: "new" };

/**
 * The Plugins page (`/plugins`, plans 39 and 51, v4 layout): one catalogue of
 * what agents can use and the user's library of it. One header line — the
 * title, the search ("Search plugins"; behind an icon on a phone), the Filter
 * and "Add ▾" (an MCP server by its URL, or a new skill) — then two tabs,
 * Browse and Installed, each under the same kind tabs. Inner pages replace the
 * tabs with a breadcrumb: an MCP server's page, a skill's page and the skill
 * builder. The MCP dialogs and the remove confirmation live here, so every
 * view opens the same ones.
 */
export default function PluginsPage({
  tab,
  onTabChange,
  view,
  serverId,
  skillId,
  skillSource,
  from,
  onOpenServer,
  onOpenSkill,
  onOpenBuilder,
  onBack,
  userId,
  skills,
  agents,
  assignments,
}: {
  tab: PluginsTab;
  onTabChange: (tab: PluginsTab) => void;
  /** The skill builder, or none. */
  view: SkillsSubView;
  /** The MCP server page open, if any. */
  serverId: string | null;
  /** The skill page open, if any, and the catalogue source of one not added. */
  skillId: string | null;
  skillSource: string | null;
  /** The tab an inner page was opened from, for its breadcrumb (none when opened from a link). */
  from: PluginsTab | null;
  onOpenServer: (serverId: string) => void;
  /** Open a skill's page: one of the user's by name, or a catalogue one with its source. */
  onOpenSkill: (skillId: string, sourceId?: string) => void;
  onOpenBuilder: () => void;
  /** Leave an inner page. */
  onBack: () => void;
  userId: string | null;
  skills: PluginsSkills;
  /** The agents that take skills (deep agents), for a skill page's switches. */
  agents: readonly Agent[];
  assignments: AgentSkillAssignments;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const reduceMotion = useReducedMotion();
  const compact = useIsMobile();
  const pmcp = usePluginsMcp(userId);
  const { mcp, oauth } = pmcp;
  const [builderName, setBuilderName] = useState("");
  const { query, setQuery, filter, setFilter, kind } = useBrowseState();
  const [searchOpen, setSearchOpen] = useState(Boolean(query));
  const skillPage = useSkillPage({
    skillId: skillId ?? "",
    sourceId: skillSource,
    mySkills: skills.mySkills,
    loadingMySkills: skills.loading,
    details: skills.details,
    onLoadDetail: skillId ? skills.onLoadDetail : undefined,
  });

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
  const innerName = serverId ? (serverModel?.name ?? serverId) : (skillPage.model?.name ?? skillId ?? "");
  // Opened from a link, an added item reads as part of Installed, one not added as part of the catalogue.
  const innerCrumb =
    from === "installed" || (from === null && (serverId ? serverModel?.server : skillPage.model?.added))
      ? t("tabs.installed")
      : serverId
        ? t("kinds.mcp")
        : t("kinds.skill");
  const needCount = useMemo(
    () =>
      kind === "mcp"
        ? needCounts(filterEntries(mcp.data?.catalogue ?? [], query, { need: "any", hideAdded: filter.hideAdded }))
        : null,
    [kind, mcp.data, query, filter.hideAdded],
  );
  const mySkillIds = useMemo(() => new Set(skills.mySkills.map((skill) => skill.name)), [skills.mySkills]);

  useEffect(() => {
    const previous = document.title;
    document.title = innerName
      ? t("page.documentTitleInner", { name: innerName, product: PRODUCT_NAME })
      : t("page.documentTitle", { product: PRODUCT_NAME });
    return () => {
      document.title = previous;
    };
  }, [innerName, t]);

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

  const inner = serverId ? "server" : skillId ? "skill" : view === "create" ? "builder" : null;
  const viewKey =
    inner === "server" ? `server-${serverId}` : inner === "skill" ? `skill-${skillSource}/${skillId}` : (inner ?? tab);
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
            aria-label={t("page.toggleSidebar")}
            className="-ml-1.5 inline-flex h-10 w-10 flex-shrink-0 rounded-xl bg-transparent text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground active:bg-[hsl(var(--hover-surface-strong))] focus-visible:ring-2 focus-visible:ring-ring md:hidden [&_svg]:size-5"
          />
          {inner ? (
            <PluginsBreadcrumb
              from={inner === "builder" ? null : innerCrumb}
              current={inner === "builder" ? t("installed.newSkill") : innerName}
              onBack={onBack}
            />
          ) : (
            <>
              <h1 className="min-w-0 flex-1 text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
                {t("page.title")}
              </h1>
              {compact ? (
                <button
                  type="button"
                  onClick={() => setSearchOpen((open) => !open)}
                  aria-label={t("page.search")}
                  aria-expanded={searchOpen}
                  className={cn(
                    "grid size-11 shrink-0 place-items-center rounded-full transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring",
                    searchOpen ? "bg-[hsl(var(--hover-surface))] text-foreground" : "text-muted-foreground",
                  )}
                >
                  <Search className="h-[18px] w-[18px]" aria-hidden />
                </button>
              ) : (
                <SearchField value={query} onChange={setQuery} className="w-64 lg:w-72" />
              )}
              <FilterControl filter={filter} onChange={setFilter} counts={needCount} compact={compact} />
              <AddMenu onNewServer={() => pmcp.setDialog({ kind: "new" })} onNewSkill={() => openBuilder()} />
            </>
          )}
        </div>
        {!inner && compact && searchOpen ? (
          <div className="mx-auto mt-3 w-full max-w-5xl">
            <SearchField value={query} onChange={setQuery} autoFocus={!query} className="w-full" />
          </div>
        ) : null}
        {inner ? null : (
          <div className="mx-auto mt-3 w-full max-w-5xl sm:mt-5">
            <UnderlineTabs
              tabs={PLUGINS_TAB_ITEMS.map((item) => ({
                ...item,
                label: t(item.label as "tabs.browse" | "tabs.installed"),
                count: item.id === "installed" ? installed : null,
                dot: item.id === "installed" && attention ? "warning" : undefined,
                dotLabel: t("page.needsYou", { count: attention }),
              }))}
              value={tab}
              onChange={onTabChange}
              label={t("page.title")}
              panelId={PLUGINS_PANEL_ID}
              tabIdFor={pluginsTabId}
              data-tour="plugins-tabs"
              className="-mx-4 px-4 sm:mx-0 sm:px-0"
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
                {t("oauth.finishSigningIn", { name: oauth.pending.serverName })}
              </StepUpNotice>
            ) : null}
            {oauth.stepUpPending ? <StepUpNotice onCancel={oauth.cancel} className="mb-5" /> : null}
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={viewKey} {...fade}>
                {inner === "server" && serverId ? (
                  <McpServerPage serverId={serverId} pmcp={pmcp} onBack={onBack} />
                ) : inner === "skill" ? (
                  <SkillPage
                    page={skillPage}
                    agents={agents}
                    assignments={assignments}
                    onAdd={skills.onAddRemoteSkillToPool}
                    onRemove={skills.onRemove}
                    onBack={onBack}
                  />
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
                    onOpenSkill={(name) => onOpenSkill(name)}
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
                    onOpenSkill={(skill) =>
                      skills.mySkills.some((mine) => mine.name === skill.skillId)
                        ? onOpenSkill(skill.skillId)
                        : onOpenSkill(skill.skillId, skill.sourceId)
                    }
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
        title={removing ? t("remove.titleNamed", { name: removing.name }) : t("remove.title")}
        confirmLabel={t("common:actions.remove")}
        description={
          <>
            {t("remove.body")}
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
