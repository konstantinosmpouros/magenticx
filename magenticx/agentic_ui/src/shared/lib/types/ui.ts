import type { ReactNode } from "react";

// ------------------------------------------------------
// Other Schemas from UI
// ------------------------------------------------------

/**
 * One coloured run of text in a read-only code view (`shared/ui/code-view`).
 * A tokenizer per language (the agent builder's YAML, the Plugins page's
 * `mcp.json`) turns text into lines of these; the view only paints them.
 */
export type CodeTokenKind = "key" | "string" | "scalar" | "comment" | "punct" | "text";
export type CodeToken = { text: string; kind: CodeTokenKind };

/**
 * The `toast` function as handlers and hooks receive it. Narrower than
 * `useToast()`'s own options on purpose (`title` required, plain strings):
 * parameters are contravariant, so the richer real toast fits this slot, and a
 * handler that only passes text promises no more than it uses.
 */
export type ToastFn = (options: {
  title: string;
  description?: string;
  variant?: string;
  duration?: number;
}) => void;

// Thinking state type used in the application
export type ThinkingState = {
  messageId: string;
  thoughts: string[];
  currentThoughtIndex: number;
  isActive: boolean;
  isDone: boolean;
  startTime: number;
  endTime?: number;
  branchPath?: string[];
};

/**
 * Options for the app's keyboard-shortcut handler.
 *
 * Lives in `shared` because `shared/ui/sidebar` has to name this type to accept
 * the injected hook, and `shared` must not import from `features/`. The hook
 * that consumes it stays in `features/chat` — only the data shape is shared.
 */
export type ChatKeyboardShortcutOptions = {
  canTogglePrivateMode: boolean;
  openSearch: () => void;
  focusComposer: () => void;
  openAttachments: () => void;
  /** Whether the composer can take files right now (Ctrl/Cmd+U is left to the browser when not). */
  canOpenAttachments?: () => boolean;
  startDictation: () => void;
  triggerVoiceMode: () => void;
  openAgentPicker: () => void;
  togglePrivateMode: () => void;
  openProfilePanel: (tab?: string) => void;
  openShortcutsPanel: () => void;
  startNewChat: () => void;
  dismissActiveUi: () => boolean;
};

/** Signature of the injected shortcut hook (see ChatKeyboardShortcutOptions). */
export type ChatKeyboardShortcutsHook = (
  options: (ChatKeyboardShortcutOptions & { toggleSidebar: () => void }) | null,
) => void;

/**
 * Dictation state machine. In `shared` because the voice feature needs to name
 * it and features must not import from one another — it was declared on the chat
 * composer, which made `features/voice` depend on `features/chat`.
 */
export type DictationStatus = "idle" | "recording" | "review" | "submitting";

/**
 * A 24-hour clock time split into the two columns the time picker shows.
 * The pickers' wire value stays the native input's `"HH:MM"` string; this is
 * only its parsed form.
 */
export type TimeParts = { hour: number; minute: number };

/**
 * A `datetime-local` value (`"YYYY-MM-DDTHH:MM"`) split into the halves the
 * date picker (`"YYYY-MM-DD"`) and the time picker (`"HH:MM"`) edit; either
 * half is `""` when the value does not carry it.
 */
export type DateTimeParts = { date: string; time: string };

/**
 * A host surface's colours for the pickers' popovers (date, time,
 * autocomplete), each an HSL channel triplet like the theme tokens
 * ("0 0% 100%"). Omitted keys keep the app tokens (src/styles/pickers.css).
 * Only a host that is not painted with the app's tokens needs one: the
 * always-charcoal Share card.
 */
export type PickerSurface = {
  /** The popover's background. */
  bg: string;
  /** Its text. */
  fg: string;
  /** Quiet text: weekday names, column labels, outside and disabled days. */
  muted: string;
  border: string;
  /** The picked value's fill (the selected day) and the today ring. */
  accent: string;
  /** Text on the accent fill. */
  accentFg: string;
  hover: string;
  /** The keyboard-active cell. */
  hoverStrong: string;
  /** The focus ring. */
  ring: string;
};

/**
 * One step of a wizard (`shared/ui/panel/Wizard`): its own section of rows.
 * `issue` puts a red dot on the step in the stepper.
 */
export type WizardStep = { id: string; label: string; content: ReactNode; issue?: boolean };

/**
 * Where a diagram's drawing stands: being drawn for the first time, drawn (as
 * sanitized SVG markup), not drawable, or without any code to draw.
 */
export type DiagramDrawing =
  { status: "drawing" } | { status: "drawn"; svg: string } | { status: "failed" } | { status: "empty" };
