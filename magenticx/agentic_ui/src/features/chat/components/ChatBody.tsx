import React from "react";
import { useTranslation } from "react-i18next";
import { useReducedMotion } from "framer-motion";
import { ScrollArea } from "@/shared/ui/scroll-area";
import { ArrowDown } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type {
  Agent,
  EditAttachments,
  MessageOut,
  RunTimeline,
  ThinkingState,
} from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import type { AttachmentLike } from "./message_parts/MessageAttachments";
import { ChatMessage } from "./ChatMessage";
import { AiTransitionIndicator } from "./AiTransitionIndicator";
import { CompactionMarker } from "./message_parts/ConversationMarkers";
import { ConversationRail } from "./message_parts/ConversationRail";
import { LivePlan } from "./plan/LivePlan";
import { TaskNoticeRow } from "./message_parts/TaskNoticeRow";
import { TaskSidePanel } from "./message_parts/TaskSidePanel";

import { HEADER_UNDERLAP, findStreamAnchor, spotWithContent, streamScrollTarget } from "@/features/chat/lib/streamScroll";
import { isMessageNotice } from "@/features/chat/lib/agentTalk";
import { groupAnswers } from "@/features/chat/lib/answerGroups";
import { workingPlan } from "@/features/chat/lib/conversationPlans";
import { useWorkedGroups } from "@/features/chat/hooks/useWorkedGroups";
import { useMessageDeepLink } from "@/features/chat/hooks/useMessageDeepLink";
import { useStableHandlers } from "@/shared/hooks/useStableHandlers";
import { useSessionUserId } from "@/shared/hooks/useSessionUserId";
import { useThumbnailStore } from "@/shared/hooks/useThumbnailStore";
import { CHAT_SCROLL_ROOT, ChatThumbnailContext } from "@/features/chat/lib/thumbnailContext";

// Distance (px) of the newest REAL content below the fold before the
// jump-to-bottom button appears.
const JUMP_BUTTON_DISTANCE = 160;
// Within this many px of the newest content, drifting back down re-attaches the follow.
const RESTICK_DISTANCE = 36;
// Any upward wheel/trackpad delta past this detaches — tiny so one light nudge frees it.
const UNPIN_WHEEL_DELTA = 1;
// Upward finger travel (px) that counts as a detach on touch.
const UNPIN_TOUCH_DELTA = 6;
// Upward scroll (px) from keyboard/scrollbar/trackpad that counts as a detach — small,
// so "move up a bit" always unsticks, including during the anchored-gap phase.
const UNPIN_SCROLL_DELTA = 3;
// A scroll event landing within this many px of our last programmatic write is treated
// as our own echo, not a user scroll.
const PROGRAMMATIC_ECHO_PX = 2;
// A scroll event counts as the reader's only this long (ms) after their own input — a
// wheel, a touch, a scroll key, or while a pointer is down (the scrollbar). Any other
// scroll event is the layout moving the view (content shrinking under it and the
// browser clamping, another feature scrolling it, an over-scroll bounce): reading one
// of those as "the user scrolled up" detached the follow for the rest of the run.
const INTENT_WINDOW_MS = 250;
// The newest content's end within this many px of the fold: the reader is "at the
// bottom", and a resize (the composer growing, an image loading at the end, the
// conversation's rows finishing their layout as it opens) keeps them there.
const AT_BOTTOM_PX = 4;
// The keys that scroll the chat when focus is not in a field.
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
// Ride-along is a critically damped spring (no overshoot) toward a target that keeps
// moving as the answer streams. Its velocity carries over between frames and
// retargets, so each streamed line eases the view along instead of kicking it: an
// exponential approach (a fixed share of the distance per frame) jumped from rest to
// full speed on every chunk, which read as a tremble. ~0.5s to settle.
const FOLLOW_STIFFNESS = 12;
// Below this distance (px) and speed (px/s) the spring snaps to its target and stops.
const SETTLE_EPSILON = 0.5;
const SETTLE_SPEED = 4;
// The most time (ms) one animation frame may advance a scroll tween.
const MAX_FRAME_MS = 25;
// Deliberate moves (turn start, jump button) use a FIXED-DURATION ease-in-out so a
// large jump reads as a smooth, controlled glide — starting and ending at rest —
// instead of an approach that covers most of the distance in the first frame.
//
// The duration is NOT flat. Scroll distance here is unbounded — one screen or
// fifty — so a single number makes the *velocity* vary wildly: a long trip
// blurs past while a short one crawls. It scales with distance and clamps at
// both ends instead.
type GlideCurve = { minMs: number; maxMs: number; msPerPx: number };

// Turn start: the sent question rising to the top. Automatic, so it stays tighter
// at the top end — the answer should not sit behind a second of animation on every
// single reply.
const TURN_GLIDE: GlideCurve = { minMs: 520, maxMs: 900, msPerPx: 0.28 };
// The jump-to-bottom button. User-initiated and the longest trip in the app, so
// it gets room to read as a deliberate move you can follow with your eye.
const BUTTON_GLIDE: GlideCurve = { minMs: 600, maxMs: 1200, msPerPx: 0.32 };

const glideDuration = (distancePx: number, curve: GlideCurve) =>
  Math.min(curve.maxMs, curve.minMs + distancePx * curve.msPerPx);

// How the next scheduled move travels. Several requests can land in one frame (a
// turn starting is also a message-list change); the strongest wins, so a glide is
// never downgraded to a plain follow by the render that comes with it.
type ScrollMode = "follow" | "glide" | "glideButton" | "instant";
const MODE_PRIORITY: Record<ScrollMode, number> = {
  follow: 0,
  glide: 1,
  glideButton: 2,
  instant: 3,
};

