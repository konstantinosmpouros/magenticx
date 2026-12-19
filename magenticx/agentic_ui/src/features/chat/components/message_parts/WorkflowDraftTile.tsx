/**
 * The Workflow builder's finished draft in the chat (plan 50 R10): one card
 * (`WorkflowCard`) — the draft's graph as a strip across the top; its name,
 * "Workflow draft · 4 steps" and the status badge ("Ready to review", or the
 * issues left to fix); the assumptions the builder made (the first two, then
 * "+N more"); and in the footer **Open draft** (the builder, with the "Draft
 * from chat" banner) and **Discard** (asks first; the draft, its test runs
 * and trigger are gone), with "Nothing runs until you save it." beside or
 * under them. Nothing runs until the user Saves and Publishes in the builder.
 *
 * States on top of that: "Updating…" while a follow-up changes this draft
 * (the badge says so, the graph pulses, nothing can be discarded), "Stopped
 * early" when a hard limit ended the build, and "Discarded" / "This draft is
 * gone" once it no longer exists. The ⋯ menu holds Build details and Discard.
 * Once the user saved it in the builder it is one of their workflows: the
 * badge reads "Saved", the footer goes, and the ⋯ menu holds Open workflow
 * and Build details (nothing to discard any more).
 *
 * A build that changed a workflow the user had **already** saved
 * (`draft.existing`: opened after their approval) made no new draft: the tile
 * reads "Workflow", keeps its review badge (ready, or the issues left), and
 * its footer says "Nothing runs until you publish it." beside **Publish**
 * (the same checks as the builder's; it publishes exactly the draft read —
 * its `draftRev` — so a newer change is refused, never published unseen),
 * **Open workflow** and **Discard changes** (asks first; the draft goes back
 * to the live version, nothing live changes) — never Discard, which would
 * delete their workflow. Build details show what changed. Once nothing is
 * left to publish the tile is quiet: "Published" or "Changes discarded".
 *
 * The card chrome is the shared workflow card's; the menu, dialog and buttons
 * are the shared Radix-based ones.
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

import type { WorkflowBuildDraft, WorkflowBuildGraph, WorkflowDraftTileState } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { stepsLabel } from "@/features/chat/lib/workflowBuildView";
import {
  WorkflowCardButton,
  WorkflowCardFooter,
  WorkflowCardHeading,
  WorkflowCardSurface,
  WorkflowGraphStrip,
  WorkflowStatusBadge,
} from "./WorkflowCard";

/** How many assumptions the tile lists before "+N more" (all are in the details). */
const SHOWN_ASSUMPTIONS = 2;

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

