import { useEffect, useMemo, useState, type ComponentType } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type { ParseKeys } from "i18next";
import { ArrowLeft, Bell, HardDrive, Shield, type LucideProps } from "lucide-react";
import { useTranslation } from "react-i18next";

import { PanelHeaderContext, type PanelHeader } from "@/features/settings/panel-header-context";
import { ScrollArea } from "@/shared/ui/scroll-area";
import { PremiumModalShell } from "@/shared/ui/premium-modal-shell";
import { usePanelMotion } from "@/shared/lib/motion/panels";
import { normalizeCustomInstructions } from "@/shared/lib/utils";
import {
  PROVIDERS_TAB,
  type PersonalityId,
  type RealtimeVoice,
} from "@/shared/lib/consts";
import {
  Agent,
  ConversationShareListItem,
  ConversationSummary,
  CustomInstructions,
  UserPreferences,
  UserProfile,
} from "@/shared/lib/types";
import ProfileSidebar from "./profile_parts/ProfileSidebar";
import { resolveSettingsTab } from "@/features/settings/lib/settingsTabs";
import AccountTab from "./profile_parts/AccountTab";
import GeneralTab from "./profile_parts/GeneralTab";
import PersonalizationTab from "./profile_parts/PersonalizationTab";
import VoiceTab from "./profile_parts/VoiceTab";
import ResearchTab from "./profile_parts/ResearchTab";
import SecurityTab from "./profile_parts/SecurityTab";
import ProvidersTab from "./profile_parts/ProvidersTab";
import DataControlsTab from "./profile_parts/DataControlsTab";
import UsageTab from "./profile_parts/UsageTab";
import { PanelHeaderAction } from "./PanelHeaderAction";
import ComingSoon from "@/shared/ui/coming-soon";
import CustomInstructionsDialog from "./profile_parts/CustomInstructionsDialog";
import { useUsageSummary } from "@/features/settings/hooks/useUsageSummary";

type SettingsKey = ParseKeys<"settings">;

/** Header copy per section — title + one-line description under it ("settings" keys). */
const SECTION_META: Record<string, { eyebrow?: SettingsKey; titleKey: SettingsKey; descriptionKey: SettingsKey }> = {
  general: { titleKey: "sections.general.title", descriptionKey: "sections.general.description" },
  notifications: { titleKey: "sections.notifications.title", descriptionKey: "sections.notifications.description" },
  personalization: { titleKey: "sections.personalization.title", descriptionKey: "sections.personalization.description" },
  voice: { titleKey: "sections.voice.title", descriptionKey: "sections.voice.description" },
  research: { titleKey: "sections.research.title", descriptionKey: "sections.research.description" },
  usage: { titleKey: "sections.usage.title", descriptionKey: "sections.usage.description" },
  "data-controls": { titleKey: "sections.dataControls.title", descriptionKey: "sections.dataControls.description" },
  storage: { titleKey: "sections.storage.title", descriptionKey: "sections.storage.description" },
  safety: { titleKey: "sections.safety.title", descriptionKey: "sections.safety.description" },
  security: { titleKey: "sections.security.title", descriptionKey: "sections.security.description" },
  providers: { titleKey: "sections.providers.title", descriptionKey: "sections.providers.description" },
  account: { titleKey: "sections.account.title", descriptionKey: "sections.account.description" },
};

/** Sections mirrored from the ChatGPT taxonomy that are not implemented yet. */
const STUB_SECTIONS: Record<
  string,
  { icon: ComponentType<LucideProps>; titleKey: SettingsKey; descriptionKey: SettingsKey; notes?: SettingsKey[] }
> = {
  notifications: {
    icon: Bell,
    titleKey: "sections.notifications.title",
    descriptionKey: "stubs.notifications.description",
    notes: ["stubs.notifications.note"],
  },
  storage: {
    icon: HardDrive,
    titleKey: "sections.storage.title",
    descriptionKey: "stubs.storage.description",
  },
  safety: {
    icon: Shield,
    titleKey: "sections.safety.title",
    descriptionKey: "stubs.safety.description",
  },
};

