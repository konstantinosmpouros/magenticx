import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  cancelInferenceRun,
  connectInferenceStream,
  getActiveInferenceRuns,
  resumeInferenceRun,
  startInference,
  startInferenceOrQueue,
  type ResumeInferenceRunBody,
} from "@/shared/lib/api";
import { i18n } from "@/shared/lib/i18n";
import { toastError } from "@/shared/lib/toast";
import { sortByUpdatedAtDesc } from "@/shared/lib/utils";
import {
  dropDecision,
  isDecisionInFlight as decisionInFlightAt,
  markDecisionSent,
  nextDecisionDeadline,
  pruneExpiredDecisions,
  settleDecisionsForRun,
  type DecisionsInFlight,
} from "./decisionsInFlight";
import { pendingTimelineInterrupts, timelineThoughtStrings } from "./timeline";
import { createFrameScheduler, type FrameScheduler } from "./frameScheduler";
import {
  foldRunSnapshot,
  isActiveRun,
  mergeRunEvent,
  nextLiveThinkingState,
  patchMessage,
  patchRowById,
  runHasAgentSignal,
  runThoughts,
} from "./runState";
import type {
  ConversationDetail,
  ConversationSummary,
  InferenceRun,
  InferenceRunEvent,
  InferenceStartOutcome,
  InferenceStartRequest,
  InferenceStartResponse,
  MessageOut,
  ThinkingState,
  ToastFn,
} from "@/shared/lib/types";

/** A conversation summary from a run frame, with the run's live flags applied. */
type ResolvedSummary = ConversationSummary & { activeRunId: string | null; isStreaming: boolean; isWaiting: boolean };

type UseInferenceRunsOptions = {
  userId: string | null;
  currentConversationId?: string | null;
  currentActiveRunId?: string | null;
  setConversations: Dispatch<SetStateAction<ConversationSummary[]>>;
  setCurrentConversation: Dispatch<SetStateAction<ConversationDetail | null>>;
  setThinkingState: (updater: any) => void;
  setShowAiTransition?: (value: boolean) => void;
  toast: ToastFn;
};

