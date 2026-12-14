/**
 * The Workflow builder's finished draft in the chat (plan 50 R10, the
 * preview's `DraftTile`, option B): the draft's graph in miniature on a
 * paper-like tile, its name and "Workflow draft · 4 steps", then what to know
 * before opening it — the issues left to fix (or "Ready to review"), the
 * assumptions the builder made — and two actions: **Open draft** (the builder,
 * with the "Draft from chat" banner) and **Discard** (asks first; the draft,
 * its test runs and trigger are gone). Nothing runs until the user Saves and
 * Publishes in the builder.
 *
 * States on top of that: "Updating…" while a follow-up changes this draft
 * (the graph pulses), "Stopped early" when a hard limit ended the build, and
 * "Discarded" / "This draft is gone" once it no longer exists.
 *
 * The tile chrome is ours (like the artifact tile beside it, no shadcn
 * component is a file tile); the menu, dialog and buttons are the shared
 * Radix-based ones.
 */
import { useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { AlertTriangle, CheckCircle2, MoreHorizontal, PanelRightOpen, Trash2, Workflow as WorkflowIcon } from "lucide-react";

import type { WorkflowBuildDraft, WorkflowBuildGraph, WorkflowDraftTileState } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { WorkflowMiniGraph } from "@/shared/ui/workflow-mini-graph";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { issuesLabel, stepsLabel } from "@/features/chat/lib/workflowBuildView";

/** How many assumptions the tile lists before "+N more" (all are in the details). */
const SHOWN_ASSUMPTIONS = 2;

export function WorkflowDraftTile({
  draft,
  graph,
  state = "ready",
  version,
  onOpen,
  onDiscard,
  onDetails,
}: {
  draft: WorkflowBuildDraft;
  graph: WorkflowBuildGraph | null;
  state?: WorkflowDraftTileState;
  /** The draft's version in this chat (2 after one follow-up), when more than one. */
  version?: number;
  onOpen: () => void;
  /** Resolves once discarded; absent where the chat cannot change anything (a share). */
  onDiscard?: () => Promise<void>;
  onDetails: () => void;
}) {
  const reduce = useReducedMotion() ?? false;
  const [confirming, setConfirming] = useState(false);
  const errors = draft.issues.filter((issue) => issue.severity === "error").length;
  const warnings = draft.issues.length - errors;
  const issues = issuesLabel(errors);
  const gone = state === "discarded" || state === "gone";
  const updating = state === "updating";
  const shownAssumptions = draft.assumptions.slice(0, SHOWN_ASSUMPTIONS);
  const moreAssumptions = draft.assumptions.length - shownAssumptions.length;
  const caption = `Workflow draft${version && version > 1 ? ` v${version}` : ""} · ${stepsLabel(draft.steps)}`;

  if (gone) {
    return (
      <p className="flex items-center gap-2 text-[13px] text-muted-foreground" data-testid="workflow-draft-gone">
        <WorkflowIcon className="h-3.5 w-3.5" aria-hidden />
        {state === "discarded" ? `Discarded “${draft.name}”.` : `This draft is gone: “${draft.name}”.`}
      </p>
    );
  }

  return (
    <motion.section
      layout={reduce ? false : "position"}
      initial={reduce ? false : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, ease: EASE_ENTER }}
      aria-label={`Workflow draft ${draft.name}`}
      data-testid="workflow-draft-tile"
      data-state={state}
      className="flex w-full max-w-[34rem] flex-col gap-3 sm:flex-row sm:items-start sm:gap-4"
    >
      <div className="group/tile relative w-[170px] shrink-0">
        <button
          type="button"
          onClick={onOpen}
          title="Open in the builder · nothing runs until you save and publish it"
          aria-label={`${draft.name}, ${caption}: open in the builder`}
          className="block w-full rounded-xl text-left focus-ring"
        >
          <span
            className={cn(
              "relative flex h-24 w-full items-center overflow-hidden rounded-xl border border-border/60 bg-muted/40 px-2 transition-transform duration-200 [@media(hover:hover)]:group-hover/tile:scale-[1.02]",
              updating && "border-primary/40",
            )}
          >
            <span className="w-full">
              {graph && graph.nodes.length ? (
                <WorkflowMiniGraph
                  spec={graph}
                  pulseId={updating ? graph.nodes[0]?.id : undefined}
                  testId="workflow-draft-graph"
                />
              ) : (
                <WorkflowIcon className="mx-auto h-6 w-6 text-muted-foreground" aria-hidden />
              )}
            </span>
          </span>
          <span className="mt-1.5 block truncate px-0.5 text-[13px] font-medium leading-snug text-foreground">
            {draft.name}
          </span>
          <span className="block truncate px-0.5 text-[11px] tabular-nums text-muted-foreground">{caption}</span>
          {updating ? (
            <span className="block truncate px-0.5 text-[11px] font-medium shimmer-text motion-safe:animate-shimmer-text" aria-live="polite">
              Updating…
            </span>
          ) : null}
        </button>
        {onDiscard && !updating ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="touch-hit absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full border border-border/50 bg-background/90 text-muted-foreground shadow-sm backdrop-blur-sm transition-[opacity,color] hover:text-foreground focus-ring [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/tile:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100 [@media(hover:hover)]:data-[state=open]:opacity-100"
                aria-label="Draft actions"
              >
                <MoreHorizontal className="h-4 w-4" aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onDetails}>
                <PanelRightOpen className="mr-2 h-4 w-4" aria-hidden />
                Build details
              </DropdownMenuItem>
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onSelect={() => setConfirming(true)}
              >
                <Trash2 className="mr-2 h-4 w-4" aria-hidden />
                Discard draft
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      <div className="min-w-0 flex-1 space-y-2 sm:pt-1">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
          {issues ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-warning" data-testid="workflow-draft-issues">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
              {issues}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 font-medium text-success">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
              Ready to review
            </span>
          )}
          {warnings > 0 ? (
            <span className="text-muted-foreground">
              {warnings} {warnings === 1 ? "warning" : "warnings"}
            </span>
          ) : null}
          {draft.status === "stopped" ? <span className="text-muted-foreground">Stopped early</span> : null}
        </p>
        {shownAssumptions.length ? (
          <ul className="space-y-0.5 text-[12.5px] leading-5 text-muted-foreground" aria-label="Assumptions">
            {shownAssumptions.map((assumption, index) => (
              <li key={index} className="line-clamp-2">
                <span aria-hidden>· </span>
                {assumption}
              </li>
            ))}
            {moreAssumptions > 0 ? (
              <li>
                <button type="button" onClick={onDetails} className="touch-hit relative text-primary hover:underline focus-ring">
                  +{moreAssumptions} more
                </button>
              </li>
            ) : null}
          </ul>
        ) : null}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <button
            type="button"
            onClick={onOpen}
            className="touch-hit relative inline-flex h-8 items-center rounded-full bg-primary px-3.5 text-[12.5px] font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-ring"
          >
            Open draft
          </button>
          {onDiscard && !updating ? (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="touch-hit relative inline-flex h-8 items-center rounded-full px-3 text-[12.5px] font-medium text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring"
            >
              Discard
            </button>
          ) : null}
          <span className="text-[11.5px] text-muted-foreground max-sm:hidden">Nothing runs until you save it.</span>
        </div>
      </div>

      {onDiscard ? (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title="Discard this draft?"
          description={`“${draft.name}” and its test runs will be deleted. This can't be undone.`}
          confirmLabel="Discard"
          onConfirm={onDiscard}
        />
      ) : null}
    </motion.section>
  );
}
