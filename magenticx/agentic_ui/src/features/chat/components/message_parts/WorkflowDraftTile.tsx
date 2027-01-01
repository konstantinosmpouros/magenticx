/**
 * The draft of an answer from before the one approval (`WorkflowOutcome` has
 * what came after it), on the workflow's card (plan 50 R10): what fills its head
 * and its row once the build is done. The head: its name, "Workflow draft · 4
 * steps" and how it stands (the issues left to fix, Saved, Updating…). The row:
 * **Review draft** (the builder, with the "Draft from chat" banner), "Nothing
 * runs until you save it.", the assumptions the builder made (they open the
 * details), and a ⋯ menu with Build details and Discard (asks first; the draft,
 * its test runs and trigger are gone). Nothing runs until the user Saves and
 * Publishes in the builder.
 *
 * States on top of that: "Updating…" while a follow-up changes this draft
 * (nothing can be discarded), "Stopped early" when a hard limit ended the
 * build. Once the user saved it in the builder it is one of their workflows: it
 * reads "Saved" and its row opens the workflow (nothing to discard any more).
 *
 * A build that changed a workflow the user had **already** saved
 * (`draft.existing`: opened after their approval) made no new draft: the card
 * reads "Workflow", and its row says "Nothing runs until you publish it."
 * beside **Publish** (the same checks as the builder's; it publishes exactly
 * the draft read — its `draftRev` — so a newer change is refused, never
 * published unseen); Open workflow and **Discard changes** (asks first; the
 * draft goes back to the live version, nothing live changes) are in the menu —
 * never Discard, which would delete their workflow. Build details show what
 * changed. Once nothing is left to publish it is quiet: "Published" or "Changes
 * discarded".
 *
 * In a share the draft is not the reader's: nothing to open, save or discard,
 * so the row has only the assumptions and Build details, both read from the
 * answer itself.
 *
 * The menu, dialogs and buttons are the shared Radix-based ones.
 */
import { useTranslation } from "react-i18next";
import { useState } from "react";
import {
  ExternalLink,
  Loader2,
  MoreHorizontal,
  PanelRightOpen,
  RotateCcw,
  Trash2,
  Workflow as WorkflowIcon,
} from "lucide-react";

import type { WorkflowBuildDraft, WorkflowDraftTileState } from "@/shared/lib/types";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { stepsLabel } from "@/features/chat/lib/workflowBuildView";
import { CommandCardButton } from "./command_card/CommandCard";
import { CommandCardActions, CommandCardHead, CommandCardIconButton } from "./command_card/CommandCardParts";
import { WorkflowStatusNotice } from "./WorkflowCard";

/**
 * An already-saved workflow the build changed (`draft.existing`): whether its
 * draft still differs from the live version, and Publish / Discard changes.
 */
export type WorkflowTileChanges = {
  /** The draft still differs from the live version; null until the workflow was read. */
  pending: boolean | null;
  /** What this chat did with them: published, or discarded (the draft is live again). */
  outcome: "published" | "reverted" | null;
  busy: "publish" | "discard" | null;
  /** The version that runs now (the one Discard changes goes back to). */
  liveVersionNo: number | null;
  onPublish: () => void;
  /** Resolves once discarded (rejects to keep the confirmation open). */
  onDiscard: () => Promise<void>;
};

type DraftProps = {
  draft: WorkflowBuildDraft;
  state: WorkflowDraftTileState;
  /** For a workflow that was already saved: Publish / Discard changes (absent in a share). */
  changes?: WorkflowTileChanges;
};

/** Where the draft stands, in the terms both halves of the card need. */
function standing({ draft, state, changes }: DraftProps) {
  const existing = draft.existing === true;
  const updating = state === "updating";
  return {
    existing,
    updating,
    // An existing workflow's changes still wait to be published: not the quiet "Saved" state.
    saved: state === "saved" && !existing,
    // An existing workflow with nothing left to publish (published, discarded, or done elsewhere): quiet.
    settled: existing && !updating && changes?.pending === false,
    canChange: existing && !updating && changes?.pending === true,
  };
}

export function WorkflowDraftHead(props: DraftProps) {
  const { t } = useTranslation("chat");
  const { draft, state, changes } = props;
  const { existing, updating, saved, settled } = standing(props);
  const errors = draft.issues.filter((issue) => issue.severity === "error").length;
  const kind = state === "saved" || existing ? t("wfCard.workflow") : t("wfCard.draft");
  const status = updating
    ? "updating"
    : saved
      ? "saved"
      : settled
        ? changes?.outcome === "reverted"
          ? "reverted"
          : "published"
        : errors > 0
          ? "issues"
          : "ready";
  return (
    <CommandCardHead
      icon={WorkflowIcon}
      state="over"
      title={draft.name}
      line={t("wfCard.caption", { kind, steps: stepsLabel(draft.steps) })}
      notice={
        <WorkflowStatusNotice
          status={status}
          errors={errors}
          testId={status === "issues" ? "workflow-draft-issues" : "workflow-draft-status"}
        />
      }
    />
  );
}

