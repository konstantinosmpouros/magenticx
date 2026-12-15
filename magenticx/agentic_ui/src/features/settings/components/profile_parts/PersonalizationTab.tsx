import { useState } from "react";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { PERSONALITY_PRESETS, type PersonalityId } from "@/shared/lib/consts";
import { cn, normalizeCustomInstructions, normalizePersonality } from "@/shared/lib/utils";
import type { UserPreferences } from "@/shared/lib/types";
import { PrefToggleRow } from "./shared";
import { InfoCard, SoftPanel } from "@/shared/ui/surfaces";
import { useProviderList } from "@/shared/hooks/useProviderData";
import { useEmbeddingModel } from "@/features/settings/hooks/useEmbeddingModel";
import {
  historyPausedLine,
  historySwitchBlock,
  searchModelLineText,
} from "@/features/settings/lib/searchModel";
import { SearchModelRow, SearchModelStatusLine } from "./SearchModelRow";
import { PREMIUM_MENU_CLASS } from "@/shared/ui/premium-modal-shell";

/**
 * PersonalizationTab — how agents talk to the user and what they remember,
 * kept minimal like Providers and General: Style (custom instructions, opened
 * in its own dialog owned by ProfilePanel, and the personality preset from one
 * button and its list) and Memory (the memory switches and the search model
 * that "Reference chat history" runs on). Theme moved to General and the voice picker to Voice
 * when the panel adopted the ChatGPT taxonomy. Each agent's own memories are
 * on its page (Agents → an agent → Memory).
 */
type PersonalizationTabProps = {
  userPreferences: UserPreferences;
  /** For the search model "Reference chat history" needs (plan 47 phase 4). */
  userId?: string | null;
  /** Switch Settings to Providers, where a provider that can embed is turned on. */
  onOpenProviders?: () => void;
  preferencesSaving?: boolean;
  onToggleSearchPastConvs?: () => void;
  onToggleUseMemory?: () => void;
  /** Open the custom-instructions editor dialog (rendered by ProfilePanel). */
  onOpenCustomInstructions?: () => void;
  onSelectPersonality?: (personality: PersonalityId) => void;
};