type ProfilePanelProps = {
  open: boolean;
  onClose: () => void;
  activeTab: string;
  setActiveTab: (tabId: string) => void;
  onLogout: () => void;
  user: UserProfile | null;
  // Skills and MCP servers left Settings for the Plugins page (plan 39).
  /** The catalog's agents, for the Usage tab's per-agent pages. */
  agents?: Agent[];
  /** Usage's "Manage in Agents": closes Settings and opens the Agents section. */
  onManageAgents?: () => void;
  userPreferences: UserPreferences;
  archivedConversations: ConversationSummary[];
  archivedConversationsLoading?: boolean;
  archivedConversationsHasMore?: boolean;
  onLoadMoreArchivedConversations?: () => void;
  onSelectArchivedConversation?: (conversation: ConversationSummary) => void;
  onUnarchiveConversation?: (conversation: ConversationSummary) => void;
  sharedConversations?: ConversationShareListItem[];
  sharedConversationsLoading?: boolean;
  sharedConversationsHasMore?: boolean;
  onLoadMoreSharedConversations?: () => void;
  onSelectSharedConversation?: (share: ConversationShareListItem) => void;
  onRevokeSharedConversation?: (share: ConversationShareListItem) => void;
  onToggleSuggestionsEnabled?: () => void;
  onToggleMessageTokenUsage?: () => void;
  onToggleSearchPastConvs?: () => void;
  onToggleUseMemory?: () => void;
  onToggleImproveModel?: () => void;
  onSelectPersonality?: (personality: PersonalityId) => void;
  /** Persists the custom-instructions document; resolves true on success. */
  onSaveCustomInstructions?: (value: CustomInstructions) => Promise<boolean>;
  onSelectVoiceModeVoice?: (voice: RealtimeVoice) => void;
  preferencesSaving?: boolean;
  // Usage tab — the conversation open in the chat (null when none), for the
  // Overview's shortcut straight to its analysis; the data is fetched there.
  conversationId?: string | null;
  conversationTitle?: string | null;
};