export function WorkflowDraftActions({
  onOpen,
  onDiscard,
  onDetails,
  ...props
}: DraftProps & {
  /** Absent in a share. */
  onOpen?: () => void;
  /** Resolves once discarded; absent where the chat cannot change anything (a share). */
  onDiscard?: () => Promise<void>;
  onDetails: () => void;
}) {
  const { t } = useTranslation("chat");
  const [confirming, setConfirming] = useState(false);
  const [confirmingChanges, setConfirmingChanges] = useState(false);
  const { draft, changes } = props;
  const { existing, updating, saved, settled, canChange } = standing(props);
  const warnings = draft.issues.filter((issue) => issue.severity !== "error").length;
  const notes = [
    draft.status === "stopped" ? t("wfCard.stoppedEarly") : null,
    warnings > 0 ? t("wfCard.warnings", { count: warnings }) : null,
  ].filter(Boolean);
  const canDiscard = Boolean(onDiscard) && !updating && !saved && !existing;
  // Discard changes goes back to the live version: a workflow never published has none.
  const canRevert = canChange && changes?.liveVersionNo != null;
  const busy = changes?.busy ?? null;
  const quiet = saved || settled;

  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="touch-hit relative flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring data-[state=open]:bg-[hsl(var(--hover-surface))] data-[state=open]:text-foreground"
          aria-label={saved || existing ? t("wfCard.workflowActions") : t("wfCard.draftActions")}
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {canChange ? (
          <DropdownMenuItem onSelect={onOpen}>
            <ExternalLink className="mr-2 h-4 w-4" aria-hidden />
            {t("wfCard.openWorkflow")}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={onDetails}>
          <PanelRightOpen className="mr-2 h-4 w-4" aria-hidden />
          {t("wfCard.buildDetails")}
        </DropdownMenuItem>
        {canDiscard ? (
          <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setConfirming(true)}>
            <Trash2 className="mr-2 h-4 w-4" aria-hidden />
            {t("wfCard.discardDraft")}
          </DropdownMenuItem>
        ) : null}
        {canRevert ? (
          <DropdownMenuItem
            className="text-destructive focus:text-destructive"
            disabled={busy !== null}
            onSelect={() => setConfirmingChanges(true)}
          >
            <RotateCcw className="mr-2 h-4 w-4" aria-hidden />
            {t("wfCard.discardChanges")}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <CommandCardActions
      testId="workflow-card-footer"
      icons={
        updating ? null : onOpen ? (
          menu
        ) : (
          <CommandCardIconButton
            icon={PanelRightOpen}
            label={t("wfCard.buildDetails")}
            title={t("wfCard.buildDetails")}
            onClick={onDetails}
          />
        )
      }
      note={
        quiet ? null : (
          <>
            {notes.length ? (
              <p className="text-foreground" data-testid="workflow-draft-notes">
                {notes.join(" · ")}
              </p>
            ) : null}
            {onOpen ? <p>{existing ? t("wfCard.notePublish") : t("wfCard.noteSave")}</p> : null}
            {draft.assumptions.length ? (
              <button
                type="button"
                onClick={onDetails}
                className="touch-hit relative rounded font-medium text-primary hover:underline focus-ring"
              >
                {t("workCard.assumptions", { count: draft.assumptions.length })}
              </button>
            ) : null}
          </>
        )
      }
    >
      {canChange && changes ? (
        <CommandCardButton
          onClick={changes.onPublish}
          disabled={busy !== null}
          aria-busy={busy === "publish"}
          data-testid="workflow-draft-publish"
        >
          {busy === "publish" ? <Loader2 className="motion-safe:animate-spin" aria-hidden /> : null}
          {t("wfCard.publish")}
        </CommandCardButton>
      ) : onOpen ? (
        <CommandCardButton variant={quiet ? "secondary" : "default"} onClick={onOpen}>
          {t(saved || existing ? "wfCard.openWorkflow" : "workCard.reviewDraft")}
        </CommandCardButton>
      ) : null}

      {changes ? (
        <ConfirmDialog
          open={confirmingChanges}
          onOpenChange={setConfirmingChanges}
          title={t("wfCard.discardChangesTitle")}
          description={t("wfCard.discardChangesDescription", {
            name: draft.name,
            n: changes.liveVersionNo ?? 1,
          })}
          confirmLabel={t("wfCard.discardChanges")}
          onConfirm={changes.onDiscard}
        />
      ) : null}

      {onDiscard ? (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={t("wfCard.discardTitle")}
          description={t("wfCard.discardDescription", { name: draft.name })}
          confirmLabel={t("wfCard.discard")}
          onConfirm={onDiscard}
        />
      ) : null}
    </CommandCardActions>
  );
}
