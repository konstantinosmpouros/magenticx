/**
 * When the composer folds into one row (as Claude.ai's and ChatGPT's do):
 * "+", the placeholder and mic + send on a single line while it is idle, and
 * today's two rows (the text on top, the controls under it) as soon as there
 * is anything to show or the user turns to it.
 *
 * It folds only when nothing would be hidden or interrupted: an empty draft,
 * no attachment, no mode chip, nothing queued, not focused, no menu open, no
 * dictation, no IME composition. The new chat's centred composer never folds:
 * it is the screen's one thing to do. Kept a pure function so the rules are
 * pinned by tests without rendering the composer.
 */
export type ComposerFoldState = {
  /** The draft's text (a slash command in it is text too). */
  draft: string;
  attachmentCount: number;
  /** A mode chip is on (Research, Deep research, Workflow). */
  hasModeChip: boolean;
  /** Something sits with the draft (a queued message). */
  hasQueued: boolean;
  /** Focus is in the composer (or in a menu it opened). */
  focused: boolean;
  /** The "+" menu or the slash menu is open. */
  menuOpen: boolean;
  /** Dictation is recording or transcribing. */
  dictating: boolean;
  /** An IME composition is in progress. */
  composing: boolean;
  /** The new chat's centred composer (no messages yet). */
  isNewChat: boolean;
};

/** Whether the composer shows as one row. */
export function composerFolds(state: ComposerFoldState): boolean {
  return (
    !state.isNewChat &&
    state.draft.length === 0 &&
    state.attachmentCount === 0 &&
    !state.hasModeChip &&
    !state.hasQueued &&
    !state.focused &&
    !state.menuOpen &&
    !state.dictating &&
    !state.composing
  );
}
