import React from "react";
import { Mic, MicOff, PhoneOff, FileText, Check, Sparkles, X } from "lucide-react";
import { HiArrowUp } from "react-icons/hi";
import { VscMicFilled } from "react-icons/vsc";
import { FaStop } from "react-icons/fa6";
// import { RiVoiceprintLine } from "react-icons/ri";
import { PiWaveformBold } from "react-icons/pi";
import { AnimatePresence, motion, useReducedMotion, useAnimationControls } from "framer-motion";
import { useTranslation } from "react-i18next";
import type { TargetAndTransition, Transition } from "framer-motion";

// Spring-with-overshoot tap pulse, matches the one used in ActionBars so the
// feel is consistent across the whole app.
const TAP_PULSE: TargetAndTransition = { scale: [1, 1.28, 1] };
const TAP_PULSE_TRANSITION: Transition = { duration: 0.36, ease: [0.34, 1.56, 0.64, 1] };
// No mode rows: one shared empty list, so the "+" menu's rows memo stays put.
const NO_MODES: ComposerModeToggle[] = [];
import SplitText from "@/shared/ui/react_bits/split_text";
import StarBorder from "@/shared/ui/react_bits/star_border";
import { useVoiceVisualizer, VoiceVisualizer } from "react-voice-visualizer";
import { Loader } from "@/shared/ui/shadcn-io/loader";

import type { ComposerAgentMode, ComposerModeToggle, DictationStatus } from "@/shared/lib/types";
import { ComposerModeChip } from "@/shared/ui/composer-mode-chip";
import { ComposerPlusMenu } from "@/features/chat/components/ComposerPlusMenu";
import { composerMenuItems } from "@/features/chat/lib/composerMenu";
import { detectShortcutPlatform } from "@/shared/lib/shortcuts";
import { DraftHighlight } from "@/features/chat/components/DraftHighlight";
import { SlashCommandMenu } from "@/features/chat/components/SlashCommandMenu";
import { GreetingPet } from "@/features/chat/components/GreetingPet";
import { usePrivatePersona } from "@/features/chat/hooks/usePrivatePersona";
import type { SlashComposer } from "@/features/chat/hooks/useSlashCommands";
import { MIN_TEXTAREA_HEIGHT } from "@/features/chat/hooks/useChatEffects";
import { INTERACTIVE_SURFACE } from "@/shared/lib/consts";
import type {
  Tooltip as TooltipComponent,
  TooltipContent as TooltipContentComponent,
  TooltipTrigger as TooltipTriggerComponent,
} from "@/shared/ui/tooltip";
import type { Textarea as TextareaComponent } from "@/shared/ui/textarea";
import { EASE_ENTER, EASE_EXIT, usePanelMotion } from "@/shared/lib/motion/panels";
import { composerFolds } from "@/features/chat/lib/composerLayout";
import { cn } from "@/shared/lib/utils";
export type { DictationStatus };
export type ChatInputMode = "chat" | "voice";

export type ChatInputBarProps = {
  /** Replace "top-1/2 -translate-y-1/2" with anything you want */
  positionClass?: string;
  mode?: ChatInputMode;
  /**
   * The agent-command mode that is on (Research or Deep research after `/research` or `/deep-research`, the
   * Workflow builder after `/workflow`): its chip sits right of "+", it names
   * the placeholder, and its ✕ or Backspace in an empty composer leaves it.
   */
  agentMode?: ComposerAgentMode | null;
  /**
   * The "+" menu's mode rows, in order (useComposerCommandModes): each
   * switches one agent-command mode — the same state as `agentMode`'s chip.
   * No rows when absent.
   */
  commandModes?: ComposerModeToggle[];
  /**
   * Opens Plugins: Deep research's row leads there when the user has no web
   * search server to run it on (plan 06). No link when absent.
   */
  onOpenPlugins?: (() => void) | null;
  /**
   * Gate the voice-bar mount even when mode === "voice". Used by the empty-conversation
   * sequencing so the persona is fully animated in before the voice-bar slides up at
   * the bottom. Defaults to true (mount immediately when mode is "voice").
   */
  voiceBarVisible?: boolean;
  /**
   * Gate the chat-bar mount when mode === "chat". Used by the empty-conversation
   * reverse sequencing so the persona has fully exited before the chat-bar appears
   * at the centered position. Defaults to true (mount immediately when mode is "chat").
   */
  chatBarVisible?: boolean;

  // State/controls from your page
  attachments: any[];
  isMessagesEmpty?: boolean;
  isPrivateMode: boolean;
  thinkingActive?: boolean;
  isStreaming?: boolean;
  // Slash commands (plan 35): the menu, and the command highlighted in the draft.
  slash?: SlashComposer | null;
  /** The run settings (approval mode + reasoning effort), placed left of the dictation button. */
  runSettingsControl?: React.ReactNode;
  /** The agent-map button, placed right of the attach button. */
  agentMapControl?: React.ReactNode;
  /** The plan button, placed right of the agent-map button. */
  planControl?: React.ReactNode;
  /** Shift+Tab in the draft: the next approval mode. */
  onCycleApprovalMode?: () => void;
  currentMessage: string;
  setCurrentMessage: (v: string) => void;
  handlePaste: React.ClipboardEventHandler<HTMLTextAreaElement>;
  handleSendMessage: () => void;
  handleStopStreaming?: () => void;
  /**
   * While a run streams, a typed message is queued instead of refused (plan 41
   * §3.6): Enter and the send button submit the draft, which the send flow
   * holds as the conversation's one queued message. With no draft the button
   * stays Stop.
   */
  canQueueWhileStreaming?: boolean;
  /**
   * Compact lines just above the composer — the queued message's chip and a
   * background task's approval prompt (plan 41).
   */
  composerNotices?: React.ReactNode;
  /** A message is queued behind the running answer: the composer stays open (two rows). */
  hasQueuedMessage?: boolean;
  /**
   * Why the agent cannot run on the user's providers (plan 47), or null: a
   * draft is kept but not sent (button and Enter); the banner in
   * `composerNotices` says why, and this hint is the Send button's tooltip.
   */
  sendBlockedReason?: string | null;
  /**
   * Why dictation cannot start (the agent is blocked, or OpenAI is off, plan
   * 47 §3.6): shown on the disabled button; the Alt+J shortcut obeys it too.
   */
  dictationUnavailableReason?: string | null;
  /** Why voice mode cannot start, for the same reasons: shown on the disabled button. */
  voiceUnavailableReason?: string | null;

  // Helpers/refs you already have
  isImageFile: (f: any) => boolean;
  getImageUrl: (f: any) => string;
  handleImageClick: (url: string) => void;
  removeAttachment: (i: number) => void;
  handleFileUpload: React.ChangeEventHandler<HTMLInputElement>;
  fileInputRef: React.RefObject<HTMLInputElement>;
  textareaRef: React.RefObject<HTMLTextAreaElement>;
  containerRef: React.Ref<HTMLDivElement>;
  /**
   * How far to lift the composer from its place at the bottom so it sits in the
   * middle of the empty screen (null: no lift). Changes animate, so moving
   * between a conversation and a new chat is one smooth slide.
   */
  liftY?: number | null;
  textareaMaxHeight: number;

  // UI bits you already import in the page
  Tooltip: typeof TooltipComponent;
  TooltipTrigger: typeof TooltipTriggerComponent;
  TooltipContent: typeof TooltipContentComponent;

  // Optional extras available in your page
  toast?: (opts: { title: string; description?: string; duration?: number }) => void;
  onVoiceMode?: () => void;
  voiceStatus?: string;
  voiceMuted?: boolean;
  onCloseVoiceMode?: () => void;
  onToggleVoiceMute?: () => void;
  onVoiceTextSubmit?: (text: string) => void;
  currentAgent?: { name?: string; description?: string } | null;
  Textarea: typeof TextareaComponent;
  onDictationSubmit?: (audioBlob: Blob) => void;
  onDictationStatusChange?: (status: DictationStatus) => void;
  dictationStatus?: DictationStatus;
  dictationRequestSignal?: number;
  dictationCancelSignal?: number;
  // When set, replaces the chat composer inside the same AnimatePresence
  // swap (voice-bar precedent) — used for the pending-HITL approval surface
  // so the action lives at the bottom where the user is already looking.
  // It follows the active theme, like the composer it replaces: both the
  // approval card and the agent's questions sit on the composer's own card.
  hitlTakeover?: React.ReactNode;
  starterSuggestions?: string[];
  onStarterSuggestionSelect?: (suggestion: string) => void;
};