type ChatBody = {
  messages: MessageOut[];
  showMessageTokenUsage?: boolean;
  loadingConversation: boolean;
  expandedThinking: Record<string, boolean>;
  isImageFile: (attachment: AttachmentLike) => boolean;
  onDownloadAttachment: (attachment: AttachmentLike, message: MessageOut) => void;
  /** Fetches an attachment's bytes (a generated image shown inline). */
  onLoadAttachment?: (attachment: { blobId?: string | null }, message: MessageOut) => Promise<Blob>;
  onPreviewAttachment: (attachment: AttachmentLike, message: MessageOut) => void;
  onImageClick: (imageUrl: string) => void;
  onToggleThinking: (messageId: string, next?: boolean) => void;
  copiedId: string | null;
  onCopy: (content: string, messageId: string) => void;
  onLike: (message: MessageOut) => void;
  onDislike: (message: MessageOut) => void;
  onReportMessage?: (message: MessageOut) => void;
  conversationIsReported?: boolean;
  stickyUserBarId: string | null;
  onFlashUserActionBar: (messageId: string) => void;
  /** The bridge orb between sending and the agent's first signal. */
  showAiTransition?: boolean;
  thinkingState: ThinkingState | null;
  // The active run's assistant placeholder id. Fallback identity for the
  // streaming reply when thinkingState hasn't activated yet (pre-first-signal)
  // or was lost (e.g. reload mid-run) — keeps the reply's action bar hidden and
  // its live timeline attached for the run's entire lifetime.
  activeRunAssistantMessageId?: string | null;
  messagesEndRef: React.RefObject<HTMLDivElement>;
  AgentIcon: LucideIcon;
  currentAgent?: Agent;
  resolveMessageAgent?: (message: MessageOut) => { name: string; Icon: LucideIcon };
  onScrolledPastTop?: (isScrolled: boolean) => void;
  /** The body runs up behind the chat header (the workspace's chat; not a shared page). */
  underHeader?: boolean;
  branchChildrenMap?: Record<string, MessageOut[]>;
  branchSelections?: Record<string, number>;
  onSelectBranch?: (parentId: string | null, branchIndex: number) => void;
  branchRootKey?: string;
  activeBranchPath?: string[];
  editingMessageId?: string | null;
  editingDraft?: string;
  /** The files the open edit keeps and adds (only the edited row reads it). */
  editingAttachments?: EditAttachments;
  editingBusy?: boolean;
  onRequestEdit?: (message: MessageOut) => void;
  onChangeEditDraft?: (value: string) => void;
  onChangeEditAttachments?: (value: EditAttachments) => void;
  onCancelEdit?: () => void;
  onSubmitEdit?: () => void;
  onRetryMessage?: (message: MessageOut) => void;
  onForkMessage?: (message: MessageOut) => void;
  onShareMessage?: (message: MessageOut) => void;
  onReadAloud?: (message: MessageOut) => void;
  speakingMessageId?: string | null;
  readOnly?: boolean;
  isStreaming?: boolean;
  // Incrementally-folded timeline of the conversation's active run; handed
  // only to the streaming target message.
  liveTimeline?: RunTimeline | null;
  scrollResetKey?: string | null;
  // The answer a manual compaction is running after (plan 34): its divider
  // shows "Compacting…" until the compaction is recorded on the answer.
  compactingMessageId?: string | null;
};

// One empty map for every render without branches: a fresh `{}` default
// would re-run the effects that depend on it (the deep link) on each render.
const NO_BRANCHES: Record<string, MessageOut[]> = {};

