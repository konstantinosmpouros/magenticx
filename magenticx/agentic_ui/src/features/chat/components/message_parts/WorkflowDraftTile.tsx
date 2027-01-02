/**
 * The draft of an answer from before the one approval, on the workflow's card
 * (plan 50 R10). Its head: the name, how it stands (the issues left to fix,
 * Saved, Updating…) and "Workflow draft · 4 steps", with **Review draft** (the
 * builder, with the "Draft from chat" banner; pressing the card does the same)
 * and a ⋯ menu with Build details and Discard (asks first; the draft, its test
 * runs and trigger are gone). Its strip: "Nothing runs until you save it." and the
 * assumptions the builder made (they open the details). Nothing runs until the
 * user Saves and Publishes in the builder.
 *
 * States on top of that: "Updating…" while a follow-up changes this draft
 * (nothing can be discarded), "Stopped early" when a hard limit ended the
 * build. Once the user saved it in the builder it is one of their workflows: it
 * reads "Saved" and its card opens the workflow (nothing to discard any more).
 *
 * A build that changed a workflow the user had **already** saved
 * (`draft.existing`: opened after their approval) made no new draft: the card
 * reads "Workflow", and its strip says "Nothing runs until you publish it."
 * beside **Publish** (the same checks as the builder's; it publishes exactly
 * the draft read — its `draftRev` — so a newer change is refused, never
 * published unseen); Open workflow and **Discard changes** (asks first; the
 * draft goes back to the live version, nothing live changes) are in the menu —
 * never Discard, which would delete their workflow. Build details show what
 * changed. Once nothing is left to publish it is quiet: "Published" or "Changes
 * discarded".
 *
 * In a share the draft is not the reader's: nothing to open, save or discard,
 * so the card has only the assumptions and Build details, both read from the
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
} from "lucide-react";

import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { stepsLabel } from "@/features/chat/lib/workflowBuildView";
import { draftStanding, type DraftProps } from "@/features/chat/lib/workflowDraftStanding";
import { CommandCardButton, CommandCardCue } from "./command_card/CommandCard";
import { WorkflowAssumptions, WorkflowDetailsButton } from "./WorkflowCard";

/** What can be done with the draft, in the group at the head's far end. */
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
  const { t } = useTranslation(["chat", "common"]);
  const [confirming, setConfirming] = useState(false);
  const [confirmingChanges, setConfirmingChanges] = useState(false);
  const { draft, changes } = props;
  const { existing, updating, saved, canChange } = draftStanding(props);
  const canDiscard = Boolean(onDiscard) && !updating && !saved && !existing;
  // Discard changes goes back to the live version: a workflow never published has none.
  const canRevert = canChange && changes?.liveVersionNo != null;
  const busy = changes?.busy ?? null;

  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="touch-hit relative flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring data-[state=open]:bg-[hsl(var(--hover-surface))] data-[state=open]:text-foreground"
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

  const publishes = canChange && changes;
  return (
    <>
      {updating ? null : onOpen ? menu : <WorkflowDetailsButton alone onDetails={onDetails} />}
      {onOpen && !updating ? <span aria-hidden className="h-4 w-px bg-border" /> : null}
      {publishes ? (
        <CommandCardButton
          quiet
          className="h-8 font-semibold text-foreground"
          onClick={changes.onPublish}
          disabled={busy !== null}
          aria-busy={busy === "publish"}
          data-testid="workflow-draft-publish"
        >
          {busy === "publish" ? <Loader2 className="motion-safe:animate-spin" aria-hidden /> : null}
          {t("wfCard.publish")}
        </CommandCardButton>
      ) : onOpen ? (
        <CommandCardCue look="plain">{t(saved || existing ? "common:actions.open" : "workCard.reviewDraft")}</CommandCardCue>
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
    </>
  );
}

/** The card's strip: what is left to know of the draft. */
export function WorkflowDraftFoot({
  own,
  onDetails,
  ...props
}: DraftProps & {
  /** It is the reader's: not in a share. */
  own: boolean;
  onDetails: () => void;
}) {
  const { t } = useTranslation("chat");
  const { draft } = props;
  const { existing, saved, settled } = draftStanding(props);
  if (saved || settled) return <span className="flex-1">{t("wfCard.caption", { kind: t("wfCard.workflow"), steps: stepsLabel(draft.steps) })}</span>;
  const warnings = draft.issues.filter((issue) => issue.severity !== "error").length;
  const notes = [
    draft.status === "stopped" ? t("wfCard.stoppedEarly") : null,
    warnings > 0 ? t("wfCard.warnings", { count: warnings }) : null,
  ].filter(Boolean);
  return (
    <>
      <span className="min-w-44 flex-1">
        {notes.length ? (
          <span className="block text-foreground" data-testid="workflow-draft-notes">
            {notes.join(" · ")}
          </span>
        ) : null}
        {own ? <span className="block">{t(existing ? "wfCard.notePublish" : "wfCard.noteSave")}</span> : null}
      </span>
      <WorkflowAssumptions count={draft.assumptions.length} onDetails={onDetails} />
    </>
  );
}