export function WorkflowDraftTile({
  draft,
  graph,
  state = "ready",
  version,
  changes,
  onOpen,
  onDiscard,
  onDetails,
}: {
  draft: WorkflowBuildDraft;
  graph: WorkflowBuildGraph | null;
  state?: WorkflowDraftTileState;
  /** The draft's version in this chat (2 after one follow-up), when more than one. */
  version?: number;
  /** For a workflow that was already saved: Publish / Discard changes (absent in a share). */
  changes?: WorkflowTileChanges;
  onOpen: () => void;
  /** Resolves once discarded; absent where the chat cannot change anything (a share). */
  onDiscard?: () => Promise<void>;
  onDetails: () => void;
}) {
  const { t } = useTranslation("chat");
  const [confirming, setConfirming] = useState(false);
  const [confirmingChanges, setConfirmingChanges] = useState(false);
  const errors = draft.issues.filter((issue) => issue.severity === "error").length;
  const warnings = draft.issues.length - errors;
  const gone = state === "discarded" || state === "gone";
  const updating = state === "updating";
  const shownAssumptions = draft.assumptions.slice(0, SHOWN_ASSUMPTIONS);
  const moreAssumptions = draft.assumptions.length - shownAssumptions.length;
  const existing = draft.existing === true;
  const kind = state === "saved" || existing ? t("wfCard.workflow") : t("wfCard.draft");
  const caption =
    version && version > 1
      ? t("wfCard.captionVersion", { kind, version, steps: stepsLabel(draft.steps) })
      : t("wfCard.caption", { kind, steps: stepsLabel(draft.steps) });
  const notes = [
    draft.status === "stopped" ? t("wfCard.stoppedEarly") : null,
    warnings > 0 ? t("wfCard.warnings", { count: warnings }) : null,
  ].filter(Boolean);
  // An existing workflow's changes still wait to be published: not the quiet "Saved" state.
  const saved = state === "saved" && !existing;
  const canDiscard = Boolean(onDiscard) && !updating && !saved && !existing;
  // An existing workflow with nothing left to publish (published, discarded, or done elsewhere): quiet.
  const settled = existing && !updating && changes?.pending === false;
  const settledStatus = changes?.outcome === "reverted" ? "reverted" : "published";
  const canChange = existing && !updating && changes?.pending === true;
  // Discard changes goes back to the live version: a workflow never published has none.
  const canRevert = canChange && changes?.liveVersionNo != null;
  const busy = changes?.busy ?? null;

  if (gone) {
    return (
      <p className="flex items-center gap-2 text-[13px] text-muted-foreground" data-testid="workflow-draft-gone">
        <WorkflowIcon className="h-3.5 w-3.5" aria-hidden />
        {state === "discarded" ? t("wfCard.discarded", { name: draft.name }) : t("wfCard.gone", { name: draft.name })}
      </p>
    );
  }

  const menu =
    canDiscard || saved || existing ? (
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
          {saved || existing ? (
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
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onSelect={() => setConfirming(true)}
            >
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
    ) : null;

  return (
    <WorkflowCardSurface
      entrance
      graph={graph}
      aria-label={t("wfCard.tileAria", { kind, name: draft.name })}
      data-testid="workflow-draft-tile"
      data-state={state}
      className={cn(updating && "border-primary/40")}
    >
      <WorkflowGraphStrip
        graph={graph}
        pulseId={updating ? graph?.nodes[0]?.id : undefined}
        testId="workflow-draft-graph"
        onOpen={onOpen}
      />
      <div className={cn("px-4 pt-3", saved || settled ? "pb-4" : "pb-3.5")}>
        <WorkflowCardHeading
          title={draft.name}
          caption={caption}
          action={menu}
          status={
            updating ? (
              <WorkflowStatusBadge status="updating" testId="workflow-draft-status" />
            ) : saved ? (
              <WorkflowStatusBadge status="saved" testId="workflow-draft-status" />
            ) : settled ? (
              <WorkflowStatusBadge status={settledStatus} testId="workflow-draft-status" />
            ) : errors > 0 ? (
              <WorkflowStatusBadge status="issues" errors={errors} testId="workflow-draft-issues" />
            ) : (
              <WorkflowStatusBadge status="ready" testId="workflow-draft-status" />
            )
          }
        />
        {notes.length ? (
          <p className="mt-1.5 text-[12px] text-muted-foreground" data-testid="workflow-draft-notes">
            {notes.join(" · ")}
          </p>
        ) : null}
        {shownAssumptions.length ? (
          <ul className="mt-2.5 space-y-1 text-[12.5px] leading-5 text-muted-foreground" aria-label={t("wfCard.assumptions")}>
            {shownAssumptions.map((assumption, index) => (
              <li key={index} className="flex gap-2">
                <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-muted-foreground/60" aria-hidden />
                <span className="line-clamp-2 min-w-0">{assumption}</span>
              </li>
            ))}
            {moreAssumptions > 0 ? (
              <li className="pl-3">
                <button
                  type="button"
                  onClick={onDetails}
                  className="touch-hit relative font-medium text-primary hover:underline focus-ring"
                >
                  {t("wfCard.more", { count: moreAssumptions })}
                </button>
              </li>
            ) : null}
          </ul>
        ) : null}
      </div>
      {saved || settled ? null : canChange && changes ? (
        // The build changed a workflow the user had saved: publish what it changed, look at it, or throw it away.
        <WorkflowCardFooter note={t("wfCard.notePublish")}>
          <WorkflowCardButton
            onClick={changes.onPublish}
            disabled={busy !== null}
            aria-busy={busy === "publish"}
            data-testid="workflow-draft-publish"
          >
            {busy === "publish" ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : null}
            {t("wfCard.publish")}
          </WorkflowCardButton>
          <WorkflowCardButton quiet onClick={onOpen}>
            {t("wfCard.openWorkflow")}
          </WorkflowCardButton>
          {canRevert ? (
            <WorkflowCardButton
              quiet
              onClick={() => setConfirmingChanges(true)}
              disabled={busy !== null}
              aria-busy={busy === "discard"}
              data-testid="workflow-draft-discard-changes"
            >
              {t("wfCard.discardChanges")}
            </WorkflowCardButton>
          ) : null}
        </WorkflowCardFooter>
      ) : (
        <WorkflowCardFooter note={existing ? t("wfCard.notePublish") : t("wfCard.noteSave")}>
          <WorkflowCardButton onClick={onOpen}>
            {existing ? t("wfCard.openWorkflow") : t("wfCard.openDraft")}
          </WorkflowCardButton>
          {canDiscard ? (
            <WorkflowCardButton quiet onClick={() => setConfirming(true)}>
              {t("wfCard.discard")}
            </WorkflowCardButton>
          ) : null}
        </WorkflowCardFooter>
      )}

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
    </WorkflowCardSurface>
  );
}
