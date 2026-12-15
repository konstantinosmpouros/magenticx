import { ShieldAlert, ShieldCheck } from "lucide-react";

import type { ApprovalMode } from "@/shared/lib/types";
import {
  APPROVAL_MODES,
  APPROVAL_MODE_HINTS,
  APPROVAL_MODE_LABELS,
} from "@/shared/lib/consts/approvalModes";
import { approvalModeRunsUnasked } from "@/features/workflows/lib/builder/agentStep";
import { ChoiceSelect } from "./Controls";
import { useTranslation } from "react-i18next";

/**
 * An agent step's approval mode (`approval_mode`, plan 50 R9): the chat's
 * four modes by their names, the picked one's rule under it, and — for a
 * mode that lets the agent change things unasked with no Approval step before
 * it — a warning (Publish warns the same). A paused call waits like an
 * Approval step: the run goes "waiting" until you answer in the run view.
 */
export function AgentApprovalField({
  id,
  value,
  onChange,
  guarded,
  invalid,
  describedBy,
}: {
  id: string;
  value: ApprovalMode;
  onChange: (mode: ApprovalMode) => void;
  /** An Approval step comes before this step. */
  guarded: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  const { t } = useTranslation("workflows");
  const unasked = approvalModeRunsUnasked(value) && !guarded;
  return (
    <div className="min-w-0 space-y-1.5">
      <ChoiceSelect
        id={id}
        value={value}
        options={APPROVAL_MODES.map((mode) => ({ value: mode, label: APPROVAL_MODE_LABELS[mode] }))}
        onChange={(next) => onChange(next as ApprovalMode)}
        invalid={invalid}
        describedBy={describedBy}
      />
      <p className="flex items-start gap-1.5 text-xs leading-5 text-muted-foreground" data-testid="agent-approval-hint">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-primary" aria-hidden />
        <span>{t("approvalField.hint", { mode: APPROVAL_MODE_HINTS[value] })}</span>
      </p>
      {unasked ? (
        <p className="flex items-start gap-1.5 text-xs leading-5 text-[hsl(var(--warning))]" role="note">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" aria-hidden />
          <span>{t("approvalField.unasked")}</span>
        </p>
      ) : null}
    </div>
  );
}
