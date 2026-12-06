import { useState } from "react";
import { ChevronRight, NotebookPen, Sparkles } from "lucide-react";

import {
  VoiceSelector,
  VoiceSelectorContent,
  VoiceSelectorEmpty,
  VoiceSelectorGroup,
  VoiceSelectorInput,
  VoiceSelectorItem,
  VoiceSelectorList,
  VoiceSelectorTrigger,
} from "@/shared/ui/ai-elements/voice-selector";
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
 * PersonalizationTab — how agents adapt to the user, mirroring ChatGPT's
 * "Personalization" section: the memory switches and the search model that
 * "Reference chat history" runs on, and the style controls — custom
 * instructions (opened in its own dialog, owned by ProfilePanel) and the base
 * personality preset. Theme moved to General and the voice picker to Voice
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
  const searchPastConvs = userPreferences?.searchPastConvs === true;
  const useMemory = userPreferences?.useMemory !== false;
  const personality = normalizePersonality(userPreferences?.personality);
  const selectedPreset =
    PERSONALITY_PRESETS.find((preset) => preset.id === personality) ?? PERSONALITY_PRESETS[0];
  const [personalitySelectorOpen, setPersonalitySelectorOpen] = useState(false);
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
      <InfoCard
        eyebrow="Style"
        title="Instructions & personality"
        description="Shape how agents write to you — your standing instructions plus a base personality."
      >
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          <button
            type="button"
            data-tour="settings-instructions"
            onClick={onOpenCustomInstructions}
            className="group flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60"
          >
            <div className="flex min-w-0 items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <NotebookPen size={16} aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground">Custom instructions</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Tell agents about yourself and how you want them to respond, applied to every
                  conversation.
                </p>
              </div>
            </div>
            <span className="flex shrink-0 items-center gap-2">
              <span
                className={
                  customInstructionsOn
                    ? "rounded-full bg-primary/15 px-2.5 py-0.5 text-[11px] font-semibold text-primary"
                    : "rounded-full bg-background/60 px-2.5 py-0.5 text-[11px] font-semibold text-muted-foreground"
                }
              >
                {customInstructionsOn ? "On" : "Off"}
              </span>
              <ChevronRight
                size={16}
                aria-hidden
                className="text-muted-foreground transition-transform group-hover:translate-x-0.5"
              />
            </span>
          </button>
          <div data-tour="settings-personality" className="px-5 py-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground">Personality</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  The base voice agents respond with — Default keeps each agent's own.
                </p>
              </div>
              {/* Personality picker mirrors the voice + language pickers:
                                a trigger showing the current preset + a searchable command
                                dialog, instead of a plain dropdown. */}
              <VoiceSelector
                value={personality}
                open={personalitySelectorOpen}
                onOpenChange={setPersonalitySelectorOpen}
              >
                <VoiceSelectorTrigger asChild>
                  <button
                    type="button"
                    aria-label="Personality"
                    disabled={preferencesSaving}
                    className={cn(
                      "flex h-11 w-full items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/60 px-3 text-left text-sm transition-colors hover:bg-background/80 focus-ring disabled:cursor-not-allowed disabled:opacity-60 sm:w-56",
                      personalitySelectorOpen && "bg-background/80",
                    )}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-foreground">
                        {selectedPreset.label}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {selectedPreset.description}
                      </span>
                    </span>
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                      <Sparkles size={13} />
                    </span>
                  </button>
                </VoiceSelectorTrigger>
                <VoiceSelectorContent
                  title="Personality"
                  className={`${PREMIUM_MENU_CLASS} z-[90] max-w-md overflow-hidden rounded-2xl border border-border/70 bg-popover p-0 text-foreground shadow-2xl`}
                >
                  <VoiceSelectorInput placeholder="Search personalities..." />
                  <VoiceSelectorList className="max-h-[22rem]">
                    <VoiceSelectorEmpty>No personality found.</VoiceSelectorEmpty>
                    <VoiceSelectorGroup heading="Personalities">
                      {PERSONALITY_PRESETS.map((preset) => {
                        const isSelected = preset.id === personality;

                        return (
                          <VoiceSelectorItem
                            key={preset.id}
                            value={`${preset.label} ${preset.description}`}
                            onSelect={() => {
                              setPersonalitySelectorOpen(false);
                              onSelectPersonality?.(normalizePersonality(preset.id));
                            }}
                            className={cn(
                              "items-center gap-3 rounded-xl px-3 py-3",
                              isSelected && "bg-primary/10",
                            )}
                          >
                            <span
                              className={cn(
                                "flex size-7 shrink-0 items-center justify-center rounded-lg border",
                                isSelected
                                  ? "border-primary/40 bg-primary/15 text-primary"
                                  : "border-border/60 bg-muted/40 text-muted-foreground",
                              )}
                            >
                              <Sparkles className="h-3.5 w-3.5" />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-left font-medium text-foreground">
                                {preset.label}
                              </span>
                              <span className="block truncate text-left text-xs text-muted-foreground">
                                {preset.description}
                              </span>
                            </span>
                          </VoiceSelectorItem>
                        );
                      })}
                    </VoiceSelectorGroup>
                  </VoiceSelectorList>
                </VoiceSelectorContent>
              </VoiceSelector>
            </div>
          </div>
        </SoftPanel>
      </InfoCard>

      <InfoCard
        eyebrow="Memory"
        title="Memory"
        description="Control what agents remember about you and how they use your history."
      >
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          <PrefToggleRow
            title="Agent memory"
            tour="settings-memory"
            description="Let deep agents keep and use persistent memory about you across conversations. Turn off to run agents without their stored memory."
            checked={useMemory}
            disabled={preferencesSaving}
            onToggle={onToggleUseMemory}
          />
          <PrefToggleRow
            title="Reference chat history"
            description="Let deep agents semantically search your earlier conversations to recall and reference relevant past messages."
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
            error={embedding.query.isError && !embedding.choice ? "The search model could not be loaded." : null}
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