export default function PersonalizationTab({
  userPreferences,
  userId = null,
  onOpenProviders,
  preferencesSaving = false,
  onToggleSearchPastConvs,
  onToggleUseMemory,
  onOpenCustomInstructions,
  onSelectPersonality,
}: PersonalizationTabProps) {
  const { t } = useTranslation("settings");
  const searchPastConvs = userPreferences?.searchPastConvs === true;
  const useMemory = userPreferences?.useMemory !== false;
  const personality = normalizePersonality(userPreferences?.personality);
  const selectedPreset =
    PERSONALITY_PRESETS.find((preset) => preset.id === personality) ?? PERSONALITY_PRESETS[0];
  const [personalityOpen, setPersonalityOpen] = useState(false);
  const customInstructions = normalizeCustomInstructions(userPreferences?.customInstructions);
  const customInstructionsOn = customInstructions.enabled;
  // "Reference chat history" runs on the search model: it can be switched on
  // only once there is one, and says so while it is on but cannot search.
  const providerList = useProviderList(userId);
  const providers = providerList.data ?? [];
  const embedding = useEmbeddingModel(userId);
  const historyBlock = historySwitchBlock(embedding.choice, searchPastConvs);
  const historyLine = historyBlock ?? historyPausedLine(embedding.choice, searchPastConvs, providers);

  return (
    <div className="space-y-8">
      <InfoCard title={t("personalization.style")}>
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          <button
            type="button"
            data-tour="settings-instructions"
            onClick={onOpenCustomInstructions}
            className="group flex w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-[hsl(var(--hover-surface))] focus-visible:outline-none focus-visible:bg-[hsl(var(--hover-surface))] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60"
          >
            <span className="min-w-0">
              <span className="block text-[13.5px] font-medium text-foreground">{t("personalization.customInstructions")}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                {t("personalization.customInstructionsHint")}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-2">
              <span
                className={cn(
                  "rounded-full px-2 py-0.5 text-[11px] font-medium",
                  customInstructionsOn ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground",
                )}
              >
                {customInstructionsOn ? t("personalization.on") : t("personalization.off")}
              </span>
              <ChevronRight
                size={16}
                aria-hidden
                className="text-muted-foreground transition-transform group-hover:translate-x-0.5"
              />
            </span>
          </button>
          <div
            data-tour="settings-personality"
            className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
          >
            <span className="min-w-0">
              <span className="block text-[13.5px] font-medium text-foreground">{t("personalization.personality")}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">{t("personalization.personalityHint")}</span>
            </span>
            {/* One button with the preset in use; its list opens under it, each preset
                with its line and a tick on the one in use. */}
            <DropdownMenu open={personalityOpen} onOpenChange={setPersonalityOpen}>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={t("personalization.personalityLabel", {
                    name: t(`personalization.presets.${selectedPreset.id}.label`),
                  })}
                  disabled={preferencesSaving}
                  className="group flex h-9 shrink-0 items-center gap-2 rounded-xl border border-border/60 bg-background/40 px-3 text-left text-[13px] transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring disabled:cursor-not-allowed disabled:opacity-60 data-[state=open]:border-primary/70"
                >
                  <span className="font-medium text-foreground">
                    {t(`personalization.presets.${selectedPreset.id}.label`)}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">·{" "}
                    {t(`personalization.presets.${selectedPreset.id}.description`)}
                  </span>
                  <ChevronDown
                    aria-hidden
                    className="ml-1 size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=open]:rotate-180"
                  />
                </button>
              </DropdownMenuTrigger>
              {/* `dark` and above the panel: the Settings shell is dark in every
                  theme and sits over the page, and the menu portals out of it. */}
              <DropdownMenuContent align="end" className={`${PREMIUM_MENU_CLASS} z-[93] w-[17rem] p-1.5`}>
                {PERSONALITY_PRESETS.map((preset) => {
                  const isSelected = preset.id === personality;
                  return (
                    <DropdownMenuItem
                      key={preset.id}
                      role="menuitemradio"
                      aria-checked={isSelected}
                      onSelect={() => onSelectPersonality?.(normalizePersonality(preset.id))}
                      className="items-center justify-between gap-3 rounded-lg px-2.5 py-2"
                    >
                      <span className="min-w-0">
                        <span className="block text-[13px] font-medium text-foreground">
                          {t(`personalization.presets.${preset.id}.label`)}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {t(`personalization.presets.${preset.id}.description`)}
                        </span>
                      </span>
                      <Check
                        aria-hidden
                        className={cn("size-4 shrink-0 text-primary", isSelected ? "opacity-100" : "opacity-0")}
                      />
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </SoftPanel>
      </InfoCard>

      <InfoCard title={t("personalization.memory")}>
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          <PrefToggleRow
            title={t("personalization.agentMemory")}
            tour="settings-memory"
            description={t("personalization.agentMemoryHint")}
            checked={useMemory}
            disabled={preferencesSaving}
            onToggle={onToggleUseMemory}
          />
          <PrefToggleRow
            title={t("personalization.history")}
            description={t("personalization.historyHint")}
            checked={searchPastConvs}
            disabled={preferencesSaving}
            disabledReason={historyBlock ? searchModelLineText(historyBlock) : undefined}
            onToggle={onToggleSearchPastConvs}
            hint={
              historyLine ? (
                <SearchModelStatusLine line={historyLine} onOpenProviders={onOpenProviders} className="mt-2" />
              ) : null
            }
          />
          <SearchModelRow
            choice={embedding.choice}
            loading={embedding.query.isPending}
            error={embedding.query.isError && !embedding.choice ? t("personalization.searchModelLoadFailed") : null}
            onRetry={() => void embedding.query.refetch()}
            providers={providers}
            onChoose={embedding.choose}
            onOpenProviders={onOpenProviders}
          />
        </SoftPanel>
      </InfoCard>
    </div>
  );
}
