import { Check } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { Group, PanelSection } from "@/shared/ui/panel";
import type { WorkflowNodeKindInfo } from "@/shared/lib/types";
import { kindMeta } from "@/shared/lib/workflowKinds";
import { MANUAL_TRIGGER_KIND } from "@/features/workflows/lib/builder/schedule";
import { useTranslation } from "react-i18next";
import type { WorkflowsKey } from "@/features/workflows/lib/i18n";

/**
 * Ways a workflow will start that the engine does not have yet (shown, not
 * offered) — each only while the catalogue does not list its kind: an older
 * server without "After a workflow" (plan 50 R9) still shows it as coming.
 */
const LATER: ReadonlyArray<{ id: string; kind: string; label: WorkflowsKey; blurb: WorkflowsKey }> = [
  {
    id: "workflow",
    kind: "trigger.workflow",
    label: "afterTriggerEditor.title",
    blurb: "starts.workflowBlurb",
  },
  {
    id: "webhook",
    kind: "trigger.webhook",
    label: "starts.webhook",
    blurb: "starts.webhookBlurb",
  },
];

const ROW =
  "flex w-full items-center gap-3 px-4 py-3 text-left transition-colors focus-ring [&+&]:border-t [&+&]:border-border/40";

/**
 * A trigger's Starts step: how the workflow starts, one of the catalogue's
 * trigger kinds (by hand, on a schedule, after another workflow). Picking another swaps the trigger's
 * kind in place (its connections stay). Starts the engine cannot do yet are
 * listed, disabled, so the choice reads complete without pretending.
 */
export function TriggerStarts({
  kind,
  catalog,
  onKind,
}: {
  kind: string;
  catalog: readonly WorkflowNodeKindInfo[];
  onKind: (kind: string) => void;
}) {
  const { t } = useTranslation("workflows");
  const triggers = catalog.filter((entry) => entry.isTrigger);
  return (
    <>
      <PanelSection label={t("wizard.step.starts")}>
        <Group>
          <div role="radiogroup" aria-label={t("wizard.step.starts")}>
            {triggers.map((entry) => {
              const on = entry.kind === kind;
              const Icon = kindMeta(entry.kind).icon;
              return (
                <button
                  key={entry.kind}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => {
                    if (!on) onKind(entry.kind);
                  }}
                  className={cn(ROW, "hover:bg-[hsl(var(--hover-surface))]")}
                >
                  <Icon className={cn("h-4 w-4 flex-shrink-0", on ? "text-primary" : "text-muted-foreground")} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-medium text-foreground">{entry.label}</span>
                    {entry.description ? (
                      <span className="mt-0.5 block text-xs text-muted-foreground">{entry.description}</span>
                    ) : null}
                  </span>
                  {on ? <Check className="h-4 w-4 flex-shrink-0 text-primary" aria-hidden /> : null}
                </button>
              );
            })}
            {LATER.filter((entry) => !triggers.some((trigger) => trigger.kind === entry.kind)).map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="radio"
                aria-checked={false}
                aria-disabled
                disabled
                className={cn(ROW, "cursor-not-allowed opacity-55")}
              >
                <span className="h-4 w-4 flex-shrink-0" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13.5px] font-medium text-foreground">{t(entry.label)}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">{t(entry.blurb)}</span>
                </span>
              </button>
            ))}
          </div>
        </Group>
      </PanelSection>
      {kind === MANUAL_TRIGGER_KIND ? (
        <p className="text-xs leading-5 text-muted-foreground">
          {t("starts.manualHint")}
        </p>
      ) : null}
    </>
  );
}
