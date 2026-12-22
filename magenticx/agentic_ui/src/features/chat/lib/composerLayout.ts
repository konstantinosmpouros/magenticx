/**
 * When the composer opens from one row into two (as Claude.ai's and
 * ChatGPT's do). At rest and while a short message is typed it is one row:
 * "+" (and a mode chip), the text, then Edits, the mic and send. It opens
 * only when the text needs a second line — it wraps at the one-row width, or
 * holds a newline (Shift+Enter, a paste) — or when something needs its own
 * row (attachments), or a mode chip leaves too little room to type (a phone).
 * Focus, menus, dictation and IME input never open it by themselves. The
 * same rules hold on the new chat's centred composer.
 *
 * The two-row text area is wider than the one-row one, so text that wraps in
 * one row may fit on a single line once opened. Re-deciding from the width
 * then would flip the bar back and forth at the boundary; so once open it
 * stays open until the draft is empty (sent or deleted) and nothing is
 * attached. Kept pure so the rules are pinned by tests without a layout.
 */
export type ComposerRowsState = {
  /** The draft's text. */
  draft: string;
  attachmentCount: number;
  /** The draft, at the one-row text width, takes more than one line (measured, not counted). */
  wrapsInOneRow: boolean;
  /** The one-row text area is too narrow to type in (a mode chip on a phone). */
  crowded: boolean;
  /** It is open now (the boundary rule: it stays open while there is text). */
  open: boolean;
};

/** Whether the composer shows two rows (the text above the controls). */
export function composerOpens(state: ComposerRowsState): boolean {
  if (state.attachmentCount > 0 || state.crowded) return true;
  if (state.draft.length === 0) return false;
  return state.open || state.wrapsInOneRow || state.draft.includes("\n");
}

/** Narrower than this (px), the one-row text area is too small to type in. */
export const MIN_ONE_ROW_TEXT_WIDTH = 120;
