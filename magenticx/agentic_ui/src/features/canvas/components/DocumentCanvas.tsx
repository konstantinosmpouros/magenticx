/**
 * The document canvas (plan 44, Phases 4.1–4.5): one document of the
 * conversation, open beside the chat. Its header switches between the
 * conversation's documents and holds the save status (nothing once saved),
 * Export, full screen and close; the document row holds the outline, Find
 * (also Ctrl/Cmd+F); the byline's version chip opens the
 * version history. The body is the document in the editor
 * (`CanvasDocumentView`) — editable at its latest version, read-only at an
 * earlier one — or a compare of two versions, or its loading skeleton, a
 * failed load with Retry, or (when the document is gone) a way to the file's
 * normal preview.
 *
 * Ask agent (Phase 4.3): a selection's menu (or the pill's Ask agent) asks
 * the agent to change only that passage — sent as a user message of the
 * conversation (`onAskAgent`), on the saved latest version (unsaved edits ask
 * Save and send / Cancel first). Until that run ends the editor is read-only
 * and the passage tinted; then the agent's version is loaded before it
 * unlocks.
 *
 * Comments (Phase 4.4): a selection's menu (or the pill's Comment on touch)
 * starts a thread on the passage; its passage is painted in the text and a
 * 💬 count in the margin opens a card with the line's threads, as in Claude
 * Docs (no side panel); the threads with no line open from the document
 * row. They are not edits: nothing about them is unsaved, and they
 * work while reading.
 *
 * Comments as instructions (plan 44 v2): a comment or reply with `@agent`
 * is saved, then sent like Ask agent with the thread's id (`commentId`) —
 * the same unsaved-edits ask, lock and tint; the thread's card says the
 * agent is working on it. When a run of the conversation ends the comments
 * are read again (the agent's replies, resolutions and threads). A chat card
 * can ask to open a thread's card (`pendingThread`). While the run's own
 * `edit_file` / `write_file` call is on this document (`agentWriting`) the
 * editor is read-only and the block is marked.
 *
 * Suggesting mode (Phase 4.6): the mode menu's Suggesting turns the user's
 * own typing and deleting into suggestions (tracked changes) that leave the
 * document as it is until accepted; the agent's versions always load
 * directly, with the change shine, in every mode. The document's pending set
 * is read when it opens (`useCanvasSuggestions`: rebased onto the latest
 * version when the agent edited meanwhile, set aside read-only with Discard
 * when that no longer fits, cleared when the latest already says it) and
 * drawn over the text in any mode. Save saves the set beside the versions
 * (`useCanvasEditing`); a ✓ / ✕ decision is saved at once — accepting is a
 * normal user version (a 409 is the usual conflict dialog) and the rest of
 * the set is PUT again or deleted; rejecting everything deletes the set and
 * writes no version. The mode picked from the menu is remembered per user
 * and layout.
 *
 * Export (Phase 4.5) downloads a saved version as Word,
 * PDF or Markdown; with unsaved edits it asks Save and export / Export the
 * saved version / Cancel first.
 *
 * Edits are saved as the user's versions by `useCanvasEditing`, only when
 * the user saves (Save, Ctrl+S); closing, switching documents or restoring
 * with unsaved edits asks Save / Discard / Cancel first; a save refused with
 * 409 opens the conflict dialog. Each document
 * is its own session (keyed below), so a document's controller lives exactly
 * as long as it is open.
 *
 * The default export is what `CanvasDock` lazy-loads, so Plate, the markdown
 * pipeline and the diff stay out of the app's main chunk until a document
 * opens.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type {
  CanvasAgentEdit,
  CanvasAgentWriting,
  CanvasAnchorPlacement,
  CanvasAskControl,
  CanvasAskDraft,
  CanvasAskPassage,
  CanvasBylineValue,
  CanvasComment,
  CanvasCommentAgent,
  CanvasCommentAnchor,
  CanvasCommentControl,
  CanvasCommentMarks,
  CanvasCompareState,
  CanvasDocumentAuthor,
  CanvasEditRef,
  CanvasExportFormat,
  CanvasMode,
} from "@/shared/lib/types";
import { useToast } from "@/shared/hooks/use-toast";
import { toastError } from "@/shared/lib/toast";
import { Button } from "@/shared/ui/button";

import { useCanvasComments } from "../hooks/useCanvasComments";
import { useCanvasDocument } from "../hooks/useCanvasDocument";
import { useCanvasEditing } from "../hooks/useCanvasEditing";
import { useCanvasExport } from "../hooks/useCanvasExport";
import { useCanvasSuggestions } from "../hooks/useCanvasSuggestions";
import { useRequestedShine } from "../hooks/useRequestedShine";
import { useRequestedThread } from "../hooks/useRequestedThread";
import { hasAgentMention, mentionInstruction } from "../lib/agentMention";
import { CanvasCommentAgentContext } from "../lib/commentAgentContext";
import { useCanvasVersionText, useFetchCanvasVersionText } from "../hooks/useCanvasVersionText";
import { buildCanvasEdit } from "../lib/askAgent";
import { documentTitle } from "../lib/documentTitle";
import { loadCanvasMode, saveCanvasMode } from "../lib/modeStorage";
import { isApplePlatform, isFindShortcut, isSaveShortcut } from "../lib/shortcuts";
import { CanvasCommentThreads, CanvasOtherComments } from "./canvas_parts/CanvasComments";
import { CanvasCompareView } from "./canvas_parts/CanvasCompareView";
import { CanvasConflictDialog } from "./canvas_parts/CanvasConflictDialog";
import { CanvasDocumentView } from "./canvas_parts/CanvasDocumentView";
import { CanvasExportPanel } from "./canvas_parts/CanvasExportPanel";
import { CanvasHeader } from "./canvas_parts/CanvasHeader";
import { CanvasHistory } from "./canvas_parts/CanvasHistory";
import { CanvasAgentEditingStatus, CanvasSaveStatus } from "./canvas_parts/CanvasSaveStatus";
import { CanvasUnsavedDialog } from "./canvas_parts/CanvasUnsavedDialog";
import {
  CanvasError,
  CanvasGone,
  CanvasIncomingBanner,
  CanvasSkeleton,
  CanvasStaleSuggestionsBanner,
  CanvasVersionBanner,
} from "./canvas_parts/CanvasStates";
import { CanvasBranchContext } from "../lib/branch";

export interface DocumentCanvasProps {
  userId: string;
  conversationId: string;
  /**
   * A saved message of the branch on screen: documents are kept per branch,
   * and every canvas call names it (the bridge resolves the branch).
   */
  messageId: string;
  /** The open document's virtual path (`/conversation/output/….md`). */
  path: string;
  /** Changes when the conversation may hold new versions (see `useCanvasDocument`). */
  revision: string;
  /** Phone layout: always full screen, outline toggle in the header, opens for reading. */
  compact: boolean;
  /** Whether the full-screen toggle is offered (not when the canvas already covers the chat). */
  canToggleFullscreen: boolean;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onSelectPath: (path: string) => void;
  onClose: () => void;
  /** Opens the file in the normal preview; null when the conversation has no such file. */
  onPreviewFile: (() => void) | null;
  /**
   * Sends Ask agent's request as a user message of this conversation;
   * resolves true once the run has started. Absent where the canvas has no
   * conversation to send into (Ask agent is then not offered).
   */
  onAskAgent?: ((edit: CanvasEditRef) => Promise<boolean>) | null;
  /** A run of this conversation is going (Ask agent waits for it). */
  runActive?: boolean;
  /**
   * Why no run can start now (the agent's provider is off), or null: Ask
   * agent is then disabled with this hint, like the composer's Send.
   */
  runBlockedReason?: string | null;
  /** The run is writing this document now (its `edit_file` / `write_file` call). */
  agentWriting?: CanvasAgentWriting | null;
  /**
   * A run is live or just ended, so the document may not be recorded yet: a
   * "not found" is retried with the skeleton up (`useCanvasRunSync`).
   */
  capturePending?: boolean;
}

