/**
 * How the draft of an answer from before the one approval stands: still a draft,
 * saved by its user, being changed, or the changes of a workflow they already
 * had. Its card (`WorkflowBuildCard`, `WorkflowDraftTile`) reads it in three places.
 */
import type { WorkflowBuildDraft, WorkflowDraftTileState } from "@/shared/lib/types";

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

export type DraftProps = {
  draft: WorkflowBuildDraft;
  state: WorkflowDraftTileState;
  /** For a workflow that was already saved: Publish / Discard changes (absent in a share). */
  changes?: WorkflowTileChanges;
};

/** Where the draft stands, in the terms the card's head, actions and strip need. */
export function draftStanding({ draft, state, changes }: DraftProps) {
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