export default function ChatBody({
  messages,
  showMessageTokenUsage = false,
  loadingConversation,
  expandedThinking,
  isImageFile,
  onDownloadAttachment,
  onLoadAttachment,
  onPreviewAttachment,
  onImageClick,
  onToggleThinking,
  copiedId,
  onCopy,
  onLike,
  onDislike,
  onReportMessage,
  conversationIsReported = false,
  stickyUserBarId,
  onFlashUserActionBar,
  showAiTransition = false,
  thinkingState,
  activeRunAssistantMessageId = null,
  messagesEndRef,
  AgentIcon,
  currentAgent,
  resolveMessageAgent,
  onScrolledPastTop,
  underHeader = false,
  branchChildrenMap = NO_BRANCHES,
  branchSelections = {},
  onSelectBranch,
  branchRootKey = "__root__",
  activeBranchPath,
  editingMessageId,
  editingDraft,
  editingAttachments,
  editingBusy,
  onRequestEdit,
  onChangeEditDraft,
  onChangeEditAttachments,
  onCancelEdit,
  onSubmitEdit,
  onRetryMessage,
  onForkMessage,
  onShareMessage,
  onReadAloud,
  speakingMessageId,
  readOnly = false,
  isStreaming,
  liveTimeline = null,
  scrollResetKey,
  compactingMessageId = null,
}: ChatBody) {
  const { t } = useTranslation("chat");
  const viewportRef = React.useRef<HTMLDivElement | null>(null);
  // One thumbnail store for the conversation's artifact tiles (none on a
  // read-only share: the files are not the viewer's to fetch).
  const sessionUserId = useSessionUserId();
  const thumbnails = useThumbnailStore(readOnly ? null : sessionUserId, CHAT_SCROLL_ROOT);
  // "Open in chat" from Artifacts: open at the file's message (`?message=`),
  // switching to the branch that holds it when a retry or an edit forked it.
  const topInset = underHeader ? HEADER_UNDERLAP : 0;
  useMessageDeepLink({
    viewportRef,
    topInset,
    loading: loadingConversation,
    messages,
    branchChildrenMap,
    onSelectBranch: readOnly ? undefined : onSelectBranch,
  });
  const columnRef = React.useRef<HTMLDivElement | null>(null);
  // Spacer rendered just past the real content end. While a run streams it grows
  // to give the answer room to breathe (and to let the question sit at the top).
  // Height is driven imperatively so per-token stream ticks never trigger a React
  // re-render.
  const bottomSpacerRef = React.useRef<HTMLDivElement | null>(null);
  // Last scrollTop we OBSERVED in a scroll event — the reference for "which way did
  // the user just move". Updated only by handleScroll.
  const previousScrollTopRef = React.useRef(0);
  // The exact scrollTop value WE last wrote programmatically (snap/glide/spring). A
  // scroll event landing within a couple px of this is our own echo, not the user —
  // position-based, so it works even during a fast stream (no fragile time window that
  // a per-token tick could keep alive and thereby block a real scrollbar/keyboard move).
  const lastWrittenTopRef = React.useRef(0);
  // Where the view last was, whoever moved it (our writes and scroll events).
  const lastKnownTopRef = React.useRef(0);
  const scrollFrameRef = React.useRef<number | null>(null);
  const pendingModeRef = React.useRef<ScrollMode | null>(null);
  // The ONE owner of the scroll position: a single rAF handle shared by the
  // ride-along spring and the fixed-duration glides, so two writers can never
  // fight. Driven ourselves instead of native scrollTo({behavior:"smooth"}) because
  // the spring must retarget mid-flight (every stream token) and every move must be
  // cancelable by a user gesture.
  const animFrameRef = React.useRef<number | null>(null);
  const targetScrollRef = React.useRef(0);
  const velocityRef = React.useRef(0);
  // True while a fixed-duration glide owns the scroll — ride-along ticks only retarget
  // and resize the spacer, so the deliberate move plays out uninterrupted; any user
  // gesture cancels it.
  const glidingRef = React.useRef(false);
  const suppressFollowRef = React.useRef(false);
  // The turn the view last glided to, so the glide fires once per turn.
  const turnKeyRef = React.useRef<string | null>(null);
  const prevResetKeyRef = React.useRef<string | null | undefined>(undefined);
  const touchYRef = React.useRef(0);
  // When the reader last gave scroll input, and whether a pointer is down on the
  // scroller (its scrollbar): what tells their scroll from the layout's (INTENT_WINDOW_MS).
  const intentAtRef = React.useRef(-Infinity);
  const pointerDownRef = React.useRef(false);
  // At the last scroll or write, the reader was at the newest content (AT_BOTTOM_PX):
  // their distance from the scroll bottom, which a resize at rest keeps; else null.
  const bottomGapRef = React.useRef<number | null>(0);
  const [isPinnedToBottom, setIsPinnedToBottom] = React.useState(true);
  const [showJumpToBottom, setShowJumpToBottom] = React.useState(false);
  const prefersReducedMotion = useReducedMotion();

  const streamingMessageId = React.useMemo(() => {
    // The active run is authoritative: its assistant placeholder is the
    // streaming reply for the run's ENTIRE lifetime — including the transition
    // phase before the agent's first signal, when thinkingState still holds
    // the PREVIOUS turn's (done) branchPath and would misidentify the target.
    if (activeRunAssistantMessageId) {
      return activeRunAssistantMessageId;
    }
    if (thinkingState?.branchPath && thinkingState.branchPath.length > 0) {
      return thinkingState.branchPath[thinkingState.branchPath.length - 1];
    }
    return null;
  }, [activeRunAssistantMessageId, thinkingState?.branchPath]);

  // Row keys. The optimistic echo (`temp-…`) is replaced by the stored message
  // when the run starts — same text, same slot. Keyed as the echo was, the row is
  // not remounted: a remount replayed its entrance animation (the question blinked
  // out and back) and made the turn look new to the scroll logic.
  const rowKeyByIdRef = React.useRef(new Map<string, string>());
  const committedIdsRef = React.useRef<string[]>([]);
  const rowKeys = React.useMemo(() => {
    const keyById = rowKeyByIdRef.current;
    const previous = committedIdsRef.current;
    const ids = new Set(messages.map((m) => m.id));
    return messages.map((message, index) => {
      const known = keyById.get(message.id);
      if (known) return known;
      const before = previous[index];
      if (message.sender === "user" && before?.startsWith("temp-") && !ids.has(before)) {
        const key = keyById.get(before) ?? before;
        keyById.set(message.id, key);
        return key;
      }
      return message.id;
    });
  }, [messages]);
  React.useEffect(() => {
    committedIdsRef.current = messages.map((m) => m.id);
  }, [messages]);

  // The assistant messages that answer one user turn together (an orchestrator's
  // reply plus one reply per finished background task): one action bar each.
  const answerGroups = React.useMemo(() => groupAnswers(messages), [messages]);
  // Each group's one "Worked for …" row: its head draws every member's steps
  // and the task notices between them; those notices then have no row here.
  const workedGroups = useWorkedGroups({
    messages,
    places: answerGroups,
    streamingMessageId,
    liveTimeline,
    isStreaming: Boolean(isStreaming),
  });

  // The latest answer's plan, only while that answer works.
  const livePlan = React.useMemo(() => {
    const group = [...workedGroups.views.values()].find((view) => view.latest);
    return group && workedGroups.liveMembers.has(group.headId) ? workingPlan(group) : null;
  }, [workedGroups]);

  // The rail lists the user's questions; a wake-up's notice row (plan 41) is
  // not one.
  const railMessages = React.useMemo(
    () => messages.filter((message) => message.kind !== "task_notification"),
    [messages],
  );

  // The question the live reply answers, held near the top while it streams.
  const anchorMessageId = React.useMemo(
    () =>
      isStreaming
        ? findStreamAnchor(
            messages,
            activeRunAssistantMessageId ?? (thinkingState?.isActive ? streamingMessageId : null),
          )
        : null,
    [
      isStreaming,
      messages,
      activeRunAssistantMessageId,
      thinkingState?.isActive,
      streamingMessageId,
    ],
  );
  const anchorIndex = anchorMessageId ? messages.findIndex((m) => m.id === anchorMessageId) : -1;
  const turnKey = anchorIndex >= 0 ? rowKeys[anchorIndex] : null;

  // Measure the viewport + key content offsets in scroll coordinates. Layout
  // offsets (offsetTop within the column), not getBoundingClientRect: a row that
  // is still playing its entrance animation is translated, and measuring the
  // transform aimed the view a few px off, then corrected it — a visible tremble.
  // The real content bottom is read from messagesEndRef, which sits ABOVE the
  // streaming spacer, so it stays independent of the current spacer height.
  // The anchor row's element, kept between measurements (plan 45): measure runs
  // up to twice a frame while streaming, and searching the whole column by
  // selector each time was wasted work. Looked up again when the anchor
  // changes or its row leaves the page (a branch switch, a new turn).
  const anchorElRef = React.useRef<{ id: string; el: HTMLElement } | null>(null);
  const measure = React.useCallback(() => {
    const viewport = viewportRef.current;
    const column = columnRef.current;
    if (!viewport || !column) return null;
    const H = viewport.clientHeight;
    const scrollTop = viewport.scrollTop;
    const columnTop =
      column.getBoundingClientRect().top - viewport.getBoundingClientRect().top + scrollTop;
    const endEl = messagesEndRef.current;
    const contentBottom = endEl ? columnTop + endEl.offsetTop : viewport.scrollHeight;
    let anchorTop: number | null = null;
    if (anchorMessageId) {
      const cached = anchorElRef.current;
      let anchorEl =
        cached && cached.id === anchorMessageId && cached.el.isConnected ? cached.el : null;
      if (!anchorEl) {
        anchorEl = column.querySelector<HTMLElement>(
          `[data-message-id="${CSS.escape(anchorMessageId)}"]`,
        );
        anchorElRef.current = anchorEl ? { id: anchorMessageId, el: anchorEl } : null;
      }
      if (anchorEl) anchorTop = columnTop + anchorEl.offsetTop - topInset;
    }
    return { H, scrollTop, contentBottom, anchorTop };
  }, [anchorMessageId, messagesEndRef, topInset]);

  // Distance from the ACTUAL scroll bottom — where the pinned view sits in BOTH anchor
  // and follow modes (we always scroll to the max reachable target). Uses scrollHeight
  // (spacer included) so re-stick means "back at the pinned view" and the jump button
  // reflects how far the user has scrolled away from it.
  //
  // NB: measuring from the real *content* bottom instead was the gap-phase bug — during
  // the reserved-gap phase the content is above the fold, so that distance is ~0 no
  // matter where you scroll, which re-pinned the instant the user paused scrolling up.
  const distanceFromBottom = React.useCallback(() => {
    const v = viewportRef.current;
    if (!v) return 0;
    return Math.max(0, v.scrollHeight - v.scrollTop - v.clientHeight);
  }, []);

  // Remembers whether the reader is at the newest content, and how far from the
  // scroll bottom (the spacer and the column's padding sit below the content).
  const noteBottom = React.useCallback(() => {
    const v = viewportRef.current;
    const m = measure();
    if (!v || !m) return;
    bottomGapRef.current =
      m.contentBottom <= m.scrollTop + m.H + AT_BOTTOM_PX
        ? Math.max(0, v.scrollHeight - v.scrollTop - v.clientHeight)
        : null;
    applyAnchoringRef.current();
  }, [measure]);
  // Set below (it reads isStreaming); noteBottom calls the latest.
  const applyAnchoringRef = React.useRef<() => void>(() => undefined);
  // writeScrollTop is defined below and must not change identity with the anchor.
  const noteBottomRef = React.useRef(noteBottom);
  noteBottomRef.current = noteBottom;

  // Whether the jump button is worth showing: the newest real content (the end
  // of the list, NOT the spacer under it) is more than JUMP_BUTTON_DISTANCE
  // below the fold. Measured from the scroll bottom instead, the spacer alone
  // could raise the button while the newest line — the run's status line, just
  // above the composer — was on screen, and the button sat on top of it.
  const newestContentHidden = React.useCallback(() => {
    const m = measure();
    if (!m) return false;
    return m.contentBottom - (m.scrollTop + m.H) > JUMP_BUTTON_DISTANCE;
  }, [measure]);

  const setSpacerHeight = React.useCallback((px: number) => {
    const el = bottomSpacerRef.current;
    if (el) el.style.height = `${Math.max(0, Math.round(px))}px`;
  }, []);

  const stopScrollAnim = React.useCallback(() => {
    if (animFrameRef.current !== null) {
      window.cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    glidingRef.current = false;
    velocityRef.current = 0;
  }, []);

  const writeScrollTop = React.useCallback((top: number) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    viewport.scrollTop = top;
    lastWrittenTopRef.current = top;
    lastKnownTopRef.current = top;
    noteBottomRef.current();
  }, []);

  const snapScrollTo = React.useCallback(
    (target: number) => {
      stopScrollAnim();
      targetScrollRef.current = Math.max(0, target);
      writeScrollTop(targetScrollRef.current);
    },
    [stopScrollAnim, writeScrollTop],
  );

  // Ride-along: a critically damped spring toward targetScrollRef. Retargeting is
  // just updating the ref — the running loop picks it up with its velocity intact,
  // so the motion stays continuous as the stream appends. Defers to a running glide.
  const springScrollTo = React.useCallback(
    (target: number) => {
      targetScrollRef.current = Math.max(0, target);
      if (prefersReducedMotion) {
        snapScrollTo(targetScrollRef.current);
        return;
      }
      if (animFrameRef.current !== null) return; // a glide or the spring is running — it picks up the target

      let lastTs: number | null = null;
      const step = (nowTs: number) => {
        const vp = viewportRef.current;
        if (!vp) {
          animFrameRef.current = null;
          return;
        }
        // Clamp the step (as the glide does) so a late frame or a backgrounded
        // tab never makes it leap.
        const dt = lastTs === null ? 1 / 60 : Math.min(MAX_FRAME_MS, nowTs - lastTs) / 1000;
        lastTs = nowTs;
        const target = targetScrollRef.current;
        // From where we last wrote, not vp.scrollTop: the browser rounds the scroll
        // offset to device pixels, and integrating from the rounded value stalls.
        const offset = lastWrittenTopRef.current - target;
        const v = velocityRef.current;
        if (Math.abs(offset) <= SETTLE_EPSILON && Math.abs(v) <= SETTLE_SPEED) {
          // Settled: write the exact target and stop. Critically we do NOT keep any
          // programmatic window alive here — so between tokens a real scrollbar or
          // keyboard move up is recognised immediately during the gap phase.
          writeScrollTop(target);
          velocityRef.current = 0;
          animFrameRef.current = null;
          return;
        }
        // Exact critically damped step: no overshoot, stable at any frame time.
        const w = FOLLOW_STIFFNESS;
        const decay = Math.exp(-w * dt);
        const drift = v + w * offset;
        writeScrollTop(target + (offset + drift * dt) * decay);
        velocityRef.current = (v - w * drift * dt) * decay;
        animFrameRef.current = window.requestAnimationFrame(step);
      };
      animFrameRef.current = window.requestAnimationFrame(step);
    },
    [prefersReducedMotion, snapScrollTo, writeScrollTop],
  );

  // Deliberate move: a FIXED-DURATION ease-in-out from the current position to the
  // target, starting and ending at rest. Owns the scroll (glidingRef) so ride-along
  // ticks don't fight it; when it lands, the spring takes over from rest if the
  // stream has moved the target meanwhile. Any user gesture calls stopScrollAnim().
  const glideScrollTo = React.useCallback(
    (target: number, durationMs: number) => {
      const viewport = viewportRef.current;
      if (!viewport) return;
      const to = Math.max(0, target);
      const from = viewport.scrollTop;
      if (prefersReducedMotion || Math.abs(to - from) < 1) {
        snapScrollTo(to);
        return;
      }
      stopScrollAnim();
      targetScrollRef.current = to;
      glidingRef.current = true;
      let elapsed = 0;
      let lastTs = window.performance.now();
      const step = (nowTs: number) => {
        if (!viewportRef.current) {
          animFrameRef.current = null;
          glidingRef.current = false;
          return;
        }
        // The glide's own clock advances at most a couple of frames per frame:
        // when a busy frame (the list re-rendering as the run starts) is late,
        // the move slows for a beat instead of leaping to catch up.
        elapsed += Math.min(MAX_FRAME_MS, Math.max(0, nowTs - lastTs));
        lastTs = nowTs;
        const t = Math.min(1, elapsed / durationMs);
        // easeInOutSine — soft at both ends, and an even pace between: a cubic's
        // peak speed (3x the average) read as a lurch mid-way on a long move.
        const eased = (1 - Math.cos(Math.PI * t)) / 2;
        writeScrollTop(from + (to - from) * eased);
        if (t < 1) {
          animFrameRef.current = window.requestAnimationFrame(step);
          return;
        }
        animFrameRef.current = null;
        glidingRef.current = false;
        if (Math.abs(targetScrollRef.current - to) >= 1) springScrollTo(targetScrollRef.current);
      };
      animFrameRef.current = window.requestAnimationFrame(step);
    },
    [prefersReducedMotion, stopScrollAnim, snapScrollTo, springScrollTo, writeScrollTop],
  );

  // Single source of truth for "keep the stream in view": sizes the spacer and moves
  // to the right target (streamScrollTarget). The mode picks the motion: "glide" /
  // "glideButton" for deliberate fixed-duration moves, "follow" for per-token
  // ride-along, "instant" for switches. Reduced motion takes the same spots instantly.
  const followTick = React.useCallback(
    (mode: ScrollMode) => {
      const viewport = viewportRef.current;
      const m = measure();
      if (!viewport || !m) return;

      let spacer = 0;
      let target: number;
      if (isStreaming) {
        ({ target, spacer } = streamScrollTarget({
          viewportHeight: m.H,
          scrollTop: m.scrollTop,
          // Where the view is heading, so a running move is never pulled back.
          heading: animFrameRef.current !== null ? targetScrollRef.current : m.scrollTop,
          contentBottom: m.contentBottom,
          anchorTop: m.anchorTop,
          // Only a deliberate move (the turn's glide, the button) goes back up.
          hold: mode === "follow",
        }));
      } else {
        target = m.contentBottom - m.H;
      }

      setSpacerHeight(spacer);
      setShowJumpToBottom(false);
      const to = Math.max(0, target);
      if (mode === "instant") {
        snapScrollTo(to);
      } else if (mode === "follow" || glidingRef.current) {
        // A running glide keeps the scroll; the spring takes the new target after it.
        if (glidingRef.current) targetScrollRef.current = to;
        else springScrollTo(to);
      } else {
        const distance = Math.abs(to - viewport.scrollTop);
        glideScrollTo(
          to,
          glideDuration(distance, mode === "glideButton" ? BUTTON_GLIDE : TURN_GLIDE),
        );
      }
    },
    [measure, isStreaming, setSpacerHeight, snapScrollTo, springScrollTo, glideScrollTo],
  );

  // The scheduled frame calls the LATEST followTick (its measurement closes over the
  // current anchor), not the one captured when the frame was requested.
  const followTickRef = React.useRef(followTick);
  followTickRef.current = followTick;
  // One measurement per frame however many requests land in it; the strongest
  // requested mode wins (MODE_PRIORITY).
  const scheduleFollow = React.useCallback((mode: ScrollMode = "follow") => {
    const pending = pendingModeRef.current;
    pendingModeRef.current =
      pending && MODE_PRIORITY[pending] > MODE_PRIORITY[mode] ? pending : mode;
    if (scrollFrameRef.current !== null) return; // already scheduled for this frame
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      const resolved = pendingModeRef.current ?? "follow";
      pendingModeRef.current = null;
      followTickRef.current(resolved);
    });
  }, []);

  React.useEffect(() => {
    return () => {
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current);
      }
      if (animFrameRef.current !== null) {
        window.cancelAnimationFrame(animFrameRef.current);
      }
    };
  }, []);

  // The browser's scroll anchoring runs only where nothing of ours holds the view.
  // While a run streams, or while the reader sits at the newest content (the
  // bottom pin), we own the position: its correction would land as a second,
  // unexplained move. Otherwise — a reader up in the conversation at rest — it
  // keeps what they are looking at in place when something above changes size:
  // the column re-wrapping as the canvas opens or closes, an image or a code
  // block finishing its layout.
  const applyAnchoring = React.useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    viewport.style.overflowAnchor = !isStreaming && bottomGapRef.current === null ? "auto" : "none";
  }, [isStreaming]);
  applyAnchoringRef.current = applyAnchoring;
  React.useEffect(() => applyAnchoring(), [applyAnchoring]);

  // While pinned to a streaming run the follow owns the view; other features that
  // would hold a spot in place (the canvas's keepInView) read this and stand down.
  React.useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    if (isStreaming && isPinnedToBottom) viewport.dataset.follow = "true";
    else delete viewport.dataset.follow;
  }, [isStreaming, isPinnedToBottom]);

  // Conversation switch / initial load: reset to a clean pinned-at-bottom state
  // with no leftover spacer from a previous stream. Not when a new chat's first
  // message makes its conversation (no id -> the temporary shell "" -> the stored
  // id): that is the same screen, mid-send, and a reset would cut the move short.
  React.useEffect(() => {
    const previous = prevResetKeyRef.current;
    prevResetKeyRef.current = scrollResetKey;
    const sameNewChat =
      (previous === "" && Boolean(scrollResetKey)) ||
      ((previous === null || previous === undefined) && scrollResetKey === "");
    if (previous !== undefined && sameNewChat) return;
    stopScrollAnim();
    turnKeyRef.current = null;
    rowKeyByIdRef.current.clear();
    setIsPinnedToBottom(true);
    setShowJumpToBottom(false);
    setSpacerHeight(0);
    scheduleFollow("instant");
  }, [scrollResetKey, scheduleFollow, setSpacerHeight, stopScrollAnim]);

  // A new turn began (a send, a retry, an edit): re-pin and glide so the question
  // rises to the top with the answer area open below it. Keyed on the turn, not on
  // the reply's id, which changes once the run starts — one glide per turn.
  React.useEffect(() => {
    if (!isStreaming) {
      turnKeyRef.current = null;
      return;
    }
    if (!turnKey || turnKeyRef.current === turnKey) return;
    turnKeyRef.current = turnKey;
    suppressFollowRef.current = false;
    setIsPinnedToBottom(true);
    scheduleFollow("glide");
  }, [isStreaming, turnKey, scheduleFollow]);

  // Ride the stream while pinned. Once the user detaches (isPinnedToBottom false)
  // nothing here re-pins them — only a deliberate return to the bottom does — so a
  // light scroll up breaks free instead of fighting the follow.
  React.useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    // Skip the follow for the render caused by a manual branch switch — the list
    // changed because the user navigated siblings, not because the stream appended.
    if (suppressFollowRef.current) {
      suppressFollowRef.current = false;
      setShowJumpToBottom(newestContentHidden());
      return;
    }

    // Only ride the stream while it's actually running and the user hasn't
    // detached. At rest we never auto-scroll on a re-render (a like, a token-usage
    // toggle, …) — settling at the bottom is owned by the reset effect — we only
    // keep the jump button in sync.
    if (!isStreaming || !isPinnedToBottom) {
      setShowJumpToBottom(newestContentHidden());
      return;
    }

    scheduleFollow("follow");
  }, [
    messages,
    thinkingState,
    liveTimeline,
    isStreaming,
    isPinnedToBottom,
    newestContentHidden,
    scheduleFollow,
  ]);

  // Content shrinking under the view while a run streams — a retry's old answer
  // giving way to the new reply — would make the browser clamp the view up a
  // step before any follow could react. Before paint, the spacer takes up the
  // slack and the view stays where it was; the turn's glide then moves it.
  React.useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const spacerEl = bottomSpacerRef.current;
    if (!isStreaming || !viewport || !spacerEl) return;
    const m = measure();
    if (!m) return;
    const keep = lastKnownTopRef.current;
    const needed = keep + m.H - m.contentBottom;
    if (needed > (parseFloat(spacerEl.style.height) || 0)) setSpacerHeight(needed);
    if (viewport.scrollTop < keep - 1) writeScrollTop(keep);
  }, [messages, liveTimeline, isStreaming, measure, setSpacerHeight, writeScrollTop]);

  // Size changes that are not renders of this list — the composer growing or
  // shrinking (an approval card), a window resize, the canvas narrowing the column,
  // a row's own height animation, an image or a diagram finishing its layout. The
  // observer runs after layout and before paint, so what it corrects is never seen:
  //  - streaming: content that shrank under the view (an animation, not a render the
  //    layout effect above saw) made the browser clamp the view up a step; the
  //    spacer takes up the slack and the view is put back. Pinned, the follow then
  //    re-measures;
  //  - at rest: a reader at the bottom stays at the bottom (the conversation that
  //    just opened settles there as its rows finish their layout, the composer
  //    growing does not hide the newest line).
  const streamingRef = React.useRef(Boolean(isStreaming));
  streamingRef.current = Boolean(isStreaming);
  const pinnedRef = React.useRef(isPinnedToBottom);
  pinnedRef.current = isPinnedToBottom;
  React.useEffect(() => {
    const viewport = viewportRef.current;
    const column = columnRef.current;
    if (!viewport || !column || typeof ResizeObserver === "undefined") return;
    // The column's width and the spots that steer the follow, as of the last
    // resize: a re-wrap (the canvas opening or closing beside the chat) moves
    // them all at once, and the view moves with them.
    let lastWidth = column.clientWidth;
    let lastSpots = measure();
    const observer = new ResizeObserver(() => {
      if (streamingRef.current) {
        const m = measure();
        const spacerEl = bottomSpacerRef.current;
        const width = column.clientWidth;
        if (m && lastSpots && width !== lastWidth) {
          // Re-wrapped while streaming: the question held at the top (or, without
          // one, the newest line) keeps its place on screen, in this frame —
          // instead of jumping with the re-wrap and the follow gliding it back.
          const shift =
            m.anchorTop !== null && lastSpots.anchorTop !== null
              ? m.anchorTop - lastSpots.anchorTop
              : m.contentBottom - lastSpots.contentBottom;
          if (Math.abs(shift) >= 1) {
            const kept = Math.max(0, lastKnownTopRef.current + shift);
            if (kept + m.H > m.contentBottom + (parseFloat(spacerEl?.style.height ?? "0") || 0)) {
              setSpacerHeight(kept + m.H - m.contentBottom);
            }
            targetScrollRef.current = Math.max(0, targetScrollRef.current + shift);
            previousScrollTopRef.current = kept;
            writeScrollTop(kept);
          }
        }
        lastWidth = width;
        lastSpots = measure();
        if (m && spacerEl) {
          const keep = lastKnownTopRef.current;
          const needed = keep + m.H - m.contentBottom;
          if (needed > (parseFloat(spacerEl.style.height) || 0)) setSpacerHeight(needed);
          if (viewport.scrollTop < keep - 1) writeScrollTop(keep);
        }
        if (pinnedRef.current) scheduleFollow("follow");
        return;
      }
      lastWidth = column.clientWidth;
      lastSpots = measure();
      const gap = bottomGapRef.current;
      if (gap !== null) {
        const top = Math.max(0, viewport.scrollHeight - viewport.clientHeight - gap);
        if (Math.abs(viewport.scrollTop - top) > 1) writeScrollTop(top);
      }
    });
    observer.observe(viewport);
    observer.observe(column);
    return () => observer.disconnect();
  }, [measure, scheduleFollow, setSpacerHeight, writeScrollTop]);

  // Run finished: nothing moves. The spacer keeps exactly the room the view
  // needs where it was (and where a running move is heading); dropping it to 0
  // shortened the page under the view and the browser clamped it down a step.
  // Before paint, from the spot the view had before this commit: the answer's
  // live steps folding into its "Worked for" row can shorten the page in the
  // same commit, and the clamped spot must never be the one painted. Only a view
  // that shortening left with nothing in it moves, to the newest line.
  const wasStreamingRef = React.useRef(false);
  React.useLayoutEffect(() => {
    const wasStreaming = wasStreamingRef.current;
    wasStreamingRef.current = Boolean(isStreaming);
    if (isStreaming || !wasStreaming) return;
    const m = measure();
    if (!m) return;
    const keep = lastKnownTopRef.current;
    const shown = spotWithContent(keep, m.contentBottom, m.H);
    if (shown !== keep) {
      stopScrollAnim();
      setSpacerHeight(shown + m.H - m.contentBottom);
      writeScrollTop(shown);
      return;
    }
    const heading = animFrameRef.current !== null ? targetScrollRef.current : keep;
    setSpacerHeight(Math.max(0, Math.max(keep, heading) + m.H - m.contentBottom));
    if (Math.abs(m.scrollTop - keep) > 1) writeScrollTop(keep);
    else noteBottom();
  }, [isStreaming, measure, noteBottom, setSpacerHeight, stopScrollAnim, writeScrollTop]);

  const handleJumpToBottom = React.useCallback(() => {
    setIsPinnedToBottom(true);
    scheduleFollow("glideButton");
  }, [scheduleFollow]);

  const handleSelectBranch = React.useCallback(
    (parentId: string | null, branchIndex: number) => {
      // Flag the imminent message-list change as a manual branch switch so the
      // follow effect skips its auto-scroll (preserves the user's position).
      suppressFollowRef.current = true;
      onSelectBranch?.(parentId, branchIndex);
    },
    [onSelectBranch],
  );

  // The message rows are memoized (plan 45): a settled answer must not re-render
  // while another one streams. Their event callbacks arrive as new functions on
  // every render of the workspace, so each row gets a stable stand-in that calls
  // the latest one. Callbacks a row calls while rendering (resolveMessageAgent,
  // isImageFile) are passed as they are, so what a row shows is never stale.
  const rowHandlers = useStableHandlers({
    onChangeEditDraft,
    onChangeEditAttachments,
    onCancelEdit,
    onSubmitEdit,
    onCopy,
    onLike,
    onDislike,
    onReportMessage,
    onRetryMessage,
    onForkMessage,
    onShareMessage,
    onReadAloud,
    onFlashUserActionBar,
    onRequestEdit,
    onToggleThinking,
    onDownloadAttachment,
    onLoadAttachment,
    onPreviewAttachment,
    onImageClick,
    onSelectBranch: handleSelectBranch,
  });

  // A manual wheel ALWAYS cancels an in-flight glide (up, or down while gliding) so the
  // user is never fighting our tween — including the non-streaming jump-button glide.
  // Any upward intent also detaches the follow, whether or not a run is streaming, so
  // the user can freely scroll up after clicking the button too.
  const handleWheel = React.useCallback(
    (event: React.WheelEvent<HTMLDivElement>) => {
      intentAtRef.current = performance.now();
      const up = event.deltaY < -UNPIN_WHEEL_DELTA;
      const down = event.deltaY > UNPIN_WHEEL_DELTA;
      if (up || (down && glidingRef.current)) stopScrollAnim();
      if (up) setIsPinnedToBottom(false);
    },
    [stopScrollAnim],
  );

  const handleTouchStart = React.useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    intentAtRef.current = performance.now();
    touchYRef.current = event.touches[0]?.clientY ?? 0;
  }, []);

  // Finger dragging DOWN reveals earlier content (scrolling up). Same rules as the
  // wheel: cancel an in-flight glide on any drag, detach on upward drag — always.
  const handleTouchMove = React.useCallback(
    (event: React.TouchEvent<HTMLDivElement>) => {
      intentAtRef.current = performance.now();
      const y = event.touches[0]?.clientY ?? 0;
      const delta = y - touchYRef.current;
      touchYRef.current = y;
      const up = delta > UNPIN_TOUCH_DELTA;
      const down = delta < -UNPIN_TOUCH_DELTA;
      if (up || (down && glidingRef.current)) stopScrollAnim();
      if (up) setIsPinnedToBottom(false);
    },
    [stopScrollAnim],
  );

  // Scroll keys anywhere outside a field move the chat (the viewport takes them once
  // focused, the page otherwise), and a pointer held on the scroller is the
  // scrollbar being dragged: both are the reader's own scroll.
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!SCROLL_KEYS.has(event.key)) return;
      // Keys typed in a field are the field's (the target may be the window itself).
      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, select, [contenteditable='true']")) return;
      intentAtRef.current = performance.now();
    };
    const onUp = () => {
      if (pointerDownRef.current) intentAtRef.current = performance.now();
      pointerDownRef.current = false;
    };
    window.addEventListener("keydown", onKey, { capture: true });
    window.addEventListener("pointerup", onUp, { capture: true });
    window.addEventListener("pointercancel", onUp, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKey, { capture: true });
      window.removeEventListener("pointerup", onUp, { capture: true });
      window.removeEventListener("pointercancel", onUp, { capture: true });
    };
  }, []);
  const handlePointerDown = React.useCallback(() => {
    pointerDownRef.current = true;
    intentAtRef.current = performance.now();
  }, []);

  const handleScroll = React.useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      const viewport = event.currentTarget;
      const cur = viewport.scrollTop;
      const max = viewport.scrollHeight - viewport.clientHeight;
      // An over-scroll bounce (iOS rubber band) reports offsets past either end
      // while it springs back: never a position the reader chose.
      if (cur < 0 || cur > max + 1) return;
      onScrolledPastTop?.(cur > 4);
      lastKnownTopRef.current = cur;

      // Our own programmatic scroll lands within a couple px of the value we just
      // wrote — that's an echo, not the user, so it never (un)pins.
      const isEcho = Math.abs(cur - lastWrittenTopRef.current) < PROGRAMMATIC_ECHO_PX;
      const movedUp = previousScrollTopRef.current - cur;
      previousScrollTopRef.current = cur;
      // Our own write's echo can land after content grew under it: it must not
      // read as "the reader left the bottom". Every other scroll moves the anchor.
      if (isEcho) return;
      noteBottom();

      const distance = distanceFromBottom();
      setShowJumpToBottom(newestContentHidden());

      // Not the reader's scroll: the layout moved the view (see INTENT_WINDOW_MS).
      // It never detaches; a pinned stream's follow puts the view back on course.
      const byReader = pointerDownRef.current || performance.now() - intentAtRef.current < INTENT_WINDOW_MS;
      if (!byReader) {
        if (isStreaming && isPinnedToBottom) scheduleFollow("follow");
        return;
      }

      if (movedUp > UNPIN_SCROLL_DELTA) {
        // A genuine upward move — even a small one — detaches, regardless of streaming.
        // Covers scrollbar, keyboard and trackpad (wheel + touch are handled above) and
        // works during the anchored-gap phase because no programmatic window blocks it.
        stopScrollAnim();
        setIsPinnedToBottom(false);
        return;
      }
      if (distance <= RESTICK_DISTANCE && !isPinnedToBottom) {
        // Drifted back to the pinned position (near the actual scroll bottom) — re-attach;
        // the follow eases the rest of the way, then rides the stream again. Measuring
        // from the scroll bottom (not the content bottom) is what lets the user STAY
        // detached in the gap phase instead of being re-pinned the moment they stop
        // scrolling up.
        setIsPinnedToBottom(true);
      }
    },
    [
      distanceFromBottom,
      newestContentHidden,
      isPinnedToBottom,
      isStreaming,
      noteBottom,
      onScrolledPastTop,
      scheduleFollow,
      stopScrollAnim,
    ],
  );

  React.useEffect(() => {
    if (!onScrolledPastTop) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    onScrolledPastTop(viewport.scrollTop > 4);
  }, [messages.length, onScrolledPastTop]);

  return (
    <ChatThumbnailContext.Provider value={readOnly ? null : thumbnails}>
    <div className="relative min-h-0 flex-1 overflow-hidden">
      <ScrollArea
        className="h-full"
        // The chat's edges stay still: no over-scroll bounce, and a push past either
        // end never scrolls the page or panel around it.
        viewportClassName="overscroll-y-none"
        onPointerDown={handlePointerDown}
        onScroll={handleScroll}
        onWheel={handleWheel}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        viewportRef={viewportRef}
      >
        <div
          ref={columnRef}
          className={cn(
            "relative w-full max-w-3xl mx-auto p-3 md:p-6 space-y-4 md:space-y-6 messages-container transition-smooth",
            underHeader && "pt-6 md:pt-11",
          )}
        >
          {loadingConversation && (
            <div className="space-y-4">
              {[1, 2, 3].map((i) => (
                <div key={i} className="animate-fade-in">
                  <div className="flex justify-end mb-4">
                    <div className="max-w-[85%] md:max-w-[70%]">
                      <div className="loading-skeleton h-20 rounded-2xl"></div>
                    </div>
                  </div>
                  <div className="flex justify-start">
                    <div className="max-w-[85%] md:max-w-[70%]">
                      <div className="loading-skeleton h-16 rounded-2xl"></div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {!loadingConversation &&
            messages.map((message, index) => {
              const isEditingMessage = editingMessageId === message.id;

              const userActionVisibilityClass = `transition-opacity ${
                stickyUserBarId === message.id
                  ? "opacity-100 pointer-events-auto"
                  : // Hover-reveal only where there is hover. A touch screen has none, so
                    // there the bar (copy, branch arrows) always shows; its buttons keep the
                    // desktop size and reach 44px through their invisible `touch-hit` area.
                    "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/message:opacity-100 [@media(hover:hover)]:hover:opacity-100 [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:group-hover/message:pointer-events-auto [@media(hover:hover)]:hover:pointer-events-auto"
              }`;

              // A wake-up's input row (plan 41): a compact notice, never a
              // user bubble — no edit, copy or branch controls.
              if (message.kind === "task_notification") {
                if (workedGroups.foldedNoticeIds.has(message.id)) return null;
                // A message between agents whose text this view does not carry (a shared conversation).
                if (isMessageNotice(message.taskNotice) && !message.taskNotice?.text) return null;
                return (
                  <div
                    key={rowKeys[index]}
                    data-message-id={message.id}
                    // Pulled into the column's gap (space-y-4 / md:space-y-6), so
                    // the marker sits close to the answers around it.
                    className="animate-message-in -my-2 md:-my-4"
                  >
                    <TaskNoticeRow message={message} />
                  </div>
                );
              }

              const parentId = message.parentMessageId ?? null;

              const branchOptions = parentId
                ? branchChildrenMap[parentId]
                : branchChildrenMap[branchRootKey];

              const branchSelection = parentId
                ? (branchSelections[parentId] ?? 0)
                : (branchSelections[branchRootKey] ?? 0);

              // A grouped answer's bar switches between alternatives of the
              // whole answer: the siblings of its first message.
              const answerGroup = answerGroups.get(message.id);
              const folded = workedGroups.foldedMembers.get(message.id);
              const groupParentId = answerGroup?.group.head.parentMessageId ?? null;
              const groupBranchData = answerGroup
                ? {
                    parentId: groupParentId,
                    options: groupParentId
                      ? branchChildrenMap[groupParentId]
                      : branchChildrenMap[branchRootKey],
                    selectionIndex: groupParentId
                      ? (branchSelections[groupParentId] ?? 0)
                      : (branchSelections[branchRootKey] ?? 0),
                    onSelectBranch: rowHandlers.onSelectBranch,
                  }
                : undefined;

              return (
                <div
                  key={rowKeys[index]}
                  data-message-id={message.id}
                  // `empty:hidden`: the live reply renders nothing before its
                  // first block, and its row then takes no room (or gap), so the
                  // answer starts where the thinking orb sits.
                  // A member folded into its group's Worked row drops the
                  // column gap (`!mt-*` beats the space-y sibling selector), so
                  // the group reads as one answer under one row: only its last
                  // message, the answer, keeps a small one.
                  className={cn("animate-message-in space-y-2 empty:hidden", folded && (folded.isTail ? "!mt-3" : "!mt-0"))}
                >
                  <ChatMessage
                    message={message}
                    showMessageTokenUsage={showMessageTokenUsage}
                    isEditing={isEditingMessage}
                    editingDraft={isEditingMessage ? editingDraft : undefined}
                    editingAttachments={isEditingMessage ? editingAttachments : undefined}
                    editingBusy={editingBusy}
                    onChangeEditDraft={rowHandlers.onChangeEditDraft}
                    onChangeEditAttachments={rowHandlers.onChangeEditAttachments}
                    onCancelEdit={rowHandlers.onCancelEdit}
                    onSubmitEdit={rowHandlers.onSubmitEdit}
                    AgentIcon={AgentIcon}
                    currentAgent={currentAgent}
                    resolveMessageAgent={resolveMessageAgent}
                    copiedId={copiedId}
                    onCopy={rowHandlers.onCopy}
                    onLike={rowHandlers.onLike}
                    onDislike={rowHandlers.onDislike}
                    onReportMessage={rowHandlers.onReportMessage}
                    conversationIsReported={conversationIsReported}
                    onRetryMessage={rowHandlers.onRetryMessage}
                    onForkMessage={rowHandlers.onForkMessage}
                    onShareMessage={rowHandlers.onShareMessage}
                    onReadAloud={rowHandlers.onReadAloud}
                    speakingMessageId={speakingMessageId}
                    readOnly={readOnly}
                    isStreaming={isStreaming}
                    onFlashUserActionBar={rowHandlers.onFlashUserActionBar}
                    onRequestEdit={rowHandlers.onRequestEdit}
                    userActionVisibilityClass={userActionVisibilityClass}
                    // Only the streaming answer reads the live thinking state
                    // (ChatMessage's isStreamingTarget) or the edit draft (the
                    // message being edited); the others would re-render with it.
                    thinkingState={streamingMessageId === message.id ? thinkingState : null}
                    expandedThinking={expandedThinking}
                    onToggleThinking={rowHandlers.onToggleThinking}
                    activeBranchPath={activeBranchPath}
                    streamingMessageId={streamingMessageId}
                    liveTimeline={streamingMessageId === message.id ? liveTimeline : null}
                    isImageFile={isImageFile}
                    onDownloadAttachment={rowHandlers.onDownloadAttachment}
                    onLoadAttachment={rowHandlers.onLoadAttachment}
                    onPreviewAttachment={rowHandlers.onPreviewAttachment}
                    onImageClick={rowHandlers.onImageClick}
                    branchData={{
                      parentId,
                      options: branchOptions,
                      selectionIndex: branchSelection,
                      onSelectBranch: rowHandlers.onSelectBranch,
                    }}
                    answerGroup={answerGroup}
                    groupBranchData={groupBranchData}
                    workedGroup={workedGroups.views.get(message.id)}
                    foldedInto={
                      folded ? (folded.isTail ? "tail" : "middle") : undefined
                    }
                    flat={workedGroups.liveMembers.has(message.id)}
                  />
                  {compactingMessageId === message.id ? (
                    <CompactionMarker trigger="manual" status="running" />
                  ) : message.compaction && !message.compaction.undoneAt ? (
                    <CompactionMarker
                      trigger="manual"
                      status="done"
                      freed={message.compaction.freed}
                      tokensBefore={message.compaction.tokensBefore}
                      tokensAfter={message.compaction.tokensAfter}
                      summarizedMessages={message.compaction.summarizedMessages}
                      keptMessages={message.compaction.keptMessages}
                      summary={message.compaction.summary}
                    />
                  ) : null}
                </div>
              );
            })}

          <AiTransitionIndicator visible={showAiTransition} />

          <LivePlan plan={livePlan} />

          <div ref={messagesEndRef} />
          {/* Streaming breathing-room / top-anchor slack. Height is set imperatively
              (never CSS-animated — the no-animating-height rule); !mt-0 stops the
              space-y stack adding a gap when it's collapsed to 0 at rest. */}
          <div ref={bottomSpacerRef} aria-hidden="true" className="!mt-0" style={{ height: 0 }} />
        </div>
      </ScrollArea>
      {!loadingConversation && (
        <ConversationRail messages={railMessages} viewportRef={viewportRef} columnRef={columnRef} topInset={topInset} />
      )}
      {/* One drill-down for the conversation's background tasks, any depth. */}
      <TaskSidePanel />
      <button
        type="button"
        aria-label={t("body.jumpToLatest")}
        title={t("body.jumpToLatest")}
        onClick={handleJumpToBottom}
        className={cn(
          "absolute bottom-4 left-1/2 z-20 flex h-10 w-10 -translate-x-1/2 items-center justify-center rounded-full",
          "border border-border/70 bg-background/85 text-foreground shadow-lg shadow-black/20 backdrop-blur-md",
          "transition-[opacity,transform,background-color,color] duration-500 ease-out hover:bg-background/92 hover:text-primary focus-ring",
          showJumpToBottom
            ? "translate-y-0 scale-100 opacity-100"
            : "pointer-events-none translate-y-4 scale-90 opacity-0",
        )}
      >
        <ArrowDown className="h-5 w-5" aria-hidden="true" />
      </button>
    </div>
    </ChatThumbnailContext.Provider>
  );
}
