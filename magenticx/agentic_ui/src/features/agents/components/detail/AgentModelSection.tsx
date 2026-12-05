import { AlertCircle, KeySquare, Loader2, RotateCw } from "lucide-react";

import { ModelPicker } from "@/shared/ui/model-picker";
import { ProviderLogo } from "@/shared/ui/provider-logo";
import { StatusChip } from "@/shared/ui/status-chip";
import { SoftPanel } from "@/shared/ui/surfaces";
import { PROVIDERS_TAB, requestOpenSettings } from "@/shared/lib/consts";
import { agentModelStatus, modelName, slotStatus } from "@/shared/lib/providers";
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
 * picked from your active providers, with "Use one model for all" and "Back
 * to default". Every agent has it, platform ones included, and the choice is
 * yours only. An agent that cannot run says so first: a platform agent still
 * on a default whose provider is off asks you to choose a model (no
 * substitute is picked for you); otherwise it names the provider it needs.
 */
export function AgentModelSection({
  agentName,
  platform,
  slots,
}: {
  agentName: string;
  platform: boolean;
  slots: ModelSlots;
}) {
  const { choice, groups, providers } = slots;
  const status = agentModelStatus(choice, providers, { platform });
  const anyOverride = choice?.slots.some((slot) => slot.spec !== null) ?? false;
  const busy = slots.saving !== null;

  return (
    <section aria-labelledby="agent-model-heading" className="space-y-3" id="agent-model">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 px-1">
        <div className="min-w-0">
          <h3 id="agent-model-heading" className="text-sm font-semibold text-foreground">
            Model
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Runs on your own providers. Your choice applies to you only.
          </p>
        </div>
        {choice && choice.slots.length > 1 ? (
          <div className="flex items-center gap-2">
            {anyOverride ? (
              <TextAction label="All back to default" onClick={() => void slots.setAll(null)} disabled={busy} />
            ) : null}
            <ModelPicker
              variant="field"
              aria-label="Use one model for every slot"
              placeholder="Use one model for all"
              value=""
              groups={groups}
              providers={providers}
              loading={slots.modelsLoading}
              disabled={busy}
              onChange={(spec) => {
                if (spec) void slots.setAll(spec);
              }}
              className="min-h-9 w-56 rounded-full py-1 text-[13px]"
            />
          </div>
        ) : null}
      </div>

      {status ? (
        <SoftPanel className="flex items-start gap-3 border border-destructive/30 bg-destructive/[0.06] px-4 py-3">
          {status.provider ? (
            <ProviderLogo providerId={status.provider} size="sm" className="mt-0.5" />
          ) : (
            <AlertCircle size={16} className="mt-0.5 shrink-0 text-destructive" aria-hidden />
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-foreground">{status.label}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {status.reason === "choose_model"
                  ? `${agentName}'s default model needs a provider you have not turned on. Pick one of your models below, or turn its provider on.`
                  : `${agentName} cannot run until its provider is on or you pick another model below.`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => requestOpenSettings(PROVIDERS_TAB)}
              className="relative -ml-3 inline-flex shrink-0 items-center gap-1.5 self-start rounded-full px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/10 focus-ring after:absolute after:-inset-y-1.5 after:inset-x-0 after:content-[''] sm:ml-0 sm:self-center"
            >
              <KeySquare className="h-3.5 w-3.5" aria-hidden /> Providers
            </button>
          </div>
        </SoftPanel>
      ) : null}

      {slots.loading ? (
        <SoftPanel className="flex items-center gap-2 px-5 py-4 text-sm text-muted-foreground" >
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading the model…
        </SoftPanel>
      ) : slots.error ? (
        <SoftPanel className="flex flex-wrap items-center gap-3 px-5 py-4">
          <p className="flex-1 text-sm text-muted-foreground">{slots.error}</p>
          <button
            type="button"
            onClick={slots.retry}
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/10 focus-ring"
          >
            <RotateCw className="h-3.5 w-3.5" aria-hidden /> Try again
          </button>
        </SoftPanel>
      ) : choice ? (
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          {choice.slots.map((slot) => {
            const chip = slotStatus(slot, providers);
            const defaultName = slot.defaultSpec ? modelName(groups, slot.defaultSpec) : "None";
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
                      {slot.spec === null ? "Default model" : `Default: ${defaultName}`}
                    </span>
                    {slot.spec !== null ? (
                      // In the label's column, so every row's picker keeps one width.
                      <TextAction
                        label="Back to default"
                        onClick={() => void slots.setSlot(slot.slot, null)}
                        disabled={busy}
                      />
                    ) : null}
                  </div>
                </div>
                <ModelPicker
                  aria-label={`Model for ${slot.label || slot.slot}`}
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
