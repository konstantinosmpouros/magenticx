/**
 * The panel's Plan tab: the steps of the conversation's latest plan. The plans
 * of every question are in the full panel, opened in the middle of the page from the top right.
 */
import { useTranslation } from "react-i18next";
import { ListTodo } from "lucide-react";

import { formatStepDuration, planProgressLabel, type PlanAnswer } from "@/features/chat/lib/conversationPlans";
import { PlanIcon } from "@/shared/ui/plan-icon";
import { PlanStepList } from "../plan/PlanStepList";
import { BarButton, EmptyTab, PanelBar } from "./PanelParts";

export function PlanTab({ plan, onOpenPlan }: { plan: PlanAnswer | null; onOpenPlan: () => void }) {
  const { t } = useTranslation("chat");
  if (!plan) return <EmptyTab icon={ListTodo} title={t("planUi.noPlanYet")} text={t("panel.empty.plan")} />;
  const took = formatStepDuration(plan.steps.reduce((sum, step) => sum + (step.durationMs ?? 0), 0) || null);
  return (
    <>
      <PanelBar
        end={
          <BarButton icon={PlanIcon} onClick={onOpenPlan}>
            {t("panel.fullPlan")}
          </BarButton>
        }
      >
        {planProgressLabel(plan)}
        {took ? ` · ${took}` : null}
      </PanelBar>
      <PlanStepList steps={plan.steps} label={t("panel.tab.plan")} />
    </>
  );
}
