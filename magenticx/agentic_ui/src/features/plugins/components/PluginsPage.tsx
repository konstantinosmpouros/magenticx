import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Search } from "lucide-react";

import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { InfoCard } from "@/shared/ui/surfaces";
import { ScrollArea } from "@/shared/ui/scroll-area";
import { SidebarTrigger } from "@/shared/ui/sidebar";
import { StepUpNotice } from "@/shared/ui/step-up-notice";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { PRODUCT_NAME } from "@/shared/lib/consts/languages";
import { isConnector, isConnectorEntry } from "@/shared/lib/connectors";
import { cn } from "@/shared/lib/utils";
import type {
  Agent,
  AgentSkillAssignments,
  CustomSkillCreatePayload,
  McpServer,
  SkillsSubView,
  UserSkill,
  UserSkillDetail,
} from "@/shared/lib/types";
import { useBrowseState } from "@/features/plugins/hooks/useBrowseState";
import { usePluginsMcp, type McpDialog } from "@/features/plugins/hooks/usePluginsMcp";
import { useSkillPage } from "@/features/plugins/hooks/useSkillPage";
import { filterCounts } from "@/features/plugins/lib/browse";
import { serverPageModel } from "@/features/plugins/lib/serverPage";
import BrowseView from "./BrowseView";
import InstalledView, { type InstalledSkills } from "./InstalledView";
import ConnectorPage from "./ConnectorPage";
import McpServerPage from "./McpServerPage";
import SkillPage from "./SkillPage";
import { FilterControl } from "./browse_parts/FilterControl";
import { ConnectDialog } from "./mcp_parts/ConnectDialog";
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
 * and "Add ▾" (an MCP server by its URL, or a new skill) — then one row of
 * kind tabs over the list. What is installed is marked in the list, and the
 * filter's Installed shows only that. Inner pages replace them with a
 * breadcrumb: an MCP server's page, a skill's page and the skill builder. The
 * MCP dialogs and the remove confirmation live here, so every view opens the
 * same ones.
 */