export default function DocumentCanvas(props: DocumentCanvasProps) {
  // The branch is read by the canvas hooks; the session is not re-mounted on a
  // new message of the same branch, so an edit in progress is kept.
  return (
    <CanvasBranchContext.Provider value={props.messageId}>
      <DocumentSession key={`${props.conversationId}|${props.path}`} {...props} />
    </CanvasBranchContext.Provider>
  );
}

function DocumentSession({
  userId,
  conversationId,
  path,
  revision,
  compact,
  canToggleFullscreen,
  fullscreen,
  onToggleFullscreen,
  onSelectPath,
  onClose,
  onPreviewFile,
  onAskAgent = null,
  runActive = false,
  runBlockedReason = null,
  agentWriting = null,
  capturePending = false,
}: DocumentCanvasProps) {
  const data = useCanvasDocument(userId, conversationId, path, revision, capturePending);
  const [findOpen, setFindOpen] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  // The side slot beside the document (a sheet on a phone): the history.
  const [historyOpen, setHistoryOpen] = useState(false);
  const closePanel = () => setHistoryOpen(false);
  // The mode last picked from the menu on this layout; else a desktop opens
  // for editing and a phone for reading (✎ switches). Held as "not chosen
  // yet" until the user picks, because the phone check settles after the
  // first render.
  const { t } = useTranslation("canvas");
  const layout = compact ? "phone" : "desktop";
  const [chosenMode, setMode] = useState<CanvasMode | null>(null);
  const [rememberedMode] = useState(() => ({
    desktop: loadCanvasMode(userId, "desktop"),
    phone: loadCanvasMode(userId, "phone"),
  }));
  const mode: CanvasMode =
    chosenMode ?? rememberedMode[layout] ?? (compact ? "viewing" : "editing");
  const [compareSelection, setCompareSelection] = useState<number[]>([]);
  const [compare, setCompare] = useState<CanvasCompareState | null>(null);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const { versions, loadVersions, refreshVersions } = data;
  const authorOf = useCallback(
    (version: number): CanvasDocumentAuthor | null =>
      versions?.find((meta) => meta.version === version)?.author ?? null,
    [versions],
  );
  // Suggesting mode (Phase 4.6): the document's pending suggestion set, as it opens.
  const pendingSuggestions = useCanvasSuggestions(userId, conversationId, path, data.latest);
  const editing = useCanvasEditing({
    userId,
    conversationId,
    path,
    latest: data.latest,
    authorOf,
    suggestions: pendingSuggestions.start,
  });
  const { flush } = editing;
  const save = editing.save;
  const conflict = save?.conflict ?? null;
  const stale = editing.stale;
  const fetchVersionText = useFetchCanvasVersionText(userId, conversationId, path);
  // Opened from an Ask agent card: what that request changed shines once.
  const requestedShine = useRequestedShine(userId, conversationId, path, fetchVersionText);

  const shown = data.document;
  const name =
    shown?.name ??
    data.documents.find((doc) => doc.path === path)?.name ??
    path.slice(path.lastIndexOf("/") + 1);
  const title = documentTitle(name);

  // A refused save opens the dialog (once per conflict), and the version
  // list learns who wrote the version that won.
  const conflictVersion = conflict?.currentVersion ?? null;
  useEffect(() => {
    if (conflictVersion === null) return;
    setConflictOpen(true);
    refreshVersions();
  }, [conflictVersion, refreshVersions]);

  // Ctrl/Cmd+S saves now, wherever the focus is, while this document is open.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isSaveShortcut(event)) return;
      event.preventDefault();
      void flush();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flush]);

  // Ctrl/Cmd+F opens Find while the canvas has the focus (or was the last
  // place clicked); in the chat the browser's own find stays.
  const sectionRef = useRef<HTMLElement>(null);
  const canFind = Boolean(shown) && compare === null;
  useEffect(() => {
    let lastInside = false;
    const onDown = (event: PointerEvent) => {
      lastInside = Boolean(sectionRef.current?.contains(event.target as Node));
    };
    const onKey = (event: KeyboardEvent) => {
      if (!canFind || !isFindShortcut(event)) return;
      const target = event.target as Node | null;
      const inside = target !== null && Boolean(sectionRef.current?.contains(target));
      if (!inside && !(target === document.body && lastInside)) return;
      event.preventDefault();
      setFindOpen(true);
      window.requestAnimationFrame(() => document.getElementById("canvas-find")?.focus());
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [canFind]);

  // Saving is the user's call: an action that would drop unsaved edits
  // (close, another document, restore) asks Save / Discard / Cancel first.
  // Reading an older version or a compare keeps the edits, so needs no ask.
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);
  const guard = (action: () => void) => {
    if (editing.hasUnsavedWork()) setPendingAction(() => action);
    else action();
  };
  const saveAndContinue = async () => {
    const action = pendingAction;
    await flush();
    setPendingAction(null);
    // A failed or refused save stays here; the header shows Retry / Resolve.
    if (action && !editing.hasUnsavedWork()) action();
  };
  const discardAndContinue = () => {
    const action = pendingAction;
    editing.discard();
    setPendingAction(null);
    action?.();
  };

  const leave = (then: () => void) => guard(then);

  // Comments (Phase 4.4).
  const comments = useCanvasComments(userId, conversationId, path);

  // Ask agent (Phase 4.3). `agentEdit` is set from the send until the run it
  // started has ended and the agent's version is loaded.
  const [agentEdit, setAgentEdit] = useState<CanvasAgentEdit | null>(null);
  const [pendingAsk, setPendingAsk] = useState<CanvasAskDraft | null>(null);
  const sawRun = useRef(false);
  const { refreshLatest } = data;

  const sendAsk = async (draft: CanvasAskDraft) => {
    const version = editing.headVersion();
    if (!onAskAgent || version === null) return;
    sawRun.current = false;
    const range = draft.passage.range ?? null;
    const commentId = draft.commentId;
    setAgentEdit({ phase: "sending", range, commentId });
    // The path as the documents API returned it: the bridge checks it is canonical.
    const documentPath = data.latest?.path ?? path;
    const started = await onAskAgent(buildCanvasEdit({ path: documentPath, version, draft }));
    setAgentEdit(started ? { phase: "running", range, commentId } : null);
  };

  const busy = runActive || agentEdit !== null;
  const askNow = (draft: CanvasAskDraft) => {
    // The agent reads the saved document: unsaved edits are saved first, on request.
    if (editing.hasUnsavedWork()) setPendingAsk(draft);
    else void sendAsk(draft);
  };
  const ask: CanvasAskControl | null = onAskAgent
    ? {
        disabledReason: runBlockedReason ?? (busy ? t("ask.waitForReply") : null),
        onAsk: (draft) => {
          if (!busy && !runBlockedReason) askNow(draft);
        },
      }
    : null;

  // `@agent` in a saved comment (plan 44 v2): ask about the thread's passage,
  // with the thread's id. Read through a ref: the comment is saved first, and
  // the ask runs with what is true once it is.
  const resolvePassage = useRef<((anchor: CanvasCommentAnchor) => CanvasAskPassage | null) | null>(
    null,
  );
  const attachPassages = useCallback(
    (resolve: ((anchor: CanvasCommentAnchor) => CanvasAskPassage | null) | null) => {
      resolvePassage.current = resolve;
    },
    [],
  );
  const { toast } = useToast();
  const askFromThreadNow = (thread: CanvasComment, body: string) => {
    if (!onAskAgent || !thread.anchor) return;
    if (runBlockedReason) {
      toast({
        title: t("comments.savedToast"),
        description: t("comments.agentCantReply", { reason: runBlockedReason }),
      });
      return;
    }
    if (busy || editing.headVersion() === null) {
      toast({
        title: t("comments.savedToast"),
        description: t("comments.agentBusy"),
      });
      return;
    }
    // Detached (its text changed) or not on screen: the quote alone, no tint.
    const passage = resolvePassage.current?.(thread.anchor) ?? {
      text: thread.anchor.quote,
      headingPath: [],
      range: null,
    };
    askNow({ passage, instruction: mentionInstruction(body), commentId: thread.id });
  };
  const askFromThread = useRef(askFromThreadNow);
  askFromThread.current = askFromThreadNow;

  const saveAndSend = async () => {
    const draft = pendingAsk;
    await flush();
    setPendingAsk(null);
    // A failed or refused save sends nothing; the header shows Retry / Resolve.
    if (draft && !editing.hasUnsavedWork()) void sendAsk(draft);
  };

  // A run of the conversation ended: the agent may have answered, resolved
  // or started threads (plan 44 v2) — read the comments again — and may have
  // accepted or rejected the user's suggestions on their request: read the
  // set again, and drop what the server no longer holds (an accepted set
  // arrives as the agent's new version, through `revision`).
  const wasRunning = useRef(runActive);
  const { refresh: refreshComments } = comments;
  const { refresh: refreshSuggestions } = pendingSuggestions;
  const { suggestionsCleared } = editing;
  useEffect(() => {
    if (wasRunning.current && !runActive) {
      refreshComments();
      void refreshSuggestions().then((set) => {
        if (set === null) suggestionsCleared();
      });
    }
    wasRunning.current = runActive;
  }, [runActive, refreshComments, refreshSuggestions, suggestionsCleared]);

  // The run ends: load what the agent saved, then unlock. A run never seen
  // going (it ended before this canvas re-rendered) ends the wait anyway.
  useEffect(() => {
    if (!agentEdit) return;
    if (runActive) {
      sawRun.current = true;
      return;
    }
    if (agentEdit.phase !== "running") return;
    let cancelled = false;
    const finish = () => {
      void refreshLatest().finally(() => {
        if (!cancelled) setAgentEdit(null);
      });
    };
    if (sawRun.current) {
      finish();
      return () => {
        cancelled = true;
      };
    }
    const timer = window.setTimeout(finish, 5000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [agentEdit, runActive, refreshLatest]);

  const selectDocument = (next: string) => {
    if (next === path) return;
    leave(() => onSelectPath(next));
  };

  const changeMode = (next: CanvasMode, remember = true) => {
    setMode(next);
    if (remember) saveCanvasMode(userId, layout, next);
  };

  const viewVersion = (version: number) => {
    setCompare(null);
    data.pickVersion(version === data.latest?.version ? null : version);
    if (compact) closePanel();
  };

  const toggleCompare = (version: number) =>
    setCompareSelection((current) =>
      current.includes(version)
        ? current.filter((item) => item !== version)
        : [...current, version].slice(-2),
    );

  const openCompare = () => {
    const [from, to] = [...compareSelection].sort((a, b) => a - b);
    if (from === undefined || to === undefined) return;
    setCompare({ kind: "versions", from, to });
    if (compact) closePanel();
  };

  const restore = (version: number) => guard(() => void restoreNow(version));

  const restoreNow = async (version: number) => {
    setRestoring(true);
    try {
      const markdown = await fetchVersionText(version);
      data.pickVersion(null);
      setCompare(null);
      await editing.restore(markdown);
    } catch {
      // The read failed: nothing was saved; the history stays as it was.
    } finally {
      setRestoring(false);
    }
  };

  const compareConflict = () => {
    if (!conflict) return;
    setConflictOpen(false);
    setCompare({
      kind: "conflict",
      version: conflict.currentVersion,
      theirs: conflict.currentContent,
      mine: editing.currentText(),
    });
  };

  const keepTheirs = () => {
    setConflictOpen(false);
    setCompare(null);
    editing.keepTheirs();
  };

  const keepMine = () => {
    setConflictOpen(false);
    setCompare(null);
    void editing.keepMine();
  };

  const toggleHistory = () => {
    if (!historyOpen) loadVersions();
    setHistoryOpen((open) => !open);
  };

  // The version the user is looking at, saved: the editor's base while
  // editing the latest, else the earlier version on screen. Comments are made
  // on it, and Export reads it.
  const savedVersionShown = (): number | null =>
    data.isLatest ? (editing.headVersion() ?? shown?.version ?? null) : (shown?.version ?? null);

  // The thread whose card is open (null: none), and a nonce that scrolls
  // its passage into view when bumped.
  const [active, setActive] = useState<{ id: string; nonce: number } | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);
  const [placements, setPlacements] = useState<Record<string, CanvasAnchorPlacement> | null>(null);
  const openCard = (id: string) => setActive((current) => ({ id, nonce: current?.nonce ?? 0 }));
  const mentions = onAskAgent !== null;
  const commentControl: CanvasCommentControl = {
    mentions,
    onCreate: (anchor, body) => {
      const version = savedVersionShown();
      if (version === null) return;
      // The new thread's card opens under its mark once it is saved; with
      // `@agent` in it, the agent is asked then.
      void comments.createThread(version, anchor, body).then((saved) => {
        if (!saved) return;
        openCard(saved.id);
        if (mentions && hasAgentMention(body)) askFromThread.current(saved, body);
      });
    },
  };
  const commentAgent: CanvasCommentAgent = {
    mentions,
    workingThreadId: agentEdit?.commentId ?? null,
    ask: (thread, body) => askFromThread.current(thread, body),
  };
  const detached = comments.open.filter((thread) => placements?.[thread.comment.id] === null);
  const otherCount = detached.length + comments.resolved.length;
  const [othersOpen, setOthersOpen] = useState(false);
  // The thread the others card opens on (asked from the chat), until it closes.
  const [othersFocus, setOthersFocus] = useState<string | null>(null);

  // A chat card asked for a thread (plan 44 v2): once the comments and their
  // places are known, open its card under its mark, or — resolved or
  // detached — the document row's card on it.
  const requestedThread = useRequestedThread(path);
  const wanted = requestedThread.request;
  const { clear: clearRequestedThread } = requestedThread;
  useEffect(() => {
    if (!wanted || comments.loading) return;
    const id = wanted.commentId;
    const onLine = comments.open.find((thread) => thread.comment.id === id);
    if (onLine && placements === null) return; // not placed yet
    if (onLine && placements?.[id]) {
      setActive((current) => ({ id, nonce: current?.nonce ?? 0 }));
      setFocusNonce((nonce) => nonce + 1);
    } else if (onLine || comments.resolved.some((thread) => thread.comment.id === id)) {
      setOthersFocus(id);
      setOthersOpen(true);
    }
    clearRequestedThread();
  }, [
    wanted,
    comments.loading,
    comments.open,
    comments.resolved,
    placements,
    clearRequestedThread,
  ]);

  const marks: CanvasCommentMarks = {
    threads: comments.open,
    activeId: active?.id ?? null,
    focusNonce,
    onOpen: (id) => {
      openCard(id);
      setFocusNonce((nonce) => nonce + 1);
    },
    onClose: () => setActive(null),
    renderThreads: (ids) => (
      <CanvasCommentThreads
        threads={comments.open.filter((thread) => ids.includes(thread.comment.id))}
        comments={comments}
      />
    ),
    others:
      otherCount > 0
        ? {
            count: otherCount,
            render: () => (
              <CanvasOtherComments detached={detached} comments={comments} focusId={othersFocus} />
            ),
            open: othersOpen,
            onOpenChange: (open) => {
              setOthersOpen(open);
              if (!open) setOthersFocus(null);
            },
          }
        : null,
    onPlaced: setPlacements,
  };

  // Export (Phase 4.5): a saved version; unsaved edits ask first.
  // deepcode ignore DOMXSS: the export downloads through triggerBrowserDownload: a blob: URL plus the download attribute, no HTML.
  const exporter = useCanvasExport({
    userId,
    conversationId,
    path: data.latest?.path ?? path,
    title,
  });
  // Any saved version exports; unsaved edits never do (the panel says so,
  // with a Save first). Copy as Markdown reads that version's text.
  const exportVersion = (format: CanvasExportFormat, version: number | null) =>
    exporter.run(format, version ?? savedVersionShown());
  const copyMarkdown = async (version: number | null): Promise<boolean> => {
    try {
      const wanted = version ?? savedVersionShown();
      const text =
        wanted === null || wanted === data.latest?.version
          ? (data.latest?.content ?? "")
          : await fetchVersionText(wanted);
      await navigator.clipboard.writeText(text);
      return true;
    } catch (error) {
      toastError(toast, t("export.copyFailed"), error);
      return false;
    }
  };

  const conflictAuthor = conflict ? authorOf(conflict.currentVersion) : null;
  const editingLatest = data.isLatest && save !== null;
  const byline: CanvasBylineValue | null = shown
    ? {
        version: editingLatest ? save.head.version : shown.version,
        author: editingLatest ? save.head.author : shown.author,
        createdAt: (editingLatest && save.head.createdAt) || shown.createdAt,
        isLatest: data.isLatest,
        historyOpen,
        onToggleHistory: toggleHistory,
      }
    : null;

  const view = {
    title,
    compact,
    findOpen,
    outlineOpen,
    onToggleFind: () => setFindOpen((open) => !open),
    onCloseFind: () => setFindOpen(false),
    onToggleOutline: () => setOutlineOpen((open) => !open),
    onCloseOutline: () => setOutlineOpen(false),
    mode,
    onModeChange: changeMode,
    comment: commentControl,
    marks,
  };

  const body = compare ? (
    <CompareBody
      compare={compare}
      userId={userId}
      conversationId={conversationId}
      path={path}
      onClose={() => setCompare(null)}
      onKeepTheirs={keepTheirs}
      onKeepMine={keepMine}
    />
  ) : shown && byline ? (
    <>
      {data.isLatest ? null : (
        <CanvasVersionBanner version={shown.version} onShowLatest={() => data.pickVersion(null)} />
      )}
      {data.isLatest && editing.incoming ? (
        <CanvasIncomingBanner
          version={editing.incoming.version}
          byAgent={editing.incoming.author === "agent"}
          onReview={editing.reviewIncoming}
        />
      ) : null}
      {data.isLatest && stale ? (
        <>
          <CanvasStaleSuggestionsBanner
            version={stale.baseVersion}
            onDiscard={() => void editing.discardStale()}
          />
          {/* The suggestions over the version they were made on, to read and re-apply by hand. */}
          <CanvasDocumentView
            key={`stale-${stale.baseVersion}`}
            {...view}
            markdown={stale.base}
            proposed={stale.proposed}
            byline={{
              ...byline,
              version: stale.baseVersion,
              author: authorOf(stale.baseVersion) ?? byline.author,
              isLatest: false,
            }}
            canEdit={false}
            marks={null}
            comment={null}
          />
        </>
      ) : data.isLatest && !editing.source ? (
        // The pending suggestions are being read: the editor waits for them.
        <CanvasSkeleton />
      ) : data.isLatest && editing.source ? (
        <CanvasDocumentView
          key={`edit-${editing.source.key}`}
          {...view}
          markdown={editing.source.markdown}
          proposed={editing.source.proposed ?? null}
          onDecided={() => void flush()}
          shineFrom={editing.source.previous ?? null}
          shineTexts={requestedShine}
          byline={byline}
          canEdit
          onAttach={editing.attach}
          onEdited={editing.edited}
          ask={ask}
          agentEdit={agentEdit}
          agentWriting={agentWriting}
          onAttachPassages={attachPassages}
        />
      ) : (
        <CanvasDocumentView
          key={`${shown.path}@${shown.version}`}
          {...view}
          markdown={shown.content}
          byline={byline}
          canEdit={false}
        />
      )}
    </>
  ) : data.gone ? (
    <CanvasGone onPreviewFile={onPreviewFile} onClose={onClose} />
  ) : data.errorMessage ? (
    <CanvasError message={data.errorMessage} onRetry={data.retry} />
  ) : (
    <CanvasSkeleton />
  );

  return (
    <CanvasCommentAgentContext.Provider value={commentAgent}>
      <section
        ref={sectionRef}
        aria-label={t("document.label", { title })}
        className="relative flex h-full min-h-0 w-full flex-col bg-background"
      >
        <CanvasHeader
          title={title}
          documents={data.documents}
          activePath={path}
          showOutlineToggle={compact}
          showFullscreenToggle={canToggleFullscreen}
          fullscreen={fullscreen}
          canFind={Boolean(shown)}
          status={
            agentEdit || (agentWriting && data.isLatest) ? (
              <CanvasAgentEditingStatus compact={compact} />
            ) : save ? (
              <CanvasSaveStatus
                status={save.status}
                errorMessage={save.errorMessage}
                compact={compact}
                saveShortcut={isApplePlatform() ? "⌘S" : "Ctrl+S"}
                onSave={() => void flush()}
                onRetry={() => void flush()}
                onResolveConflict={() => setConflictOpen(true)}
              />
            ) : null
          }
          exportMenu={
            <CanvasExportPanel
              title={title}
              disabled={!shown}
              defaultVersion={savedVersionShown()}
              latestVersion={data.latest?.version ?? null}
              versions={data.versions}
              versionsLoading={data.versionsLoading}
              onLoadVersions={data.loadVersions}
              pending={exporter.pending}
              unsaved={Boolean(save && save.status !== "saved")}
              onSaveFirst={flush}
              onExport={exportVersion}
              onCopyMarkdown={copyMarkdown}
            />
          }
          onSelectDocument={selectDocument}
          onToggleOutline={() => setOutlineOpen((open) => !open)}
          onToggleFullscreen={onToggleFullscreen}
          onClose={() => leave(onClose)}
        />

        {/* A row: on desktop the history takes its own column, so the document
          and a compare narrow beside it. A container: where both do not fit,
          the history lies over the document instead (CanvasHistory). */}
        <div className="relative flex min-h-0 flex-1 [container-type:inline-size]">
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">{body}</div>
          <CanvasHistory
            open={historyOpen}
            compact={compact}
            versions={data.versions}
            loading={data.versionsLoading}
            shownVersion={compare?.kind === "versions" ? null : (shown?.version ?? null)}
            compareSelection={compareSelection}
            restoring={restoring}
            canRestore={save?.status !== "conflict"}
            onView={viewVersion}
            onToggleCompare={toggleCompare}
            onCompare={openCompare}
            onRestore={(version) => void restore(version)}
            onClose={closePanel}
          />
        </div>

        <CanvasUnsavedDialog
          open={pendingAction !== null}
          title={title}
          onCancel={() => setPendingAction(null)}
          onSave={saveAndContinue}
          onDiscard={discardAndContinue}
        />

        <CanvasUnsavedDialog
          open={pendingAsk !== null}
          title={title}
          purpose="send"
          onCancel={() => setPendingAsk(null)}
          onSave={saveAndSend}
        />

        {conflict ? (
          <CanvasConflictDialog
            open={conflictOpen}
            version={conflict.currentVersion}
            byAgent={conflictAuthor === null ? null : conflictAuthor === "agent"}
            onOpenChange={setConflictOpen}
            onCompare={compareConflict}
            onKeepTheirs={keepTheirs}
            onKeepMine={keepMine}
          />
        ) : null}
      </section>
    </CanvasCommentAgentContext.Provider>
  );
}

/** The compare view's data: two versions' texts, or the conflict's two texts. */
function CompareBody({
  compare,
  userId,
  conversationId,
  path,
  onClose,
  onKeepTheirs,
  onKeepMine,
}: {
  compare: CanvasCompareState;
  userId: string;
  conversationId: string;
  path: string;
  onClose: () => void;
  onKeepTheirs: () => void;
  onKeepMine: () => void;
}) {
  const { t } = useTranslation("canvas");
  const versions = compare.kind === "versions";
  const before = useCanvasVersionText(userId, conversationId, path, versions ? compare.from : null);
  const after = useCanvasVersionText(userId, conversationId, path, versions ? compare.to : null);

  if (compare.kind === "conflict") {
    return (
      <CanvasCompareView
        fromLabel={t("compare.theirs", { version: compare.version })}
        toLabel={t("compare.yourUnsaved")}
        before={compare.theirs}
        after={compare.mine}
        onClose={onClose}
        actions={
          <>
            <Button size="sm" variant="outline" onClick={onKeepTheirs}>
              {t("conflict.keepTheirs")}
            </Button>
            <Button size="sm" onClick={onKeepMine}>
              {t("conflict.keepMine")}
            </Button>
          </>
        }
      />
    );
  }
  return (
    <CanvasCompareView
      fromLabel={t("versions.short", { version: compare.from })}
      toLabel={t("versions.short", { version: compare.to })}
      before={before}
      after={after}
      onClose={onClose}
    />
  );
}