// The random welcome quotes are `composer.welcomeQuotes` in the chat
// catalogue ({{agent}} becomes the agent's name). House style: at most six
// words, plain words only: no punctuation or symbols at all.

export function ChatInputBar(props: ChatInputBarProps) {
  const {
    positionClass = "top-1/2 -translate-y-1/2",
    mode = "chat",
    agentMode = null,
    commandModes = NO_MODES,
    onOpenPlugins = null,
    voiceBarVisible = true,
    chatBarVisible = true,
    isMessagesEmpty = false,
    attachments,
    isPrivateMode,
    thinkingActive,
    isStreaming = false,
    slash = null,
    runSettingsControl = null,
    agentMapControl = null,
    planControl = null,
    onCycleApprovalMode,
    currentMessage,
    setCurrentMessage,
    handlePaste,
    handleSendMessage,
    handleStopStreaming,
    canQueueWhileStreaming = false,
    composerNotices = null,
    hasQueuedMessage = false,
    sendBlockedReason = null,
    dictationUnavailableReason = null,
    voiceUnavailableReason = null,
    isImageFile,
    getImageUrl,
    handleImageClick,
    removeAttachment,
    handleFileUpload,
    fileInputRef,
    textareaRef,
    containerRef,
    liftY = null,
    textareaMaxHeight,
    Tooltip,
    TooltipTrigger,
    TooltipContent,
    toast,
    onVoiceMode,
    voiceStatus,
    voiceMuted = false,
    onCloseVoiceMode,
    onToggleVoiceMute,
    onVoiceTextSubmit,
    currentAgent,
    Textarea,
    onDictationSubmit,
    onDictationStatusChange,
    dictationStatus = "idle",
    dictationRequestSignal,
    dictationCancelSignal,
    hitlTakeover,
    starterSuggestions = [],
    onStarterSuggestionSelect,
  } = props;
  const { t } = useTranslation("chat");
  const welcomeQuotes = t("composer.welcomeQuotes", {
    returnObjects: true,
    agent: currentAgent?.name ?? t("composer.agentFallback"),
  });
  const quoteCount = welcomeQuotes.length;

  // Pick a starting quote whenever agent changes or the empty-state toggles on
  const [quoteIndex, setQuoteIndex] = React.useState<number>(() =>
    Math.floor(Math.random() * quoteCount),
  );

  // Reset the starting quote when agent changes OR when the empty-state appears
  React.useEffect(() => {
    if (!isMessagesEmpty) return;
    setQuoteIndex(Math.floor(Math.random() * quoteCount));
  }, [currentAgent?.name, isMessagesEmpty, quoteCount]);

  // Rotate to a different random quote every 5s while empty-state is visible
  React.useEffect(() => {
    if (!isMessagesEmpty) return;
    const id = setInterval(() => {
      setQuoteIndex((prev) => {
        if (quoteCount < 2) return prev;
        let next = prev;
        // ensure the next quote differs from the current one
        while (next === prev) {
          next = Math.floor(Math.random() * quoteCount);
        }
        return next;
      });
    }, 8000);
    return () => clearInterval(id);
  }, [isMessagesEmpty, quoteCount]);

  // Final string with agent name injected
  // A language with fewer quotes than the last one: wrap the index.
  const welcomeQuote = welcomeQuotes[quoteIndex % quoteCount] ?? "";

  const agentDisplayName = React.useMemo(() => {
    const rawName = currentAgent?.name?.trim();
    if (!rawName) return null;
    return /agent$/i.test(rawName) ? rawName : t("composer.agentName", { name: rawName });
  }, [currentAgent?.name, t]);

  // No agent selected → keep the placeholder vague rather than naming one.
  const messagePlaceholder = agentMode
    ? (agentMode.placeholder ?? t("composer.placeholder.agent", { agent: agentMode.label }))
    : agentDisplayName
      ? t("composer.placeholder.agent", { agent: agentDisplayName })
      : t("composer.placeholder.default");
  const hasDraft = Boolean(currentMessage.trim() || attachments.length > 0);
  // A draft typed while the run streams is queued, not refused (plan 41).
  const queueOnSend = Boolean(isStreaming && canQueueWhileStreaming && hasDraft);
  // With no draft the round button starts voice mode, which needs OpenAI on (plan 47).
  const voiceUnavailable = Boolean(!isStreaming && !hasDraft && voiceUnavailableReason);
  // A draft the blocked agent can't take: sending (or queueing behind the
  // running answer) is refused. While a run streams with nothing to queue the
  // button is Stop, which always works.
  const sendUnavailable = Boolean(sendBlockedReason && hasDraft && (queueOnSend || !isStreaming));
  // A draft whose command is an action (`/rename …`) runs it instead of sending.
  // The send button turns into Stop the moment a send clears the draft (a
  // message queued while the answer runs, or a fresh run starting). A second
  // tap or a repeated key meant for the send then lands on Stop and ends the
  // answer the user just added to. Stop is ignored for a short moment after a
  // send, and a send by click hands focus back to the textarea, so Enter or
  // Space afterwards never presses the now-Stop button.
  const submittedAtRef = React.useRef(0);
  const STOP_GRACE_MS = 800;
  // A send from the new chat: the greeting holds on while its pet jumps
  // (GreetingPet reads it through the greeting's AnimatePresence).
  const [greetingSent, setGreetingSent] = React.useState(false);
  const submitDraft = () => {
    if (slash?.submitAction()) return;
    // A blocked agent keeps the draft: nothing is sent, the banner says why.
    if (sendBlockedReason) return;
    submittedAtRef.current = Date.now();
    if (isMessagesEmpty) setGreetingSent(true);
    handleSendMessage();
  };
  // The greeting's headline and the composer's card: the pet plays with them.
  const greetingHeadlineRef = React.useRef<HTMLDivElement>(null);
  // A private chat's persona: picked when the chat starts (Private mode
  // switched on), kept for that chat. Here, not in the greeting, because the
  // composer stays mounted while the greeting comes and goes.
  const privatePersona = usePrivatePersona(isPrivateMode);

  // The highlighted-command mirror behind the textarea (DraftHighlight): kept
  // scrolled with it, and wrapping at the same column as its scrollbar comes
  // and goes. Synced when the draft changes and when the textarea resizes, not
  // after every render: reading offsetWidth forces a layout, and the composer
  // re-renders on every streamed token (plan 45).
  // The textarea grows with its text up to `textareaMaxHeight`. It lives here,
  // with the text, rather than in the shell's layout hook: there it made every
  // keystroke re-render the whole workspace (plan 45).
  React.useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.maxHeight = `${textareaMaxHeight}px`;
    textarea.style.height = "auto";
    const nextHeight = Math.min(textarea.scrollHeight, textareaMaxHeight);
    textarea.style.height = `${Math.max(nextHeight, MIN_TEXTAREA_HEIGHT)}px`;
  }, [textareaRef, currentMessage, attachments.length, textareaMaxHeight, isMessagesEmpty]);

  const draftCommand = slash?.found ?? null;

  // The "+" menu's rows (Upload, Workflow, Commands), rebuilt only when what
  // they show changes — not on every keystroke.
  const shortcutPlatform = React.useMemo(() => detectShortcutPlatform(), []);
  const slashCommands = slash ? slash.commands : null;
  // `openMenu` changes with the draft; read it when the row is chosen.
  const slashRef = React.useRef(slash);
  slashRef.current = slash;
  const plusMenuItems = React.useMemo(
    () =>
      composerMenuItems({
        t,
        platform: shortcutPlatform,
        onUpload: () => fileInputRef.current?.click(),
        modes: commandModes,
        commands: slashCommands,
        onCommands: () => slashRef.current?.openMenu(),
        onConnectWebSearch: onOpenPlugins,
      }),
    [t, shortcutPlatform, fileInputRef, commandModes, slashCommands, onOpenPlugins],
  );
  const draftMirrorRef = React.useRef<HTMLDivElement>(null);
  const [draftScrollbarWidth, setDraftScrollbarWidth] = React.useState(0);
  const syncDraftMirror = React.useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    if (draftMirrorRef.current) draftMirrorRef.current.scrollTop = textarea.scrollTop;
    const width = textarea.offsetWidth - textarea.clientWidth;
    setDraftScrollbarWidth((current) => (current === width ? current : width));
  }, [textareaRef]);
  React.useLayoutEffect(syncDraftMirror, [syncDraftMirror, currentMessage, draftCommand]);
  React.useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => syncDraftMirror());
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [textareaRef, syncDraftMirror]);

  const voiceClosePulse = useAnimationControls();
  const voiceMutePulse = useAnimationControls();

  const attachmentStripRef = React.useRef<HTMLDivElement | null>(null);
  const [attachmentFade, setAttachmentFade] = React.useState({ left: false, right: false });

  // Measure the AnimatePresence inner content and animate the wrapper's actual
  // `height` to the measured value. We need a real height transition (not a scale
  // transform) so the flex container reflows during the animation — this is what
  // makes the body shell grow/shrink smoothly when chat-bar (~150px) swaps with
  // voice-bar (~75px), instead of snapping and dropping the persona.
  const innerMeasureRef = React.useRef<HTMLDivElement | null>(null);
  const [measuredInnerHeight, setMeasuredInnerHeight] = React.useState<number | undefined>(
    undefined,
  );
  React.useEffect(() => {
    const el = innerMeasureRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const next = entry.contentRect.height;
        setMeasuredInnerHeight((prev) => (prev === next ? prev : next));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const orderedAttachments = React.useMemo(() => {
    const indexed = attachments.map((file, index) => ({
      file,
      index,
      isImage: isImageFile(file),
    }));
    return [...indexed.filter((item) => item.isImage), ...indexed.filter((item) => !item.isImage)];
  }, [attachments, isImageFile]);

  // Preview URLs, minted once per attachment list rather than per render.
  // `getImageUrl` calls URL.createObjectURL for a File, and an object URL has no
  // TTL and is never garbage collected — it pins the file until revoked or the
  // document unloads. Calling it inline in the JSX below meant a brand-new,
  // permanently-pinned URL for every attached image on *every keystroke* in the
  // composer. Indexed to match `attachments`, so the ordered list can look up by
  // its original index.
  const attachmentPreviewUrls = React.useMemo(
    () => attachments.map((file) => (isImageFile(file) ? getImageUrl(file) : "")),
    [attachments, isImageFile, getImageUrl],
  );

  React.useEffect(() => {
    return () => {
      // Only revoke what we minted — getImageUrl also returns data: and remote
      // URLs, which must not be revoked.
      attachmentPreviewUrls.forEach((url) => {
        if (url.startsWith("blob:")) URL.revokeObjectURL(url);
      });
    };
  }, [attachmentPreviewUrls]);

  const updateAttachmentFade = React.useCallback(() => {
    const node = attachmentStripRef.current;
    if (!node) {
      setAttachmentFade({ left: false, right: false });
      return;
    }

    const { scrollLeft, clientWidth, scrollWidth } = node;
    const maxScrollLeft = Math.max(0, scrollWidth - clientWidth);
    setAttachmentFade({
      left: scrollLeft > 2,
      right: maxScrollLeft - scrollLeft > 2,
    });
  }, []);

  React.useEffect(() => {
    updateAttachmentFade();
  }, [attachments.length, orderedAttachments, updateAttachmentFade]);

  React.useEffect(() => {
    const handleResize = () => updateAttachmentFade();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [updateAttachmentFade]);

  const prefersReducedMotion = useReducedMotion();

  const submitAfterStopRef = React.useRef(false);
  const cancelRequestedRef = React.useRef(false);

  const recorderControls = useVoiceVisualizer({
    onStartRecording: () => {
      submitAfterStopRef.current = false;
      cancelRequestedRef.current = false;
      onDictationStatusChange?.("recording");
    },
    onStopRecording: () => {
      if (cancelRequestedRef.current) {
        cancelRequestedRef.current = false;
        onDictationStatusChange?.("idle");
        return;
      }
      onDictationStatusChange?.(submitAfterStopRef.current ? "submitting" : "review");
    },
    onClearCanvas: () => {
      if (dictationStatus !== "submitting") {
        onDictationStatusChange?.("idle");
      }
    },
    onErrorPlayingAudio: (error) => {
      toast?.({
        title: t("composer.dictation.errorTitle"),
        description: error.message,
        duration: 4000,
      });
    },
  });

  // Amplify waveform amplitudes so quieter speech still animates visibly.
  const VOICE_VISUALIZER_GAIN = 1.8;

  const boostedAudioData = React.useMemo(() => {
    const source = recorderControls.audioData;
    if (!source || source.length === 0) {
      return source;
    }

    const boosted = new Uint8Array(source.length);
    for (let i = 0; i < source.length; i += 1) {
      const centered = source[i] - 128;
      const amplified = 128 + centered * VOICE_VISUALIZER_GAIN;
      boosted[i] = amplified < 0 ? 0 : amplified > 255 ? 255 : Math.round(amplified);
    }
    return boosted;
  }, [recorderControls.audioData]);

  const visualizerControls = React.useMemo(
    () =>
      boostedAudioData ? { ...recorderControls, audioData: boostedAudioData } : recorderControls,
    [boostedAudioData, recorderControls],
  );

  const {
    startRecording,
    stopRecording,
    clearCanvas,
    recordedBlob,
    isRecordingInProgress,
    isProcessingStartRecording,
    isProcessingRecordedAudio,
    _setIsProcessingAudioOnComplete,
  } = recorderControls;

  const isDictationProcessing = isProcessingStartRecording || isProcessingRecordedAudio;
  const isDictationSubmitting = dictationStatus === "submitting";
  const isInDictationMode = dictationStatus !== "idle";
  const isDictationBusy = isDictationProcessing || isDictationSubmitting;

  React.useEffect(() => {
    if (!isProcessingRecordedAudio) {
      try {
        _setIsProcessingAudioOnComplete?.(false);
      } catch {
        // ignore
      }
    }
  }, [isProcessingRecordedAudio, _setIsProcessingAudioOnComplete]);

  const handleDictationRequest = React.useCallback(() => {
    if (isDictationBusy || dictationStatus !== "idle") return;
    try {
      submitAfterStopRef.current = false;
      cancelRequestedRef.current = false;
      startRecording();
      onDictationStatusChange?.("recording");
    } catch (error) {
      const message = error instanceof Error ? error.message : t("composer.dictation.micAccessFailed");
      toast?.({
        title: t("composer.dictation.micUnavailable"),
        description: message,
        duration: 4000,
      });
      onDictationStatusChange?.("idle");
      submitAfterStopRef.current = false;
    }
  }, [dictationStatus, isDictationBusy, onDictationStatusChange, startRecording, t, toast]);

  const lastDictationRequestSignalRef = React.useRef(dictationRequestSignal ?? 0);
  React.useEffect(() => {
    const nextSignal = dictationRequestSignal ?? 0;
    if (nextSignal === 0 || nextSignal === lastDictationRequestSignalRef.current) {
      return;
    }
    lastDictationRequestSignalRef.current = nextSignal;
    // The Alt+J shortcut asks through this signal: it obeys the same reason
    // the disabled mic shows (the signal is consumed, so it never fires late).
    if (dictationUnavailableReason) return;
    handleDictationRequest();
  }, [dictationRequestSignal, dictationUnavailableReason, handleDictationRequest]);

  const handleCancelDictation = React.useCallback(() => {
    if (dictationStatus === "idle" || dictationStatus === "submitting") return;
    cancelRequestedRef.current = true;
    try {
      if (isRecordingInProgress) {
        stopRecording();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : t("composer.dictation.stopFailed");
      toast?.({
        title: t("composer.dictation.errorTitle"),
        description: message,
        duration: 3000,
      });
    }
    onDictationStatusChange?.("idle");
    clearCanvas();
    submitAfterStopRef.current = false;
    try {
      _setIsProcessingAudioOnComplete?.(false);
    } catch {
      // ignore
    }
  }, [
    clearCanvas,
    dictationStatus,
    isRecordingInProgress,
    onDictationStatusChange,
    stopRecording,
    t,
    toast,
    _setIsProcessingAudioOnComplete,
  ]);

  const lastDictationCancelSignalRef = React.useRef(dictationCancelSignal ?? 0);
  React.useEffect(() => {
    const nextSignal = dictationCancelSignal ?? 0;
    if (nextSignal === 0 || nextSignal === lastDictationCancelSignalRef.current) {
      return;
    }
    lastDictationCancelSignalRef.current = nextSignal;
    handleCancelDictation();
  }, [dictationCancelSignal, handleCancelDictation]);

  const handleConfirmDictation = React.useCallback(() => {
    if (dictationStatus === "idle" || dictationStatus === "submitting") return;
    cancelRequestedRef.current = false;
    if (isRecordingInProgress) {
      try {
        submitAfterStopRef.current = true;
        onDictationStatusChange?.("submitting");
        stopRecording();
      } catch (error) {
        submitAfterStopRef.current = false;
        onDictationStatusChange?.("recording");
        const message = error instanceof Error ? error.message : t("composer.dictation.stopFailed");
        toast?.({
          title: t("composer.dictation.errorTitle"),
          description: message,
          duration: 3000,
        });
      }
      return;
    }

    if (!recordedBlob) {
      toast?.({
        title: t("composer.dictation.noRecordingTitle"),
        description: t("composer.dictation.noRecordingBody"),
        duration: 2500,
      });
      return;
    }

    submitAfterStopRef.current = false;
    onDictationStatusChange?.("submitting");
    onDictationSubmit?.(recordedBlob);
    try {
      _setIsProcessingAudioOnComplete?.(false);
    } catch {
      // ignore
    }
  }, [
    dictationStatus,
    isRecordingInProgress,
    onDictationSubmit,
    recordedBlob,
    stopRecording,
    t,
    toast,
    _setIsProcessingAudioOnComplete,
  ]);

  React.useEffect(() => {
    if (!submitAfterStopRef.current) return;
    if (!recordedBlob) return;
    submitAfterStopRef.current = false;
    onDictationStatusChange?.("submitting");
    onDictationSubmit?.(recordedBlob);
    try {
      _setIsProcessingAudioOnComplete?.(false);
    } catch {
      // ignore
    }
  }, [recordedBlob, onDictationStatusChange, onDictationSubmit, _setIsProcessingAudioOnComplete]);

  const lastStatusRef = React.useRef<DictationStatus>(dictationStatus);
  React.useEffect(() => {
    if (dictationStatus === "idle" && lastStatusRef.current !== "idle") {
      clearCanvas();
      try {
        _setIsProcessingAudioOnComplete?.(false);
      } catch {
        // ignore
      }
    }
    lastStatusRef.current = dictationStatus;
  }, [clearCanvas, dictationStatus, _setIsProcessingAudioOnComplete]);

  // The dictation waveform is drawn on a canvas, which cannot resolve CSS
  // variables, so its bars take the theme's foreground as a literal colour,
  // read from the composer when a recording opens.
  const composerSurfaceRef = React.useRef<HTMLDivElement>(null);
  const [waveForeground, setWaveForeground] = React.useState("0 0% 100%");
  React.useLayoutEffect(() => {
    if (!isInDictationMode || !composerSurfaceRef.current) return;
    const value = getComputedStyle(composerSurfaceRef.current).getPropertyValue("--foreground").trim();
    if (value) setWaveForeground(value);
  }, [isInDictationMode]);

  // One row or two (`composerFolds`): idle, the composer is "+", the
  // placeholder and mic + send on one line; focus, text, an attachment, a mode
  // chip, a queued message, an open menu or dictation give it today's two rows.
  // The same elements move between the two (a grid whose areas change, each
  // part a framer `layout` node), so focus and the textarea are never remounted.
  const composerShellRef = React.useRef<HTMLDivElement>(null);
  const [composerFocused, setComposerFocused] = React.useState(false);
  const [imeComposing, setImeComposing] = React.useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = React.useState(false);
  React.useEffect(() => {
    // Focus inside the composer, or in a menu or popover it opened (Radix
    // renders those in a portal), keeps it open; focus anywhere else folds it.
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target && composerShellRef.current?.contains(target)) setComposerFocused(true);
      else if (!target?.closest("[data-radix-popper-content-wrapper]")) setComposerFocused(false);
    };
    const onFocusOut = (event: FocusEvent) => {
      // Focus going nowhere (a click on the page): fold, unless it stays inside.
      if (event.relatedTarget === null && composerShellRef.current?.contains(event.target as Node)) {
        setComposerFocused(false);
      }
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);
  const folded = composerFolds({
    draft: currentMessage,
    attachmentCount: attachments.length,
    hasModeChip: Boolean(agentMode),
    hasQueued: hasQueuedMessage,
    focused: composerFocused,
    menuOpen: plusMenuOpen || Boolean(slash?.open),
    dictating: dictationStatus !== "idle",
    composing: imeComposing,
    isNewChat: isMessagesEmpty,
  });
  // ~220 ms out, quicker back in; reduced motion: an instant switch.
  const foldTransition: Transition = prefersReducedMotion
    ? { duration: 0 }
    : folded
      ? { duration: 0.16, ease: EASE_EXIT }
      : { duration: 0.22, ease: EASE_ENTER };
  const foldLayout = prefersReducedMotion ? false : true;
  // Folded, the text is one line (a long placeholder is cut, never wrapped);
  // open, it wraps again: size the textarea to what it now holds.
  React.useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    const nextHeight = Math.min(textarea.scrollHeight, textareaMaxHeight);
    textarea.style.height = `${Math.max(nextHeight, MIN_TEXTAREA_HEIGHT)}px`;
  }, [folded, textareaRef, textareaMaxHeight]);

  const isCancelDisabled = isDictationSubmitting;
  const confirmButtonDisabled = (!isRecordingInProgress && !recordedBlob) || isDictationSubmitting;

  const canSubmitVoiceText = currentMessage.trim().length > 0;
  const rm = prefersReducedMotion ?? false;
  // The chat, voice and HITL bars hand over with the shared dock motion.
  const { dock } = usePanelMotion();

  // The lift animates only when the screen changes (conversation <-> new
  // chat), and only while the chat bar is the visible bar: in an empty
  // conversation voice mode moves the slot between the lifted spot and the
  // bottom while the bar is empty (useVoiceBodyTransition), and the voice bar
  // must appear in its place rather than slide in from the middle. Any other
  // change (the window resizing, the box growing while the user types) applies
  // at once, so the box never lags behind its own size.
  const liftKey = isMessagesEmpty;
  const lastLiftKeyRef = React.useRef(liftKey);
  const [liftAnimating, setLiftAnimating] = React.useState(false);
  if (lastLiftKeyRef.current !== liftKey) {
    lastLiftKeyRef.current = liftKey;
    if (!liftAnimating) setLiftAnimating(true);
  }
  React.useEffect(() => {
    if (!liftAnimating) return;
    const timer = window.setTimeout(() => setLiftAnimating(false), 600);
    return () => window.clearTimeout(timer);
  }, [liftAnimating, liftKey]);
  const animateLift = liftAnimating && !rm && mode === "chat" && chatBarVisible;
  const isLifted = liftY !== null;
  // Starter chips belong to the chat bar: never under the voice bar or the
  // approval takeover.
  const showStarterSuggestions =
    starterSuggestions.length > 0 && mode === "chat" && chatBarVisible && !hitlTakeover;
  return (
    // Always in the same place (sticky at the bottom); the empty screen lifts it
    // with a transform, so it stays mounted and glides between the two spots.
    // The composer follows the active theme (styles/composer.css), and so does
    // a takeover in its place (the approval card, the agent's questions).
    <motion.div
      ref={containerRef}
      initial={false}
      animate={{ y: liftY ?? 0 }}
      transition={{
        y: animateLift ? { duration: 0.45, ease: [0.22, 1, 0.36, 1] } : { duration: 0 },
      }}
      className={positionClass}
    >
      <motion.div
        animate={{ height: measuredInnerHeight ?? "auto" }}
        transition={{ duration: rm ? 0 : 0.38, ease: [0.22, 1, 0.36, 1] }}
        style={{
          width: "100%",
          display: "flex",
          flexDirection: "column",
          // At the bottom the bar grows/shrinks from the bottom (flex-end) so
          // the persona above it doesn't jump during the chat<->voice swap.
          // Lifted on the empty screen it top-anchors (flex-start) so the
          // height animation reveals new textarea lines DOWNWARD, never up.
          justifyContent: isLifted ? "flex-start" : "flex-end",
        }}
      >
        <div ref={innerMeasureRef} style={{ width: "100%" }}>
          <AnimatePresence mode="wait">
            {mode === "voice" ? (
              voiceBarVisible ? (
                <motion.div
                  key="voice-bar"
                  {...dock}
                  style={{ transformOrigin: "center bottom" }}
                >
                  <div className="relative mx-auto max-w-3xl pointer-events-auto">
                    <div
                      className="composer-shell z-20"
                      data-busy={voiceStatus === "thinking" || voiceStatus === "speaking"}
                    >
                    <div aria-hidden className="composer-glow" />
                    <div aria-hidden className="composer-ring" />
                    <div className="composer-surface px-3 py-3">
                      <div className="flex items-center gap-2">
                        <Tooltip delayDuration={0}>
                          <TooltipTrigger asChild>
                            <button
                              type="button"
                              onClick={() => {
                                onCloseVoiceMode?.();
                                voiceClosePulse.start(TAP_PULSE, TAP_PULSE_TRANSITION);
                              }}
                              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-destructive/40 bg-destructive/10 text-destructive transition-smooth hover:bg-destructive/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive/50"
                              aria-label={t("composer.voice.close")}
                            >
                              <motion.span animate={voiceClosePulse} className="inline-flex">
                                <PhoneOff size={18} />
                              </motion.span>
                            </button>
                          </TooltipTrigger>
                          <TooltipContent side="top" align="center">
                            <p>{t("composer.voice.close")}</p>
                          </TooltipContent>
                        </Tooltip>

                        <Tooltip delayDuration={0}>
                          <TooltipTrigger asChild>
                            <button
                              type="button"
                              onClick={() => {
                                onToggleVoiceMute?.();
                                voiceMutePulse.start(TAP_PULSE, TAP_PULSE_TRANSITION);
                              }}
                              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border/70 bg-background/70 text-muted-foreground transition-smooth hover:bg-[hsl(var(--hover-surface))] focus-ring"
                              aria-label={voiceMuted ? t("composer.voice.unmute") : t("composer.voice.mute")}
                            >
                              <motion.span animate={voiceMutePulse} className="inline-flex">
                                {/* The mic is a narrow glyph: 19px gives it the weight of the 18px phone beside it. */}
                                {voiceMuted ? <MicOff size={19} /> : <Mic size={19} />}
                              </motion.span>
                            </button>
                          </TooltipTrigger>
                          <TooltipContent side="top" align="center">
                            <p>{voiceMuted ? t("composer.voice.unmute") : t("composer.voice.mute")}</p>
                          </TooltipContent>
                        </Tooltip>

                        <div className="min-w-0 flex-1">
                          <Textarea
                            ref={(textarea: any) => {
                              (textareaRef as any).current = textarea;
                            }}
                            value={currentMessage}
                            onChange={(e: any) => setCurrentMessage(e.target.value)}
                            placeholder={
                              voiceStatus === "connecting"
                                ? t("composer.placeholder.voiceConnecting")
                                : t("composer.placeholder.voiceTyping")
                            }
                            onKeyDown={(e: any) => {
                              if (e.key === "Enter" && !e.shiftKey && canSubmitVoiceText) {
                                e.preventDefault();
                                onVoiceTextSubmit?.(currentMessage);
                                setCurrentMessage("");
                              }
                            }}
                            className="max-h-24 min-h-[44px] w-full resize-none overflow-y-auto border-0 bg-transparent px-3 py-3 text-base text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-0 focus-visible:ring-0 focus-visible:ring-offset-0"
                            rows={1}
                          />
                        </div>

                        <StarBorder
                          as="button"
                          innerClassName="w-11 h-11"
                          className="shadow-elegant active:scale-110 hover:opacity-90 transition-smooth"
                          color="hsl(var(--primary))"
                          thickness={2}
                          onClick={() => {
                            if (!canSubmitVoiceText) return;
                            onVoiceTextSubmit?.(currentMessage);
                            setCurrentMessage("");
                          }}
                          disabled={!canSubmitVoiceText}
                        >
                          <HiArrowUp size={18} />
                        </StarBorder>
                      </div>
                    </div>
                    </div>
                  </div>
                </motion.div>
              ) : null
            ) : hitlTakeover ? (
              <motion.div
                key="hitl-bar"
                {...dock}
                style={{ transformOrigin: "center bottom" }}
              >
                <div className="relative mx-auto max-w-3xl pointer-events-auto">
                  {hitlTakeover}
                </div>
              </motion.div>
            ) : chatBarVisible ? (
              <motion.div
                key="chat-bar"
                {...dock}
                style={{ transformOrigin: "center bottom" }}
                className="relative"
              >
                {/* The greeting floats above the composer instead of taking
                    space, so it can fade in and out without moving the box.
                    Its height is measured (data-composer-above) to center it
                    with the composer. Phones show only the pet and a one-line
                    greeting (the description is md+), so the pet stays down to
                    520px of height (an iPhone SE with its bars still fits); only
                    shorter windows (a phone held sideways) drop it. */}
                <AnimatePresence custom={greetingSent && !rm} onExitComplete={() => setGreetingSent(false)}>
                  {isMessagesEmpty && (
                    <motion.div
                      key="greeting"
                      data-composer-above
                      className="pointer-events-none absolute inset-x-0 bottom-full pb-4 text-center md:pb-6"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1, transition: { duration: 0.3, delay: rm ? 0 : 0.2 } }}
                      // After a send it waits for the pet's jump before fading.
                      variants={{
                        exit: (sent: boolean) => ({ opacity: 0, transition: { duration: 0.15, delay: sent ? 0.75 : 0 } }),
                      }}
                      exit="exit"
                    >
                      <GreetingPet
                        busy={isStreaming || Boolean(thinkingActive)}
                        typing={hasDraft}
                        headlineRef={greetingHeadlineRef}
                        composerRef={composerSurfaceRef}
                        persona={privatePersona}
                        className="mx-auto -mb-1 size-20 md:size-36 [@media(max-height:520px)]:hidden"
                      />

                      {/* Random welcome quote: room for two lines, so a longer
                          quote never changes the greeting's height. */}
                      <div ref={greetingHeadlineRef} className="flex h-[4rem] flex-col justify-center md:h-[4.75rem]">
                        <AnimatePresence mode="wait" initial={false}>
                          <motion.div
                            key={quoteIndex}
                            variants={{
                              exit: { opacity: 0, y: prefersReducedMotion ? 0 : -8 },
                            }}
                            exit="exit"
                            transition={{ duration: 0.35, ease: "easeOut" }}
                            initial={false}
                            className="text-xl md:text-2xl font-bold mb-2 md:mb-3"
                          >
                            <SplitText
                              text={welcomeQuote}
                              tag="h2"
                              offsetY={8}
                              duration={1}
                              delay={25}
                            />
                          </motion.div>
                        </AnimatePresence>
                      </div>

                      {/* The agent's description as a softer subline, from md up: on a phone it
                          crowds the greeting, so only the greeting shows there. */}
                      {currentAgent?.description && (
                        <p className="mx-auto hidden max-w-md text-lg text-muted-foreground md:block [@media(max-height:560px)]:hidden">
                          {currentAgent.description}
                        </p>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>

                <div className="relative mx-auto max-w-3xl pointer-events-auto">
                  <AnimatePresence>
                    {slash?.open ? <SlashCommandMenu key="slash-menu" slash={slash} /> : null}
                  </AnimatePresence>
                  {composerNotices}
                  {/* Floating Input Container: the shell carries the focus,
                      busy and private states for the moving light
                      (styles/composer.css). */}
                  <div
                    ref={composerShellRef}
                    className="composer-shell z-20"
                    data-tour="composer"
                    data-busy={Boolean(isStreaming || thinkingActive)}
                    data-private={isPrivateMode}
                    data-folded={folded}
                    data-testid="composer-shell"
                  >
                  {/* The card, its halo and its hairline change size together
                      (framer `layout`: a transform, only when the fold flips). */}
                  <motion.div
                    aria-hidden
                    className="composer-glow"
                    layout={foldLayout}
                    layoutDependency={folded}
                    transition={foldTransition}
                    style={{ borderRadius: 28 }}
                  />
                  <motion.div
                    aria-hidden
                    className="composer-ring"
                    layout={foldLayout}
                    layoutDependency={folded}
                    transition={foldTransition}
                    style={{ borderRadius: 28 }}
                  />
                  <motion.div
                    ref={composerSurfaceRef}
                    className={cn("composer-surface", folded ? "px-2 py-1" : "px-3 pt-3 pb-1")}
                    layout={foldLayout}
                    layoutDependency={folded}
                    transition={foldTransition}
                    style={{ borderRadius: 28 }}
                    onMouseDown={(event) => {
                      // A press on the card's own surface (not a control) goes to the
                      // text, as on Claude.ai: the bar opens instead of losing focus.
                      const target = event.target as HTMLElement;
                      if (target.closest("button, a, input, textarea, [role='button'], [role='menu']")) return;
                      event.preventDefault();
                      textareaRef.current?.focus();
                    }}
                  >
                    <div className="flex flex-col">
                      <div
                        className={`transition-all duration-200 overflow-hidden ${attachments.length ? "mb-4 opacity-100" : "mb-0 opacity-0"}`}
                      >
                        {attachments.length > 0 && (
                          <div className="relative overflow-hidden rounded-2xl">
                            <div
                              ref={attachmentStripRef}
                              onScroll={updateAttachmentFade}
                              className="attachment-strip-scroll overflow-x-auto px-2 pr-7 pb-1"
                            >
                              <div className="flex min-w-max flex-nowrap items-center gap-2">
                                {/* The chip pairs `bg-secondary` with
                                    `text-secondary-foreground`. Without the explicit
                                    foreground the filename inherited from the composer
                                    and rendered near-white on a near-white chip in
                                    light mode — invisible. */}
                                {orderedAttachments.map(({ file, index, isImage }) => {
                                  return (
                                    <div
                                      key={index}
                                      className={`relative shrink-0 overflow-hidden rounded-2xl border border-border bg-secondary/70 text-secondary-foreground shadow-card ${
                                        isImage
                                          ? "flex items-center p-1.5"
                                          : "flex items-center gap-2.5 px-3 py-2.5 max-w-[14rem] md:max-w-[16rem]"
                                      }`}
                                    >
                                      {isImage ? (
                                        <div className="flex items-center">
                                          <img
                                            src={attachmentPreviewUrls[index]}
                                            alt={t("composer.attachment.preview")}
                                            className="h-14 w-14 rounded-xl object-cover cursor-pointer"
                                            onClick={() =>
                                              handleImageClick(attachmentPreviewUrls[index])
                                            }
                                          />
                                        </div>
                                      ) : (
                                        <>
                                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                                            <FileText size={16} className="text-primary" />
                                          </div>
                                          <div className="min-w-0 flex-1 pr-5">
                                            <span className="block truncate text-sm font-medium">
                                              {file.name}
                                            </span>
                                          </div>
                                        </>
                                      )}
                                      <button
                                        onClick={() => removeAttachment(index)}
                                        className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-background/90 text-destructive shadow-sm ring-1 ring-border/70 backdrop-blur transition-smooth after:absolute after:-inset-1.5 hover:text-destructive/80 max-md:after:-inset-3 focus-ring"
                                        aria-label={t("composer.attachment.remove")}
                                      >
                                        <X
                                          size={12}
                                          strokeWidth={2.5}
                                          className="pointer-events-none"
                                        />
                                      </button>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                            {attachmentFade.left && (
                              <div className="pointer-events-none absolute inset-y-0 left-0 w-5 rounded-l-2xl bg-gradient-to-r from-card via-card/88 to-transparent" />
                            )}
                            {attachmentFade.right && (
                              <div className="pointer-events-none absolute inset-y-0 right-0 w-5 rounded-r-2xl bg-gradient-to-l from-card via-card/88 to-transparent" />
                            )}
                          </div>
                        )}
                      </div>

                      {/* One row (folded): "+", the text, mic + send. Two rows: the
                          text on top, the controls under it. The same three parts
                          in a grid whose areas change; each glides to its place. */}
                      <div
                        className="grid items-center"
                        data-testid="composer-grid"
                        style={
                          folded
                            ? {
                                gridTemplateColumns: "auto minmax(0, 1fr) auto",
                                gridTemplateAreas: '"left text right"',
                                columnGap: 4,
                              }
                            : {
                                gridTemplateColumns: "minmax(0, 1fr) auto",
                                gridTemplateAreas: '"text text" "left right"',
                                columnGap: 12,
                              }
                        }
                      >
                      {/* Text Input Area */}
                      <motion.div
                        className="relative w-full min-w-0"
                        style={{ gridArea: "text" }}
                        layout={foldLayout ? "position" : false}
                        layoutDependency={folded}
                        transition={foldTransition}
                      >
                        {draftCommand && dictationStatus === "idle" ? (
                          <DraftHighlight
                            ref={draftMirrorRef}
                            text={currentMessage}
                            found={draftCommand}
                            scrollbarWidth={draftScrollbarWidth}
                            className="px-4 py-3 text-base text-foreground"
                          />
                        ) : null}
                        {dictationStatus === "idle" ? (
                          <Textarea
                            ref={(textarea: any) => {
                              (textareaRef as any).current = textarea;
                            }}
                            value={currentMessage}
                            onChange={(e: any) =>
                              slash
                                ? slash.onDraftChange(e.target.value, e.target.selectionStart ?? e.target.value.length)
                                : setCurrentMessage(e.target.value)
                            }
                            onSelect={(e: React.SyntheticEvent<HTMLTextAreaElement>) =>
                              slash?.onCaretMove(e.currentTarget.selectionStart ?? 0)
                            }
                            onScroll={syncDraftMirror}
                            onPaste={handlePaste}
                            placeholder={messagePlaceholder}
                            aria-expanded={slash?.open ?? undefined}
                            aria-controls={slash?.open ? "slash-command-menu" : undefined}
                            onCompositionStart={() => setImeComposing(true)}
                            onCompositionEnd={() => setImeComposing(false)}
                            onKeyDown={(e: any) => {
                              if (slash?.onKeyDown(e)) return;
                              // Esc on an empty bar puts it away: blurred, it folds to one row.
                              if (
                                e.key === "Escape" &&
                                !currentMessage &&
                                attachments.length === 0 &&
                                !agentMode &&
                                !isMessagesEmpty
                              ) {
                                e.currentTarget.blur();
                                return;
                              }
                              // Backspace with nothing left to delete leaves the agent mode,
                              // as it removes ChatGPT's Deep Research chip.
                              if (
                                e.key === "Backspace" &&
                                agentMode &&
                                !currentMessage &&
                                !e.altKey &&
                                !e.ctrlKey &&
                                !e.metaKey
                              ) {
                                e.preventDefault();
                                agentMode.onExit();
                                return;
                              }
                              // Shift+Tab cycles the approval mode, as in Claude Code.
                              if (
                                e.key === "Tab" &&
                                e.shiftKey &&
                                !e.altKey &&
                                !e.ctrlKey &&
                                !e.metaKey &&
                                onCycleApprovalMode
                              ) {
                                e.preventDefault();
                                onCycleApprovalMode();
                                return;
                              }
                              const shouldSubmit =
                                e.key === "Enter" &&
                                !e.shiftKey &&
                                hasDraft &&
                                ((!thinkingActive && !isStreaming) || queueOnSend);
                              if (shouldSubmit) {
                                e.preventDefault();
                                submitDraft();
                              }
                            }}
                            className={`relative bg-transparent border-0 focus:ring-0 focus-visible:ring-0 focus-visible:ring-offset-0 focus:outline-none min-h-[48px] text-base py-3 resize-none overflow-y-auto placeholder:text-muted-foreground w-full ${
                              folded ? "overflow-hidden whitespace-nowrap px-2 placeholder:text-ellipsis" : "px-4"
                            } ${
                              // With a command present the mirror below draws the text;
                              // the textarea keeps the caret and the selection.
                              draftCommand ? "text-transparent caret-foreground" : "text-foreground"
                            }`}
                            rows={1}
                            style={{ height: "auto", maxHeight: textareaMaxHeight }}
                          />
                        ) : (
                          <div className="px-3 pt-1 pb-2">
                            <VoiceVisualizer
                              controls={visualizerControls}
                              isDefaultUIShown={false}
                              isControlPanelShown={false}
                              isAudioProcessingTextShown={false}
                              height={49}
                              backgroundColor="transparent"
                              mainBarColor={`hsl(${waveForeground} / 0.85)`}
                              secondaryBarColor={`hsl(${waveForeground} / 0.25)`}
                              barWidth={1}
                              gap={2}
                              rounded={5}
                              canvasContainerClassName="w-full h-12 [&>canvas]:scale-y-[2.55] [&>canvas]:origin-center"
                              mainContainerClassName="w-full"
                            />
                          </div>
                        )}
                      </motion.div>

                      {/* Action Buttons. The right group (effort, mic, send) never
                          shrinks, so the send button stays on screen; on a phone the
                          left tools scroll sideways if they do not fit. The padding
                          keeps their focus rings and press scale inside the scroll box. */}
                      <div className="contents">
                        <motion.div
                          className="scrollbar-none -m-1 flex min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden p-1"
                          style={{ gridArea: "left" }}
                          layout={foldLayout ? "position" : false}
                          layoutDependency={folded}
                          transition={foldTransition}
                        >
                          <ComposerPlusMenu
                            items={plusMenuItems}
                            composerRef={textareaRef}
                            onOpenChange={setPlusMenuOpen}
                          />
                          <ComposerModeChip
                            mode={agentMode}
                            onExited={() => textareaRef.current?.focus()}
                          />
                          {/* One row holds "+" only: the agent map and the plan wait for two. */}
                          {folded ? null : agentMapControl}
                          {folded ? null : planControl}
                        </motion.div>

                        {dictationStatus === "idle" ? (
                          <motion.div
                            className="flex shrink-0 items-center gap-2"
                            style={{ gridArea: "right" }}
                            layout={foldLayout ? "position" : false}
                            layoutDependency={folded}
                            transition={foldTransition}
                          >
                            {/* Approval mode and effort sit in the two-row bar only. */}
                            {folded ? null : runSettingsControl}
                            <Tooltip delayDuration={0}>
                              <TooltipTrigger asChild>
                                <button
                                  type="button"
                                  className="w-10 h-10 rounded-full hover:bg-[hsl(var(--hover-surface))] transition-smooth cursor-pointer flex items-center justify-center active:bg-[hsl(var(--hover-surface-strong))] active:scale-110 focus-visible:bg-[hsl(var(--hover-surface-strong))] focus-ring disabled:opacity-40 disabled:cursor-not-allowed data-[unavailable=true]:cursor-not-allowed data-[unavailable=true]:opacity-40 data-[unavailable=true]:active:scale-100"
                                  // Unavailable stays focusable and hoverable (aria-disabled, not
                                  // disabled), so its tooltip can say why.
                                  onClick={dictationUnavailableReason ? undefined : handleDictationRequest}
                                  disabled={isDictationBusy || isStreaming || isInDictationMode}
                                  aria-disabled={dictationUnavailableReason ? true : undefined}
                                  data-unavailable={dictationUnavailableReason ? "true" : undefined}
                                  aria-label={
                                    dictationUnavailableReason
                                      ? t("composer.dictation.startUnavailable", { reason: dictationUnavailableReason })
                                      : t("composer.dictation.start")
                                  }
                                >
                                  <VscMicFilled
                                    // The codicon mic sits small in its box: 21px matches the 20px icons beside it.
                                    size={21}
                                    className="text-muted-foreground active:text-foreground"
                                  />
                                </button>
                              </TooltipTrigger>
                              <TooltipContent side="top" align="center">
                                <p>
                                  {dictationUnavailableReason
                                    ? dictationUnavailableReason
                                    : isDictationSubmitting
                                    ? t("composer.dictation.transcribing")
                                    : isDictationProcessing
                                      ? t("composer.dictation.preparing")
                                      : t("composer.dictation.dictate")}
                                </p>
                              </TooltipContent>
                            </Tooltip>

                            <Tooltip delayDuration={0}>
                              <TooltipTrigger asChild>
                                <StarBorder
                                  as="button"
                                  data-tour="voice"
                                  innerClassName="w-11 h-11"
                                  className="shadow-elegant active:scale-110 hover:opacity-90 transition-smooth data-[unavailable=true]:cursor-not-allowed data-[unavailable=true]:opacity-50 data-[unavailable=true]:active:scale-100"
                                  color="hsl(var(--primary))"
                                  thickness={2}
                                  aria-label={
                                    sendUnavailable
                                      ? t(queueOnSend ? "composer.send.queueBlocked" : "composer.send.sendBlocked", {
                                          reason: sendBlockedReason,
                                        })
                                      : queueOnSend
                                      ? t("composer.send.queue")
                                      : isStreaming
                                        ? t("composer.send.stop")
                                        : !hasDraft
                                          ? voiceUnavailable
                                            ? t("composer.voice.modeUnavailable", { reason: voiceUnavailableReason })
                                            : t("composer.voice.mode")
                                          : t("composer.send.send")
                                  }
                                  onClick={() => {
                                    // Hoverable for its tooltip, but starts nothing.
                                    if (sendUnavailable) return;
                                    if (queueOnSend) {
                                      submitDraft();
                                      textareaRef.current?.focus();
                                    } else if (isStreaming) {
                                      if (Date.now() - submittedAtRef.current < STOP_GRACE_MS) return;
                                      handleStopStreaming?.();
                                    } else if (!hasDraft) {
                                      if (voiceUnavailableReason) return;
                                      onVoiceMode?.();
                                    } else {
                                      submitDraft();
                                      textareaRef.current?.focus();
                                    }
                                  }}
                                  disabled={
                                    isInDictationMode ||
                                    isDictationSubmitting ||
                                    (!isStreaming && !!thinkingActive)
                                  }
                                  // A blocked send and voice mode without OpenAI stay focusable
                                  // and hoverable (aria-disabled, not disabled), so the tooltip
                                  // can say why and what to do.
                                  aria-disabled={voiceUnavailable || sendUnavailable ? true : undefined}
                                  data-unavailable={voiceUnavailable || sendUnavailable ? "true" : undefined}
                                >
                                  {queueOnSend ? (
                                    <HiArrowUp size={18} />
                                  ) : isStreaming ? (
                                    <FaStop size={18} />
                                  ) : !hasDraft ? (
                                    // Thin bars read light: 22px matches the 18px arrow and stop.
                                    <PiWaveformBold size={22} />
                                  ) : (
                                    <HiArrowUp size={18} />
                                  )}
                                </StarBorder>
                              </TooltipTrigger>
                              {voiceUnavailable || sendUnavailable ? (
                                <TooltipContent side="top" align="center">
                                  <p>{sendUnavailable ? sendBlockedReason : voiceUnavailableReason}</p>
                                </TooltipContent>
                              ) : null}
                            </Tooltip>
                          </motion.div>
                        ) : (
                          <div className="flex shrink-0 items-center gap-2" style={{ gridArea: "right" }}>
                            <Tooltip delayDuration={0}>
                              <TooltipTrigger asChild>
                                <button
                                  type="button"
                                  className={`w-10 h-10 rounded-full border border-border text-muted-foreground flex items-center justify-center transition-smooth ${INTERACTIVE_SURFACE} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-muted-foreground/60 disabled:opacity-40 disabled:cursor-not-allowed`}
                                  onClick={handleCancelDictation}
                                  disabled={isCancelDisabled}
                                  aria-label={t("composer.dictation.cancel")}
                                >
                                  <X size={20} />
                                </button>
                              </TooltipTrigger>
                              <TooltipContent side="top" align="center">
                                <p>{t("composer.dictation.discard")}</p>
                              </TooltipContent>
                            </Tooltip>
                            <Tooltip delayDuration={0}>
                              <TooltipTrigger asChild>
                                <button
                                  type="button"
                                  className="w-10 h-10 rounded-full border border-primary/60 bg-primary/15 text-primary flex items-center justify-center transition-smooth hover:bg-primary/25 active:bg-primary/35 focus-visible:bg-primary/25 active:scale-105 focus-ring disabled:opacity-40 disabled:cursor-not-allowed"
                                  onClick={handleConfirmDictation}
                                  disabled={confirmButtonDisabled}
                                  aria-label={t("composer.dictation.use")}
                                >
                                  {isDictationSubmitting ? (
                                    <Loader size={20} className="text-primary" />
                                  ) : (
                                    <Check size={20} />
                                  )}
                                </button>
                              </TooltipTrigger>
                              <TooltipContent side="top" align="center">
                                <p>{t("composer.dictation.use")}</p>
                              </TooltipContent>
                            </Tooltip>
                          </div>
                        )}
                      </div>
                      </div>
                    </div>
                  </motion.div>
                  </div>

                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept="*/*"
                    className="hidden"
                    onChange={(e) => {
                      handleFileUpload(e);
                      e.currentTarget.value = "";
                    }}
                  />
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </motion.div>

      {/* Ready-to-send starter chips (the personalised suggestions, while the
          preference allows them). In the flow rather than floating, so the
          empty screen centers the composer together with them; the height
          opens and closes so the composer glides instead of jumping when
          they arrive after it. Hidden on very short windows. */}
      <AnimatePresence initial={false}>
        {showStarterSuggestions ? (
          <motion.div
            key="starter-suggestions"
            role="group"
            aria-label={t("composer.suggestions")}
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: rm ? 0 : 0.32, ease: [0.22, 1, 0.36, 1] }}
            className="mx-auto max-w-3xl overflow-hidden pointer-events-auto [@media(max-height:480px)]:hidden"
          >
            <div className="flex flex-wrap justify-center gap-2 px-1 pb-1 pt-4">
              {starterSuggestions.map((suggestion, index) => (
                <motion.button
                  key={suggestion}
                  type="button"
                  onClick={() => onStarterSuggestionSelect?.(suggestion)}
                  initial={rm ? { opacity: 0 } : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.3, delay: rm ? 0 : 0.04 * index, ease: [0.22, 1, 0.36, 1] }}
                  className="inline-flex max-w-full items-center gap-2 rounded-full border border-border/70 bg-card/80 px-3.5 py-2 text-left text-sm text-muted-foreground shadow-sm transition-colors focus-ring [@media(hover:hover)]:hover:border-primary/30 [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))] [@media(hover:hover)]:hover:text-foreground"
                >
                  <Sparkles className="size-4 shrink-0 text-primary" aria-hidden />
                  <span className="truncate">{suggestion}</span>
                </motion.button>
              ))}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.div>
  );
}
