import { Loader2, RotateCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ModelPicker } from "@/shared/ui/model-picker";
import { StatusChip } from "@/shared/ui/status-chip";
import { SoftPanel } from "@/shared/ui/surfaces";
import { modelName, slotStatus } from "@/shared/lib/providers";
import { cn } from "@/shared/lib/utils";
import type { useAgentModelSlots } from "@/features/agents/hooks/useAgentModelSlots";

type ModelSlots = ReturnType<typeof useAgentModelSlots>;

/** A small text action with an invisible 44px hit area (phone density stays). */
function TextAction({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="relative shrink-0 rounded-full px-2 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/10 focus-ring after:absolute after:-inset-x-1 after:-inset-y-2.5 after:content-[''] disabled:cursor-not-allowed disabled:opacity-50"
    >
      {label}
    </button>
  );
}

/**
 * The agent page's Model section (plan 47 §3.5): which model each slot of the
 * agent runs on for you — the main agent, each sub-agent, the summarizer —
 * picked from your active providers, with "All back to default". Every agent
 * has it, platform ones included, and the choice is yours only. A slot whose
 * provider is off says so on its own row (its status chip); there is no
 * separate banner above the list.
 */
export function AgentModelSection({ slots }: { slots: ModelSlots }) {
  const { t } = useTranslation(["agents", "common"]);
  const { choice, groups, providers } = slots;
  const anyOverride = choice?.slots.some((slot) => slot.spec !== null) ?? false;
  const busy = slots.saving !== null;

  return (
    <section aria-labelledby="agent-model-heading" className="space-y-3" id="agent-model">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 px-1">
        <div className="min-w-0">
          <h3 id="agent-model-heading" className="text-sm font-semibold text-foreground">
            {t("model.title")}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t("model.subtitle")}
          </p>
        </div>
        {choice && choice.slots.length > 1 ? (
          <div className="flex items-center gap-2">
            {anyOverride ? (
              <TextAction label={t("model.allBackToDefault")} onClick={() => void slots.setAll(null)} disabled={busy} />
            ) : null}
          </div>
        ) : null}
      </div>


      {slots.loading ? (
        <SoftPanel className="flex items-center gap-2 px-5 py-4 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {t("model.loading")}
        </SoftPanel>
      ) : slots.error ? (
        <SoftPanel className="flex flex-wrap items-center gap-3 px-5 py-4">
          <p className="flex-1 text-sm text-muted-foreground">{slots.error}</p>
          <button
            type="button"
            onClick={slots.retry}
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/10 focus-ring"
          >
            <RotateCw className="h-3.5 w-3.5" aria-hidden /> {t("common:actions.retry")}
          </button>
        </SoftPanel>
      ) : choice ? (
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          {choice.slots.map((slot) => {
            const chip = slotStatus(slot, providers);
            const defaultName = slot.defaultSpec ? modelName(groups, slot.defaultSpec) : t("model.none");
            const saving = slots.saving === slot.slot || slots.saving === "*";
            return (
              <div
                key={slot.slot}
                className="grid gap-2 px-5 py-3.5 max-[420px]:px-4 sm:grid-cols-[minmax(0,1fr),minmax(0,18rem)] sm:items-center sm:gap-4"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <p className="text-sm font-medium text-foreground">{slot.label || slot.slot}</p>
                    {chip ? <StatusChip tone="destructive" label={chip.label} providerId={chip.provider} /> : null}
                  </div>
                  <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
                    <span className="truncate">
                      {slot.spec === null ? t("model.defaultModel") : t("model.defaultNamed", { name: defaultName })}
                    </span>
                    {slot.spec !== null ? (
                      // In the label's column, so every row's picker keeps one width.
                      <TextAction
                        label={t("model.backToDefault")}
                        onClick={() => void slots.setSlot(slot.slot, null)}
                        disabled={busy}
                      />
                    ) : null}
                  </div>
                </div>
                <ModelPicker
                  aria-label={t("model.pickerLabel", { slot: slot.label || slot.slot })}
                  value={slot.spec ?? ""}
                  defaultLabel={defaultName}
                  defaultSpec={slot.defaultSpec}
                  groups={groups}
                  providers={providers}
                  loading={slots.modelsLoading}
                  disabled={busy}
                  onChange={(spec) => void slots.setSlot(slot.slot, spec || null)}
                  className={cn(saving && "opacity-70")}
                />
              </div>
            );
          })}
        </SoftPanel>
      ) : null}
    </section>
  );
}