export function useInferenceRuns({
  userId,
  currentConversationId,
  currentActiveRunId,
  setConversations,
  setCurrentConversation,
  setThinkingState,
  setShowAiTransition,
  toast,
}: UseInferenceRunsOptions) {
  const [runsByConversation, setRunsByConversation] = useState<Record<string, InferenceRun>>({});
  // Approvals whose decision the bridge accepted (200) but whose
  // BRIDGE_HITL_RESOLVED marker has not arrived: shown as "Decision sent" for
  // a bounded window, never hidden for good (see decisionsInFlight.ts).
  const [decisionsInFlight, setDecisionsInFlight] = useState<DecisionsInFlight>(() => new Map());
  const controllersRef = useRef<Record<string, AbortController>>({});
  // Mirror of runsByConversation so incremental "events" frames fold onto the
  // latest run state synchronously — WS callbacks arrive in order and must
  // not race React's async state updates.
  const runsRef = useRef<Record<string, InferenceRun>>({});
  const currentConversationIdRef = useRef<string | null | undefined>(currentConversationId);
  // This screen's latest start, until its answer is taken in (`startSettled`).
  const latestStartRef = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    currentConversationIdRef.current = currentConversationId;
  }, [currentConversationId]);

  /**
   * Hand one conversation's run state to React: the run map, its sidebar row,
   * the open conversation and the thinking state. Called once per animation
   * frame for ordinary token frames, and at once for anything that changes
   * what the user must see or answer (see `applyRunEvent`).
   */
  const publishRun = useCallback(
    (run: InferenceRun, message: MessageOut | null, resolvedSummary: ResolvedSummary | null) => {
      const active = isActiveRun(run);
      setRunsByConversation(runsRef.current);

      // Each setter keeps its previous value when the frame changes nothing it
      // holds: most frames are one more token, and a new list or object here
      // re-rendered the sidebar and the shell on every token (plan 45).
      if (resolvedSummary) {
        setConversations((prev) => patchRowById(prev, resolvedSummary.id, resolvedSummary));
      } else {
        setConversations((prev) => {
          // Its end can come after the next one began: the sidebar hears of runs on its own stream.
          const shown = prev.find((row) => row.id === run.conversationId)?.activeRunId;
          if (!active && shown && shown !== run.id) return prev;
          return patchRowById(prev, run.conversationId, {
            activeRunId: active ? run.id : null,
            isStreaming: active,
            isWaiting: active && pendingTimelineInterrupts(run.timeline).length > 0,
          });
        });
      }

      setCurrentConversation((prev) => {
        if (!prev || prev.id !== run.conversationId) {
          return prev;
        }
        if (
          !message &&
          !resolvedSummary &&
          prev.activeRunId === (active ? run.id : null) &&
          Boolean(prev.isStreaming) === active
        ) {
          return prev;
        }
        const nextMessages = message ? patchMessage(prev.messages ?? [], message) : prev.messages;
        return {
          ...prev,
          ...(resolvedSummary
            ? {
                title: resolvedSummary.title ?? prev.title,
                updated_at: new Date(resolvedSummary.updated_at),
                activeRunId: resolvedSummary.activeRunId ?? null,
                isStreaming: Boolean(resolvedSummary.isStreaming),
              }
            : {
                activeRunId: active ? run.id : null,
                isStreaming: active,
              }),
          messages: nextMessages,
        };
      });

      if (run.conversationId === currentConversationIdRef.current) {
        const thoughts =
          message?.thinking ??
          (run.timeline ? timelineThoughtStrings(run.timeline) : (run.thinking ?? []));
        // "First real signal" = the agent has actually started doing something:
        // a timeline block (thinking/tool/content), a thought, a pending HITL
        // interrupt, or the run reaching a terminal state. The /start snapshot
        // alone is NOT a signal — until one arrives the transition dot keeps
        // pulsing under the user's message and no thinking UI is shown.
        const hasAgentSignal = !active || runHasAgentSignal(run, thoughts);
        // Symmetric on purpose. This used to only ever turn the dot OFF, which
        // left `showAiTransition` owned solely by the local send/edit/retry
        // paths — so a run this client did not START had no way to switch it on.
        // Rejoining a run in its pre-signal phase (hard refresh, re-login, a
        // second tab, or just navigating back) therefore rendered nothing at all
        // under the user's message until the agent's first event arrived.
        setShowAiTransition?.(!hasAgentSignal);
        setThinkingState((prev: ThinkingState | null) => {
          if (!active && (!prev || prev.messageId !== run.assistantMessageId)) {
            return prev;
          }
          if (!active) {
            return prev
              ? {
                  ...prev,
                  thoughts,
                  isActive: false,
                  isDone: true,
                  endTime: prev.endTime ?? Date.now(),
                }
              : null;
          }
          if (!hasAgentSignal) {
            // Still in the transition phase. A lingering done-state from a
            // PREVIOUS run must be dropped here: retry/edit switch the view to a
            // new sibling branch, and the old state's branchPath would fail the
            // transition dot's branch-visibility check and hide it. Null state
            // (no branchPath) always passes, so the dot shows on the new branch.
            return prev && prev.messageId === run.assistantMessageId ? prev : null;
          }
          return nextLiveThinkingState(prev, {
            messageId: run.assistantMessageId,
            thoughts,
            currentThoughtIndex: Math.max(0, thoughts.length - 1),
            isActive: true,
            isDone: false,
            startTime: run.startedAt.getTime(),
            branchPath: [...run.messagePath],
          });
        });
      }
    },
    [setConversations, setCurrentConversation, setShowAiTransition, setThinkingState],
  );

  // Conversations folded since the last publish, published together on the
  // next animation frame (plan 45, Phase 3).
  const pendingPublishRef = useRef<Set<string>>(new Set());
  // Each conversation's pending approvals at its last fold, to spot a change.
  const pendingInterruptKeysRef = useRef<Record<string, string>>({});
  const publishRunRef = useRef(publishRun);
  publishRunRef.current = publishRun;
  const frameSchedulerRef = useRef<FrameScheduler | null>(null);
  if (frameSchedulerRef.current === null) {
    frameSchedulerRef.current = createFrameScheduler(() => {
      const conversationIds = [...pendingPublishRef.current];
      pendingPublishRef.current.clear();
      for (const conversationId of conversationIds) {
        const latest = runsRef.current[conversationId];
        // Gone = it ended, and the end was published at once.
        if (latest) publishRunRef.current(latest, null, null);
      }
    });
  }
  useEffect(() => () => frameSchedulerRef.current?.cancel(), []);

  /**
   * Fold one stream frame (or a start/cancel/resume answer) into the run.
   *
   * Every frame is folded here, synchronously and in order — nothing is
   * dropped, merged or reordered; each thinking delta lands in the timeline.
   * What waits is only the hand-off to React: an ordinary token frame marks
   * its conversation for the next animation frame, so a burst of tokens costs
   * one render instead of one each. A frame that changes what the user must
   * see or answer is published at once: a snapshot, terminal or update frame,
   * one carrying a message or a summary, the first frame of a run, a status
   * change, the run ending, or a change in its pending approvals.
   */
  const applyRunEvent = useCallback(
    (event: InferenceRunEvent) => {
      const { message, summary } = event;
      const previous = runsRef.current[event.run.conversationId];
      const run = mergeRunEvent(previous, event);
      const active = isActiveRun(run);
      const resolvedSummary: ResolvedSummary | null = summary
        ? {
            ...summary,
            activeRunId: active ? (summary.activeRunId ?? run.id) : null,
            isStreaming: active,
            isWaiting: active && pendingTimelineInterrupts(run.timeline).length > 0,
          }
        : null;

      {
        const next = { ...runsRef.current };
        if (active) {
          next[run.conversationId] = run;
        } else {
          delete next[run.conversationId];
        }
        runsRef.current = next;
      }

      // The event log is the truth about a sent decision: resolved there (or
      // the run ended) → stop saying "Decision sent"; still streaming → the
      // marker may yet come, keep waiting. Settled on every frame, not per
      // animation frame: it is a no-op unless a decision is waiting, and its
      // deadline must follow the frame's own arrival time.
      const pendingInterruptIds = pendingTimelineInterrupts(run.timeline).map((item) => item.id);
      const progress = {
        runId: run.id,
        active,
        pendingInterruptIds,
        streamed: event.type === "events" && (event.events?.length ?? 0) > 0,
      };
      setDecisionsInFlight((prev) => settleDecisionsForRun(prev, progress, Date.now()));

      const interruptKey = `${run.id}:${pendingInterruptIds.join("|")}`;
      const interruptsChanged =
        pendingInterruptKeysRef.current[run.conversationId] !== interruptKey;
      pendingInterruptKeysRef.current[run.conversationId] = interruptKey;

      const urgent =
        event.type !== "events" ||
        Boolean(message) ||
        Boolean(resolvedSummary) ||
        !active ||
        !previous ||
        previous.id !== run.id ||
        previous.status !== run.status ||
        interruptsChanged;

      if (urgent) {
        pendingPublishRef.current.delete(run.conversationId);
        publishRun(run, message ?? null, resolvedSummary);
      } else {
        pendingPublishRef.current.add(run.conversationId);
        frameSchedulerRef.current?.schedule();
      }

      if (!active) {
        delete pendingInterruptKeysRef.current[run.conversationId];
        // Terminal run — the one non-abort stop condition. Drop the observer and
        // any pending re-observe so nothing reattaches to a finished run.
        controllersRef.current[run.id]?.abort();
        delete controllersRef.current[run.id];
        window.clearTimeout(reobserveTimersRef.current[run.id]);
        delete reobserveTimersRef.current[run.id];
        delete reobserveAttemptsRef.current[run.id];
      }
    },
    [publishRun],
  );

  // Self-reference for the clean-resolve retry below — a useCallback cannot
  // list itself as a dependency.
  const observeRunIdRef = useRef<(runId?: string | null) => void>(() => {});

  // Re-observe attempts per run, so a run that keeps failing backs off instead
  // of hot-looping. Cleared whenever a socket connects or the run goes terminal.
  const reobserveAttemptsRef = useRef<Record<string, number>>({});
  const reobserveTimersRef = useRef<Record<string, number>>({});

  const observeRunId = useCallback(
    (runId?: string | null) => {
      if (!userId || !runId || controllersRef.current[runId]) {
        return;
      }
      const controller = new AbortController();
      controllersRef.current[runId] = controller;

      /**
       * Re-attach unless the run is genuinely over.
       *
       * The invariant: while a conversation is open and its run is active, the
       * client keeps trying to follow it, full stop. It stops for exactly four
       * reasons — the run reached a terminal state, the user stopped it, the
       * user navigated away, or the conversation changed. The last three all
       * arrive as an abort on the controller.
       *
       * Anything else (socket drop, proxy hiccup, sleeping laptop, a server
       * error) is transient by definition, because the run is server-owned and
       * durable: it is still executing whether or not we are listening. Giving
       * up used to leave the UI showing a stale approval prompt for a run that
       * had long since moved on, and the only recovery was a manual refresh.
       */
      const scheduleReobserve = (reason: "closed" | "error") => {
        if (controller.signal.aborted) return;
        const current = Object.values(runsRef.current).find((run) => run.id === runId);
        if (!current || !isActiveRun(current)) {
          delete reobserveAttemptsRef.current[runId];
          return;
        }
        const attempt = (reobserveAttemptsRef.current[runId] ?? 0) + 1;
        reobserveAttemptsRef.current[runId] = attempt;
        // Cap the delay rather than the attempt count — never stop retrying.
        const delay = reason === "closed" ? 1000 : Math.min(1000 * 2 ** (attempt - 1), 30_000);
        window.clearTimeout(reobserveTimersRef.current[runId]);
        reobserveTimersRef.current[runId] = window.setTimeout(() => {
          delete reobserveTimersRef.current[runId];
          observeRunIdRef.current(runId);
        }, delay);
      };

      void connectInferenceStream(userId, runId, applyRunEvent, controller.signal)
        .then(() => {
          // Without this delete a cleanly-resolved run could never be
          // re-observed — the guard above would see the stale controller.
          delete controllersRef.current[runId];
          if (controller.signal.aborted) return;
          // The socket closed but the run is still active in state — the
          // terminal payload never landed. The server answers a finished run
          // with its DB snapshot, so re-observing converges either way.
          scheduleReobserve("closed");
        })
        .catch((error: unknown) => {
          delete controllersRef.current[runId];
          if ((error as { name?: string })?.name === "AbortError") {
            delete reobserveAttemptsRef.current[runId];
            return;
          }
          // Deliberately no toast here: this is now a retry, not a failure, and
          // the run continues regardless. A permanently-dead session still
          // surfaces via emitUnauthorized() inside the socket client.
          scheduleReobserve("error");
        });
    },
    [applyRunEvent, userId],
  );

  useEffect(() => {
    observeRunIdRef.current = observeRunId;
  }, [observeRunId]);

  const observeRun = useCallback(
    (run: InferenceRun) => {
      observeRunId(run.id);
    },
    [observeRunId],
  );

  /**
   * Take in a run the agent started in another conversation, as one of the
   * user's own. It is listened to once its conversation is opened.
   */
  const followRun = useCallback(
    (run: InferenceRun) => {
      if (!isActiveRun(run)) return;
      applyRunEvent({ type: "snapshot", run });
      if (run.conversationId === currentConversationIdRef.current) observeRunId(run.id);
    },
    [applyRunEvent, observeRunId],
  );

  /**
   * Listen to the open conversation's run only. Each stream is a connection
   * held open, and over HTTP/1.1 a browser allows six per site for all its
   * tabs: with one per running conversation, a few windows used them up and the
   * conversation just opened stayed empty, its approval card too, until another
   * run ended. The other rows follow from the person's stream (`useLiveSidebar`).
   *
   * What was folded stays, so coming back shows it at once; the new stream then
   * starts with a whole snapshot. Before the effect below, which starts it.
   */
  useEffect(() => {
    const openRunId = currentConversationId ? runsRef.current[currentConversationId]?.id : undefined;
    for (const [runId, controller] of Object.entries(controllersRef.current)) {
      if (runId === openRunId) continue;
      controller.abort();
      delete controllersRef.current[runId];
    }
    for (const [runId, timer] of Object.entries(reobserveTimersRef.current)) {
      if (runId === openRunId) continue;
      window.clearTimeout(timer);
      delete reobserveTimersRef.current[runId];
      delete reobserveAttemptsRef.current[runId];
    }
  }, [currentConversationId]);

  // A run that ended while its conversation was closed: this screen did not hear
  // it, and the conversation, read again on opening, no longer names it.
  useEffect(() => {
    if (!currentConversationId) return;
    const held = runsRef.current[currentConversationId];
    if (!held || held.id === currentActiveRunId || controllersRef.current[held.id]) return;
    const next = { ...runsRef.current };
    delete next[currentConversationId];
    runsRef.current = next;
    setRunsByConversation(next);
  }, [currentActiveRunId, currentConversationId]);

  useEffect(() => {
    if (currentActiveRunId) {
      // Paint the transition dot from the conversation detail, which reports
      // `activeRunId` well before `getActiveInferenceRuns` and the stream
      // handshake resolve. Waiting for the socket's snapshot frame is what left
      // a refresh showing empty space under the user's message for a beat.
      //
      // Only when we hold no evidence to the contrary: if a folded run for this
      // conversation is already in hand and has emitted something, this is a
      // reconnect mid-answer, not a fresh pre-signal run. Either way the snapshot
      // lands moments later and `applyRunEvent` reconciles.
      const conversationId = currentConversationIdRef.current;
      const known = conversationId ? runsRef.current[conversationId] : undefined;
      if (!known || !runHasAgentSignal(known, runThoughts(known))) {
        setShowAiTransition?.(true);
      }
    }
    observeRunId(currentActiveRunId);
  }, [currentActiveRunId, observeRunId, setShowAiTransition]);

  useEffect(() => {
    if (!userId) {
      runsRef.current = {};
      setRunsByConversation({});
      Object.values(controllersRef.current).forEach((controller) => controller.abort());
      controllersRef.current = {};
      Object.values(reobserveTimersRef.current).forEach((id) => window.clearTimeout(id));
      reobserveTimersRef.current = {};
      reobserveAttemptsRef.current = {};
      return;
    }

    let cancelled = false;
    void getActiveInferenceRuns(userId)
      .then((runs) => {
        if (cancelled) return;
        const activeRunsByConversation = new Map(
          runs.filter(isActiveRun).map((run) => [run.conversationId, run]),
        );
        setConversations((prev) =>
          prev.map((conversation) => {
            const run = activeRunsByConversation.get(conversation.id);
            return run
              ? {
                  ...conversation,
                  activeRunId: run.id,
                  isStreaming: true,
                  isWaiting: (run.pendingInterrupts ?? 0) > 0,
                }
              : { ...conversation, activeRunId: null, isStreaming: false };
          }),
        );
        setCurrentConversation((prev) => {
          if (!prev) return prev;
          const run = activeRunsByConversation.get(prev.id);
          return run
            ? { ...prev, activeRunId: run.id, isStreaming: true }
            : { ...prev, activeRunId: null, isStreaming: false };
        });
        {
          const next: Record<string, InferenceRun> = {};
          for (const run of runs) {
            if (isActiveRun(run)) {
              // These carry no event log mid-run. The open conversation's
              // stream may have brought it already, so what it folded stays.
              const held = runsRef.current[run.conversationId];
              next[run.conversationId] = held?.id === run.id ? held : foldRunSnapshot(run);
            }
          }
          runsRef.current = next;
          setRunsByConversation(next);
        }
      })
      .catch((error) => {
        if (cancelled) return;
        console.error("Failed to hydrate active inference runs:", error);
      });

    return () => {
      cancelled = true;
      Object.values(controllersRef.current).forEach((controller) => controller.abort());
      controllersRef.current = {};
      Object.values(reobserveTimersRef.current).forEach((id) => window.clearTimeout(id));
      reobserveTimersRef.current = {};
      reobserveAttemptsRef.current = {};
    };
  }, [setConversations, setCurrentConversation, userId]);

  /**
   * Reattach the moment the browser can talk again.
   *
   * A backgrounded tab is throttled and a sleeping machine runs no timers at
   * all, so the backoff above can be mid-wait — or the socket can have died
   * without us noticing — exactly when the user returns and expects the live
   * view. Waking on `visibilitychange` and `online` closes that window: any
   * active run without a live observer is re-attached immediately, and
   * `observeRunId` no-ops for runs that already have one.
   */
  useEffect(() => {
    if (!userId) return;
    const reattach = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      for (const run of Object.values(runsRef.current)) {
        if (isActiveRun(run) && !controllersRef.current[run.id]) {
          window.clearTimeout(reobserveTimersRef.current[run.id]);
          delete reobserveTimersRef.current[run.id];
          reobserveAttemptsRef.current[run.id] = 0;
          observeRunIdRef.current(run.id);
        }
      }
    };
    document.addEventListener("visibilitychange", reattach);
    window.addEventListener("online", reattach);
    window.addEventListener("focus", reattach);
    return () => {
      document.removeEventListener("visibilitychange", reattach);
      window.removeEventListener("online", reattach);
      window.removeEventListener("focus", reattach);
    };
  }, [userId]);

  /**
   * Take a started run into the views: the sidebar row, the open conversation
   * (the server detail replaces the optimistic one), the run itself, and its
   * observer. Shared by a plain start and a queue-aware start that started.
   */
  const adoptStartResponse = useCallback(
    (response: InferenceStartResponse) => {
      setConversations((prev) => {
        // A private conversation must never enter the sidebar list. Every bridge
        // listing endpoint filters `is_private`, so a row inserted here is a
        // phantom: it appears the moment the first message is sent and vanishes
        // on the next refresh. Filter rather than skip, so a conversation that is
        // switched to private while listed is removed too.
        if (response.summary.isPrivate) {
          return prev.filter((conversation) => conversation.id !== response.summary.id);
        }
        const found = prev.some((conversation) => conversation.id === response.summary.id);
        const next = found
          ? prev.map((conversation) =>
              conversation.id === response.summary.id ? response.summary : conversation,
            )
          : [response.summary, ...prev];
        // A message in a nested conversation moves its parent up, as the bridge does.
        const { nestedParentId, updated_at } = response.summary;
        return sortByUpdatedAtDesc(
          nestedParentId ? patchRowById(next, nestedParentId, { updated_at }) : next,
        );
      });
      setCurrentConversation((prev) => {
        // Empty id = the optimistic conversation shell created by the send flow
        // for a brand-new chat — always replace it with the real server detail.
        if (!prev || !prev.id || prev.id === response.detail.id) {
          return response.detail;
        }
        return prev;
      });
      applyRunEvent({
        type: "snapshot",
        run: response.run,
        message: response.message,
        summary: response.summary,
      });
      // Not when the user has opened another conversation meanwhile.
      const openId = currentConversationIdRef.current;
      if (!openId || openId === response.run.conversationId) observeRun(response.run);
    },
    [applyRunEvent, observeRun, setConversations, setCurrentConversation],
  );

  const beginRun = useCallback(
    async (request: InferenceStartRequest): Promise<InferenceStartResponse> => {
      if (!userId) {
        throw new Error("Not authenticated.");
      }
      const started = startInference(userId, request).then((response) => {
        adoptStartResponse(response);
        return response;
      });
      latestStartRef.current = started.catch(() => undefined);
      return started;
    },
    [adoptStartResponse, userId],
  );

  /**
   * Send while the conversation may have a run going (plan 41 §3.6): the
   * bridge either starts the run (taken in exactly like `beginRun`) or holds
   * the message in the conversation's queue.
   */
  const beginOrQueueRun = useCallback(
    async (request: InferenceStartRequest): Promise<InferenceStartOutcome> => {
      if (!userId) {
        throw new Error("Not authenticated.");
      }
      const started = startInferenceOrQueue(userId, request).then((outcome) => {
        if (!outcome.queued) adoptStartResponse(outcome.response);
        return outcome;
      });
      latestStartRef.current = started.catch(() => undefined);
      return started;
    },
    [adoptStartResponse, userId],
  );

  /**
   * Resolves once this screen's start on its way, if any, has been answered and
   * its messages are in. The conversation channel announces this screen's own
   * runs too, possibly before that answer.
   */
  const startSettled = useCallback(() => latestStartRef.current, []);

  const stopRun = useCallback(
    async (runId?: string | null) => {
      if (!userId || !runId) return;
      const run = await cancelInferenceRun(userId, runId);
      applyRunEvent({ type: "update", run });
    },
    [applyRunEvent, userId],
  );

  const resumeRun = useCallback(
    async (runId: string, body: ResumeInferenceRunBody) => {
      if (!userId) throw new Error("Not authenticated.");
      // Keyed by interruptId — every HITL in a conversation shares the same
      // thread_id, so threadId would mark every subsequent interrupt as already
      // resolved and the modal would never re-open for the next one.
      const interruptId = body.interruptId;
      // We deliberately do NOT optimistically mark the decision sent here — the
      // takeover filters its approvals by it, so an optimistic flip would
      // unmount the card mid-click and steal the spinner feedback. Mark it only
      // after the bridge accepted it, and only as "sent": it counts as applied
      // once the run's BRIDGE_HITL_RESOLVED marker arrives.
      let run;
      try {
        run = await resumeInferenceRun(userId, runId, body);
      } catch (error) {
        // The approval must stay actionable: forget any earlier "sent" state
        // so its card shows again.
        if (interruptId) setDecisionsInFlight((prev) => dropDecision(prev, runId, interruptId));
        // Surface as a toast, not only as the takeover's inline error: the
        // takeover may unmount (a stale approval usually means the run moved
        // on), taking its inline message with it. A 409 carries the bridge's
        // reason — not pending any more, or a different decision already
        // received — which is what the user needs to read.
        const conflict = (error as { status?: number } | null)?.status === 409;
        toastError(toast, i18n.t("inference:toasts.decisionFailed"), error, {
          ...(conflict
            ? {}
            : {
                description: i18n.t("inference:toasts.decisionStale"),
              }),
        });
        throw error;
      }
      applyRunEvent({ type: "update", run });
      if (interruptId) {
        setDecisionsInFlight((prev) => markDecisionSent(prev, runId, interruptId, Date.now()));
      }
    },
    [applyRunEvent, toast, userId],
  );

  // A sent decision whose window ran out shows its approval again: re-render
  // when the earliest window closes.
  useEffect(() => {
    const deadline = nextDecisionDeadline(decisionsInFlight);
    if (deadline === null) return undefined;
    const timer = window.setTimeout(
      () => setDecisionsInFlight((prev) => pruneExpiredDecisions(prev, Date.now())),
      Math.max(0, deadline - Date.now()) + 50,
    );
    return () => window.clearTimeout(timer);
  }, [decisionsInFlight]);

  const isDecisionInFlight = useCallback(
    (runId: string, interruptId: string) =>
      decisionInFlightAt(decisionsInFlight, runId, interruptId, Date.now()),
    [decisionsInFlight],
  );

  // Derive the branch-selections map that places the active run's
  // assistantMessageId on the visible path. Branches are picked by index of
  // sibling under each parent, so we walk run.messagePath and record the
  // chosen index at every fork. Returns null when there's no active run, or
  // when the messagePath can't be reconciled with the messages list (e.g.
  // out-of-sync state — the existing branchSelections are left untouched).
  // ``__root__`` matches the rootKey used by useBranchingHandlers.
  const deriveBranchSelectionsForActiveRun = useCallback(
    (detail: ConversationDetail | null): Record<string, number> | null => {
      if (!detail) return null;
      const liveRun = runsByConversation[detail.id];
      if (!liveRun || !isActiveRun(liveRun)) return null;
      const messagePath = liveRun.messagePath ?? [];
      if (!messagePath.length) return null;
      const messages = detail.messages ?? [];
      if (!messages.length) return null;
      const byParent = new Map<string | null, MessageOut[]>();
      for (const message of messages) {
        const key = message.parentMessageId ?? null;
        if (!byParent.has(key)) byParent.set(key, []);
        byParent.get(key)!.push(message);
      }
      const result: Record<string, number> = {};
      let parentId: string | null = null;
      for (const stepId of messagePath) {
        const siblings = byParent.get(parentId) ?? [];
        const index = siblings.findIndex((message) => message.id === stepId);
        if (index < 0) return null;
        result[parentId ?? "__root__"] = index;
        parentId = stepId;
      }
      return result;
    },
    [runsByConversation],
  );

  return {
    beginRun,
    beginOrQueueRun,
    startSettled,
    followRun,
    stopRun,
    resumeRun,
    isDecisionInFlight,
    deriveBranchSelectionsForActiveRun,
    getRunForConversation: useCallback(
      (conversationId?: string | null) =>
        conversationId ? (runsByConversation[conversationId] ?? null) : null,
      [runsByConversation],
    ),
    isConversationStreaming: useCallback(
      (conversationId?: string | null) =>
        Boolean(conversationId && isActiveRun(runsByConversation[conversationId])),
      [runsByConversation],
    ),
  };
}
