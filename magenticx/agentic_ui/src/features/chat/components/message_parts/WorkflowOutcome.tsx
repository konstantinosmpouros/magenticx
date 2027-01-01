/**
 * What came of a workflow's build, on its card: the head and the row once the
 * user was asked for their one approval, or the answer ended before it.
 *
 * - Approved: it is saved, and **On** with when it runs next; or saved and not on
 *   yet, with what only the user can enter. **Open workflow** is the one action,
 *   the assumptions the agent made a small link beside it.
 * - Not approved, or ended before the user was asked: the head alone says so, and
 *   that nothing was saved.
 * - Stopped or failed: how it ended, that nothing was saved, and Details.
 *
 * Nothing here saves, publishes or discards: the approval was all of it. The
 * card around it is `WorkflowCard`, the buttons are the work cards' own.
 */
import { PanelRight, Workflow as WorkflowIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { stepsLabel, type WorkflowCardStatus } from "@/features/chat/lib/workflowBuildView";
import { CommandCardButton } from "./command_card/CommandCard";
import { CommandCardActions, CommandCardHead, CommandCardIconButton } from "./command_card/CommandCardParts";
import { WorkflowStatusNotice } from "./WorkflowCard";

/** What is missing is said in this many sentences; the rest are counted, and the workflow's page has them all. */
const NEEDS_SHOWN = 3;

export function OutcomeHead({
  title,
  steps,
  status,
}: {
  title: string;
  steps: number;
  status: WorkflowCardStatus;
}) {
  const { t } = useTranslation("chat");
  const kind = t("wfCard.workflow");
  return (
    <CommandCardHead
      icon={WorkflowIcon}
      state="over"
      title={title}
      line={steps ? t("wfCard.caption", { kind, steps: stepsLabel(steps) }) : kind}
      notice={<WorkflowStatusNotice status={status} testId="workflow-outcome-status" />}
    />
  );
}

/** That nothing of the user's changed: no workflow was saved, or the one they have is as it was. */
function useNothingChanged(existing: boolean): string {
  const { t } = useTranslation("chat");
  return t(existing ? "workCard.staysAsWas" : "workCard.nothingSaved");
}

/** All that is said of a workflow that was not saved; one that was never asked about can still be looked into. */
export function UnsavedHead({
  title,
  reason,
  existing,
  onDetails,
}: {
  title: string;
  reason: "declined" | "unfinished";
  existing: boolean;
  onDetails?: () => void;
}) {
  const { t } = useTranslation("chat");
  const nothing = useNothingChanged(existing);
  return (
    <CommandCardHead
      icon={WorkflowIcon}
      state="over"
      title={title}
      line={`${t(`workCard.${reason}`)} ${nothing}`}
      lineTestId="workflow-outcome-status"
      action={onDetails ? <DetailsButton onDetails={onDetails} /> : null}
    />
  );
}

function DetailsButton({ onDetails }: { onDetails: () => void }) {
  const { t } = useTranslation("chat");
  return (
    <CommandCardIconButton
      icon={PanelRight}
      label={t("wfCard.details")}
      title={t("wfCard.details")}
      onClick={onDetails}
    />
  );
}

export function ApprovedActions({
  runs,
  needs,
  assumptions,
  onOpen,
  onDetails,
}: {
  /** When it runs next, or how it starts. */
  runs: string | null;
  /** What only the user can enter before it is on, a sentence each. */
  needs: readonly string[];
  /** How many things the agent assumed. */
  assumptions: number;
  /** Absent in a share. */
  onOpen?: () => void;
  onDetails: () => void;
}) {
  const { t } = useTranslation("chat");
  const more = needs.length - NEEDS_SHOWN;
  return (
    <CommandCardActions
      testId="workflow-card-footer"
      icons={<DetailsButton onDetails={onDetails} />}
      note={
        <>
          {needs.slice(0, NEEDS_SHOWN).map((need) => (
            <p key={need} className="text-foreground [overflow-wrap:anywhere]" data-testid="workflow-need">
              {need}
            </p>
          ))}
          {more > 0 ? <p>{t("workCard.moreNeeds", { count: more })}</p> : null}
          {runs ? <p>{runs}</p> : null}
          {assumptions ? (
            <button
              type="button"
              onClick={onDetails}
              className="touch-hit relative rounded font-medium text-primary hover:underline focus-ring"
            >
              {t("workCard.assumptions", { count: assumptions })}
            </button>
          ) : null}
        </>
      }
    >
      {onOpen ? <CommandCardButton onClick={onOpen}>{t("wfCard.openWorkflow")}</CommandCardButton> : null}
    </CommandCardActions>
  );
}

export function EndedActions({ existing, onDetails }: { existing: boolean; onDetails: () => void }) {
  return (
    <CommandCardActions
      testId="workflow-card-footer"
      note={useNothingChanged(existing)}
      icons={<DetailsButton onDetails={onDetails} />}
    />
  );
}