export default function PluginsPage({
  view,
  serverId,
  skillId,
  skillSource,
  onOpenServer,
  onOpenSkill,
  onOpenBuilder,
  onBack,
  userId,
  skills,
  agents,
  assignments,
}: {
  /** The skill builder, or none. */
  view: SkillsSubView;
  /** The MCP server page open, if any. */
  serverId: string | null;
  /** The skill page open, if any, and the catalogue source of one not added. */
  skillId: string | null;
  skillSource: string | null;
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
  const serverModel = serverId && mcp.data ? serverPageModel(serverId, servers, mcp.data.catalogue) : null;
  const connectorPage = Boolean(serverModel?.entry && isConnectorEntry(serverModel.entry));
  const innerName = serverId ? (serverModel?.name ?? serverId) : (skillPage.model?.name ?? skillId ?? "");
  const counts = useMemo(
    () => filterCounts({ kind, catalogue: mcp.data?.catalogue ?? [], servers, mySkills: skills.mySkills, query, filter }),
    [kind, mcp.data, servers, skills.mySkills, query, filter],
  );

  // Another kind, or another part of it, is another list: it starts from its top.
  const viewportRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (viewportRef.current) viewportRef.current.scrollTop = 0;
  }, [kind, filter.show]);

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
    lastDialog && lastDialog.kind !== "key" && lastDialog.kind !== "connect" ? lastDialog : NO_DIALOG;
  const keyDialog = lastDialog?.kind === "key" ? lastDialog : null;
  const connectDialog = lastDialog?.kind === "connect" ? lastDialog : null;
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
    inner === "server" ? `server-${serverId}` : inner === "skill" ? `skill-${skillSource}/${skillId}` : (inner ?? "list");
  const fade = {
    initial: reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6 },
    animate: { opacity: 1, y: 0, transition: { duration: 0.22, ease: "easeOut" as const } },
    exit: { opacity: 0, transition: { duration: 0.12, ease: "easeIn" as const } },
  };

  return (
    <div className="flex h-full flex-col bg-background">
      <header className={cn("relative flex-shrink-0 px-4 pt-4 sm:px-6 sm:pt-8", !inner && "pb-2 sm:pb-4")}>
        <div className={`mx-auto flex min-h-11 w-full max-w-5xl items-center gap-2 sm:min-h-9 sm:gap-3 ${inner ? "border-b border-border/60 pb-3" : ""}`}>
          {/* On mobile the sidebar is an overlay sheet and this page covers
              ChatHeader's own trigger, so the page carries its own. */}
          <SidebarTrigger
            aria-label={t("page.toggleSidebar")}
            className="-ml-1.5 inline-flex h-10 w-10 flex-shrink-0 rounded-xl bg-transparent text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground active:bg-[hsl(var(--hover-surface-strong))] focus-visible:ring-2 focus-visible:ring-ring md:hidden [&_svg]:size-5"
          />
          {inner ? (
            <PluginsBreadcrumb
              from={inner === "builder" ? null : t(serverId ? (connectorPage ? "kinds.connector" : "kinds.mcp") : "kinds.skill")}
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
              <FilterControl filter={filter} onChange={setFilter} counts={counts} needs={kind !== "connector"} compact={compact} />
              <AddMenu onNewServer={() => pmcp.setDialog({ kind: "new" })} onNewSkill={() => openBuilder()} />
            </>
          )}
        </div>
        {!inner && compact && searchOpen ? (
          <div className="mx-auto mt-3 w-full max-w-5xl">
            <SearchField value={query} onChange={setQuery} autoFocus={!query} className="w-full" />
          </div>
        ) : null}
      </header>

      {/* A Radix scroll area, not a plain overflow div: the skill builder sizes
          itself to the room left in the nearest Radix viewport. */}
      <ScrollArea key={viewKey} viewportRef={viewportRef} className="min-h-0 flex-1">
        <div className="px-4 sm:px-6">
          <div className={cn("mx-auto w-full max-w-5xl pb-16", inner && "pt-6")}>
            {oauth.pending && !oauth.stepUpPending ? (
              <StepUpNotice onCancel={oauth.cancel} className="mb-5">
                {t("oauth.finishSigningIn", { name: oauth.pending.serverName })}
              </StepUpNotice>
            ) : null}
            {oauth.stepUpPending ? <StepUpNotice onCancel={oauth.cancel} className="mb-5" /> : null}
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={viewKey} {...fade}>
                {inner === "server" && serverModel && connectorPage ? (
                  <ConnectorPage model={serverModel} pmcp={pmcp} />
                ) : inner === "server" && serverId ? (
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
                ) : filter.show === "installed" ? (
                  <InstalledView
                    pmcp={pmcp}
                    compact={compact}
                    skills={skills}
                    onOpenServer={onOpenServer}
                    onOpenSkill={(name) => onOpenSkill(name)}
                    onNewSkill={() => openBuilder()}
                  />
                ) : (
                  <BrowseView
                    pmcp={pmcp}
                    compact={compact}
                    mySkills={skills.mySkills}
                    onAddSkill={skills.onAddRemoteSkillToPool}
                    onOpenServer={onOpenServer}
                    onOpenSkill={(skill) =>
                      skills.mySkills.some((mine) => mine.name === skill.skillId)
                        ? onOpenSkill(skill.skillId)
                        : onOpenSkill(skill.skillId, skill.sourceId)
                    }
                    onOpenMySkill={(name) => onOpenSkill(name)}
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
        open={pmcp.dialog !== null && pmcp.dialog.kind !== "key" && pmcp.dialog.kind !== "connect"}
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

      {connectDialog ? (
        <ConnectDialog
          open={pmcp.dialog?.kind === "connect"}
          onOpenChange={closeDialog}
          compact={compact}
          entry={connectDialog.entry}
          onContinue={(access) => pmcp.connectEntry(connectDialog.entry, access)}
        />
      ) : null}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : pmcp.setRemoving(null))}
        title={
          removing
            ? t(isConnector(removing) ? "connectors.disconnectTitle" : "remove.titleNamed", { name: removing.name })
            : t("remove.title")
        }
        confirmLabel={removing && isConnector(removing) ? t("connectors.disconnect") : t("common:actions.remove")}
        description={
          <>
            {removing && isConnector(removing) ? t("connectors.disconnectBody", { name: removing.name }) : t("remove.body")}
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