export default function ProfilePanel({
  open,
  onClose,
  activeTab,
  setActiveTab,
  onLogout,
  user,
  onManageAgents,
  agents,
  userPreferences,
  archivedConversations,
  archivedConversationsLoading = false,
  archivedConversationsHasMore = false,
  onLoadMoreArchivedConversations,
  onSelectArchivedConversation,
  onUnarchiveConversation,
  sharedConversations = [],
  sharedConversationsLoading = false,
  sharedConversationsHasMore = false,
  onLoadMoreSharedConversations,
  onSelectSharedConversation,
  onRevokeSharedConversation,
  onToggleSuggestionsEnabled,
  onToggleMessageTokenUsage,
  onToggleSearchPastConvs,
  onToggleUseMemory,
  onToggleImproveModel,
  onSelectPersonality,
  onSaveCustomInstructions,
  onSelectVoiceModeVoice,
  preferencesSaving = false,
  conversationId = null,
  conversationTitle = null,
}: ProfilePanelProps) {
  const { swap } = usePanelMotion();
  // The custom-instructions editor is owned here (not by the tab) so it can
  // render as a SIBLING of the settings shell — PremiumModalShell doesn't
  // portal, and nesting one shell inside another traps the overlay in the
  // panel's stacking/animation context.
  const { t } = useTranslation("settings");
  const [showCustomInstructions, setShowCustomInstructions] = useState(false);

  // Closing the whole panel (Esc, backdrop, X) must also drop the editor —
  // otherwise it would still be flagged open the next time the panel mounts.
  useEffect(() => {
    if (!open) setShowCustomInstructions(false);
  }, [open]);
  // A stored or linked tab id that is no longer a section (renamed, or Agents,
  // which left Settings) opens the section it became, or General.
  const normalizedActiveTab = resolveSettingsTab(activeTab);

  // Workspace usage rollup — fetched lazily the first time the Usage tab is
  // opened, cached (with a short TTL) across tab switches and panel closes.
  const usage = useUsageSummary(user?.id ?? null, open && normalizedActiveTab === "usage");

  // Fall back to the General section if a nav item ever lacks a meta entry,
  // so a missing key degrades gracefully instead of crashing the panel.
  const activeSection = SECTION_META[normalizedActiveTab] ?? SECTION_META.general;
  // A tab on an inner page publishes its own header; otherwise the section's
  // static metadata stands. One header either way — never two stacked.
  const [panelHeader, setPanelHeader] = useState<PanelHeader | null>(null);
  const panelHeaderStore = useMemo(() => ({ setHeader: setPanelHeader }), []);
  const sectionTitle = t(activeSection.titleKey);
  const headerTitle = panelHeader?.title ?? sectionTitle;
  const headerDescription = panelHeader ? panelHeader.description : t(activeSection.descriptionKey);
  const headerEyebrow = panelHeader
    ? panelHeader.eyebrow
    : activeSection.eyebrow
      ? t(activeSection.eyebrow)
      : undefined;
  // Bound once so the compiler can narrow it — `Boolean(x) && x.trim()` reads
  // fine but does not tell TypeScript that `x` is defined in the second operand.
  // Suppress an eyebrow that only restates the title — it reads as a stutter.
  const showHeaderEyebrow =
    Boolean(headerEyebrow?.trim()) &&
    headerEyebrow!.trim().toLowerCase() !== headerTitle.trim().toLowerCase();

  const stub = STUB_SECTIONS[normalizedActiveTab];

  // No early return when closed: the shell plays its exit with the last content.

  return (
    <>
      <PremiumModalShell
        open={open}
        onClose={onClose}
        closeLabel={t("panel.close")}
        className="max-w-[min(72rem,calc(100vw-2rem))]"
      >
        <div className="flex h-[min(54rem,90dvh)] w-full min-w-0 max-[639px]:flex-col">
          <ProfileSidebar normalizedActiveTab={normalizedActiveTab} setActiveTab={setActiveTab} />

          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="border-b border-white/10 px-6 py-5 pr-16 sm:px-8 sm:pr-16 max-[639px]:px-4 max-[639px]:py-3 max-[639px]:pr-12">
              {showHeaderEyebrow ? (
                <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-white/45 max-[639px]:text-[10px] max-[639px]:tracking-[0.16em]">
                  {headerEyebrow}
                </p>
              ) : null}
              <div className="mt-1 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between max-[639px]:gap-2">
                {/* Keyed by the page, not just the tab, so stepping into an
                    inner screen re-runs the entrance the same way a tab switch
                    does — the header is the only thing that changes, so it has
                    to read as a change.

                    Wrapped in AnimatePresence because without it the outgoing
                    title is unmounted the instant the key changes: the old text
                    vanishes, then the new one fades in. `mode="wait"` gives it a
                    real exit, so one title hands over to the next. */}
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={`${normalizedActiveTab}:${headerTitle}`}
                    {...swap}
                    className="min-w-0 space-y-1"
                  >
                    {panelHeader?.onBack ? (
                      <button
                        type="button"
                        onClick={panelHeader.onBack}
                        className="-ml-1.5 inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs font-medium text-white/50 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
                      >
                        <ArrowLeft size={13} aria-hidden />
                        {panelHeader.backLabel ?? sectionTitle}
                      </button>
                    ) : null}
                    <h2 className="text-2xl font-semibold leading-tight tracking-tight text-white md:text-[2rem] max-[639px]:text-xl">
                      {headerTitle}
                    </h2>
                    {headerDescription ? (
                      <p className="max-w-2xl text-sm text-white/55 max-[639px]:text-xs">
                        {headerDescription}
                      </p>
                    ) : null}
                  </motion.div>
                </AnimatePresence>

                {panelHeader?.action ? <PanelHeaderAction action={panelHeader.action} /> : null}
              </div>
            </div>

            <PanelHeaderContext.Provider value={panelHeaderStore}>
              <ScrollArea className="h-full w-full">
                {/* Animated section swap: outgoing content fades down-out,
                                    incoming rises in (mode="wait" keeps them sequential). */}
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={normalizedActiveTab}
                    {...swap}
                    className="space-y-6 px-4 py-6 sm:px-8"
                  >
                    {normalizedActiveTab === "general" ? (
                      <GeneralTab
                        userPreferences={userPreferences}
                        preferencesSaving={preferencesSaving}
                        onToggleSuggestionsEnabled={onToggleSuggestionsEnabled}
                        onToggleMessageTokenUsage={onToggleMessageTokenUsage}
                      />
                    ) : null}

                    {normalizedActiveTab === "personalization" ? (
                      <PersonalizationTab
                        userPreferences={userPreferences}
                        userId={user?.id ?? null}
                        onOpenProviders={() => setActiveTab(PROVIDERS_TAB)}
                        preferencesSaving={preferencesSaving}
                        onToggleSearchPastConvs={onToggleSearchPastConvs}
                        onToggleUseMemory={onToggleUseMemory}
                        onOpenCustomInstructions={() => setShowCustomInstructions(true)}
                        onSelectPersonality={onSelectPersonality}
                      />
                    ) : null}

                    {normalizedActiveTab === "voice" ? (
                      <VoiceTab
                        user={user}
                        userPreferences={userPreferences}
                        preferencesSaving={preferencesSaving}
                        onSelectVoiceModeVoice={onSelectVoiceModeVoice}
                      />
                    ) : null}

                    {normalizedActiveTab === "research" ? <ResearchTab userId={user?.id ?? null} /> : null}

                    {normalizedActiveTab === "security" ? (
                      <SecurityTab
                        onLogout={onLogout}
                        userId={user?.id ?? null}
                        signedInAt={user?.lastLoginAt ?? null}
                      />
                    ) : null}

                    {normalizedActiveTab === "providers" ? (
                      <ProvidersTab userId={user?.id ?? null} />
                    ) : null}

                    {normalizedActiveTab === "account" ? (
                      <AccountTab user={user} userPreferences={userPreferences} />
                    ) : null}

                    {normalizedActiveTab === "data-controls" ? (
                      <DataControlsTab
                        archivedConversations={archivedConversations}
                        archivedConversationsLoading={archivedConversationsLoading}
                        archivedConversationsHasMore={archivedConversationsHasMore}
                        onLoadMoreArchivedConversations={onLoadMoreArchivedConversations}
                        onSelectArchivedConversation={onSelectArchivedConversation}
                        onUnarchiveConversation={onUnarchiveConversation}
                        sharedConversations={sharedConversations}
                        sharedConversationsLoading={sharedConversationsLoading}
                        sharedConversationsHasMore={sharedConversationsHasMore}
                        onLoadMoreSharedConversations={onLoadMoreSharedConversations}
                        onSelectSharedConversation={onSelectSharedConversation}
                        onRevokeSharedConversation={onRevokeSharedConversation}
                        improveModel={userPreferences?.improveModel === true}
                        onToggleImproveModel={onToggleImproveModel}
                        preferencesSaving={preferencesSaving}
                        userId={user?.id ?? null}
                      />
                    ) : null}

                    {normalizedActiveTab === "usage" ? (
                      <UsageTab
                        userId={user?.id ?? null}
                        summary={usage.summary}
                        loading={usage.loading}
                        error={usage.error}
                        onRefresh={usage.refresh}
                        openConversation={conversationId ? { id: conversationId, title: conversationTitle } : null}
                        agents={agents ?? []}
                        onClosePanel={onClose}
                        onManageAgents={onManageAgents ?? onClose}
                      />
                    ) : null}

                    {stub ? (
                      <ComingSoon
                        icon={stub.icon}
                        title={t(stub.titleKey)}
                        description={t(stub.descriptionKey)}
                        notes={stub.notes?.map((note) => t(note))}
                      />
                    ) : null}
                  </motion.div>
                </AnimatePresence>
              </ScrollArea>
            </PanelHeaderContext.Provider>
          </div>
        </div>
      </PremiumModalShell>
      <CustomInstructionsDialog
        open={showCustomInstructions}
        onClose={() => setShowCustomInstructions(false)}
        value={normalizeCustomInstructions(userPreferences?.customInstructions)}
        saving={preferencesSaving}
        onSave={onSaveCustomInstructions}
      />
    </>
  );
}
