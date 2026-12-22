import { useCallback, useEffect, useRef, useState } from "react";

import { openVoiceSpeaker, speakVoiceText, transcribeVoiceTurn, warmMcpSessions } from "@/shared/lib/api";
import { createRealtimeSpeaker, type RealtimeSpeaker } from "@/features/voice/lib/realtimeSpeaker";
import {
  VOICE_IDLE_MS,
  VOICE_SESSION_MAX_MS,
  VOICE_SESSION_WARNING_MS,
  VOICE_TEXT_MAX_CHARS,
  type RealtimeVoice,
} from "@/shared/lib/consts";
import { i18n } from "@/shared/lib/i18n";
import { toastError } from "@/shared/lib/toast";
import type { InferenceRun, MessageOut, VoiceModeStatus } from "@/shared/lib/types";
import { isActiveRun } from "@/features/inference/runState";
import { createCaptionTrack } from "@/features/voice/lib/captions";
import {
  answerText,
  createTurnDetector,
  encodeWav,
  nextSpokenPieces,
  rms,
  speakableText,
  spokenLanguageOf,
  VOICE_PHRASES,
} from "@/features/voice/lib/voiceTurns";

/**
 * Voice mode that runs the real agent.
 *
 * Every spoken turn is an ordinary message of the conversation: the browser
 * hears where a turn starts and ends (`createTurnDetector`), the bridge writes
 * it down (`transcribeVoiceTurn`, hinted with the languages the user likely
 * speaks), and `sendTurn` sends it through the chat's own send path — so the
 * agent answers it with its tools, memory, skills and approvals, the run is
 * saved and goes on on the server even if the tab closes, and the chat shows it
 * all. The answer is read out as it streams (`speakVoiceText`), the first
 * sentence as soon as it is complete. Speaking over the answer stops it: the
 * voice and the run.
 *
 * It replaces the OpenAI Realtime session, which answered on its own — no
 * tools, no memory, nothing saved. The shape it returns is the same, so the
 * voice body (the pet, its mouth on `micStream` / `replyStream`) is unchanged.
 *
 * Limits (shared with the realtime session): a session nobody speaks in closes
 * after VOICE_IDLE_MS, any session after VOICE_SESSION_MAX_MS; a typed message
 * is cut at VOICE_TEXT_MAX_CHARS; an answer is spoken up to SPOKEN_BUDGET
 * characters, then "the rest is in the chat".
 */

type ToastFn = (opts: { title: string; description?: string; variant?: string; duration?: number }) => void;

type UseVoiceAgentSessionArgs = {
  toast: ToastFn;
  /** The open conversation's run, if any: its answer is what gets spoken. */
  run: InferenceRun | null;
  /**
   * The visible messages. A run leaves `run` the moment it ends, so the end of
   * the answer (its last words, often all of a short one) is read from the
   * message it was saved as.
   */
  messages: MessageOut[];
  /** Send one turn through the chat's send path (a new conversation if none is open). */
  sendTurn: (text: string) => Promise<void> | void;
  /** Stop the conversation's run (speaking over the answer). */
  stopRun: () => void;
};

type StartArgs = {
  userId: string;
  selectedAgent: string;
  voice?: RealtimeVoice;
  conversationId?: string | null;
};

/** How much of one answer is read out before "the rest is in the chat". */
export const SPOKEN_BUDGET = 1500;
/** Audio kept from just before a turn starts, so its first syllable is not cut. */
const PRE_ROLL_FRAMES = 8;
const FRAME_SIZE = 2048;
/** While the user speaks, the idle clock restarts at most this often. */
const SPEECH_MARK_EVERY_MS = 5_000;
/**
 * A sent turn whose run never shows up (the send failed and said so, or was
 * refused) stops "thinking" after this long and listens again.
 */
const RUN_WAIT_MS = 20_000;

const browserLanguages = (): string[] => {
  const list = typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  return list.filter((tag): tag is string => typeof tag === "string" && tag.length > 0 && tag.length <= 35).slice(0, 8);
};

type Bound = {
  runId: string;
  /** The message the answer is saved as when the run ends. */
  messageId: string;
  /** The answer as last seen while the run streamed. */
  text: string;
  spokenUpTo: number;
  budget: number;
  first: boolean;
  approvalSaid: boolean;
  restSaid: boolean;
};

export function useVoiceAgentSession({ toast, run, messages, sendTurn, stopRun }: UseVoiceAgentSessionArgs) {
  const [status, setStatus] = useState<VoiceModeStatus>("closed");
  const [muted, setMuted] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [micStream, setMicStream] = useState<MediaStream | null>(null);
  const [replyStream, setReplyStream] = useState<MediaStream | null>(null);
  const [heard, setHeard] = useState<string | null>(null);

  // Audio graph.
  const streamRef = useRef<MediaStream | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const playerRef = useRef<HTMLAudioElement | null>(null);
  // Session.
  const sessionRef = useRef<{ userId: string; voice?: RealtimeVoice; conversationId?: string | null } | null>(null);
  const mutedRef = useRef(false);
  const detectorRef = useRef(createTurnDetector());
  const preRollRef = useRef<Float32Array[]>([]);
  const captureRef = useRef<Float32Array[] | null>(null);
  const lastTurnTextRef = useRef("");
  const lastSpeechMarkRef = useRef(0);
  // The answer being spoken.
  const awaitingRunRef = useRef(false);
  const handledRunsRef = useRef(new Set<string>());
  const boundRef = useRef<Bound | null>(null);
  const queueRef = useRef<{ text: string; audio: Promise<Blob | null> }[]>([]);
  const playingRef = useRef(false);
  const playUrlRef = useRef<string | null>(null);
  // The realtime voice, once it connected (null: the standard voice speaks).
  const speakerRef = useRef<RealtimeSpeaker | null>(null);
  // Which words are being said (the avatar's cloud).
  const captionsRef = useRef(createCaptionTrack());
  // Limits.
  const sessionTimersRef = useRef<number[]>([]);
  const idleTimerRef = useRef<number | null>(null);
  const endRef = useRef<(title: string, description: string) => void>(() => {});
  const runWaitRef = useRef<number | null>(null);
  // The latest props, for the audio callbacks.
  const runRef = useRef(run);
  const sendTurnRef = useRef(sendTurn);
  const stopRunRef = useRef(stopRun);
  useEffect(() => {
    runRef.current = run;
    sendTurnRef.current = sendTurn;
    stopRunRef.current = stopRun;
  });

  const markActivity = useCallback(() => {
    if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
    idleTimerRef.current = window.setTimeout(
      () =>
        endRef.current(
          i18n.t("voice:toasts.ended.title"),
          i18n.t("voice:toasts.ended.idle", { count: VOICE_IDLE_MS / 60_000 }),
        ),
      VOICE_IDLE_MS,
    );
  }, []);

  /** Whether the voice is saying, or about to say, anything (either engine). */
  const isSpeaking = useCallback(
    () => playingRef.current || queueRef.current.length > 0 || Boolean(speakerRef.current?.busy()),
    [],
  );

  /** Nothing left to say: listening again once the answer is over. */
  const afterSpeech = useCallback(() => {
    const current = runRef.current;
    const answerOver = !boundRef.current || !current || current.id !== boundRef.current.runId || !isActiveRun(current);
    if (answerOver && !awaitingRunRef.current && sessionRef.current) setStatus(mutedRef.current ? "muted" : "listening");
  }, []);

  /** Stop speaking now: the audio, the queued pieces, the answer they came from. */
  const silence = useCallback(() => {
    speakerRef.current?.stop();
    captionsRef.current.clear();
    queueRef.current = [];
    playingRef.current = false;
    if (playerRef.current) {
      playerRef.current.pause();
      playerRef.current.removeAttribute("src");
    }
    if (playUrlRef.current) URL.revokeObjectURL(playUrlRef.current);
    playUrlRef.current = null;
  }, []);

  const playNext = useCallback(async () => {
    if (playingRef.current) return;
    const next = queueRef.current.shift();
    if (!next) {
      afterSpeech();
      return;
    }
    playingRef.current = true;
    const blob = await next.audio;
    const player = playerRef.current;
    if (!blob || !player || !playingRef.current) {
      playingRef.current = false;
      void playNext();
      return;
    }
    if (playUrlRef.current) URL.revokeObjectURL(playUrlRef.current);
    playUrlRef.current = URL.createObjectURL(blob);
    player.src = playUrlRef.current;
    setStatus("speaking");
    markActivity();
    try {
      await player.play();
      const { duration } = player;
      captionsRef.current.playing(next.text, performance.now(), Number.isFinite(duration) ? duration : null);
    } catch {
      playingRef.current = false;
      void playNext();
    }
  }, [afterSpeech, markActivity]);

  /** Queue one piece: its audio is fetched now, while the one before it plays. */
  const enqueue = useCallback(
    (text: string) => {
      const session = sessionRef.current;
      if (!session || !text.trim()) return;
      const words = speakableText(text);
      captionsRef.current.add(words);
      if (speakerRef.current) {
        // The realtime voice: read as it is made.
        speakerRef.current.say(text);
        return;
      }
      queueRef.current.push({
        text: words,
        audio: speakVoiceText(session.userId, text, session.voice).catch((error: unknown) => {
          toastError(toast, i18n.t("voice:toasts.couldNotSpeak.title"), error, {
            description: i18n.t("voice:toasts.couldNotSpeak.description"),
          });
          return null;
        }),
      });
      void playNext();
    },
    [playNext, toast],
  );

  /** Speak the next ready pieces of the answer to the last spoken turn. */
  useEffect(() => {
    if (!sessionRef.current) return;
    if (run && awaitingRunRef.current && isActiveRun(run) && !handledRunsRef.current.has(run.id)) {
      handledRunsRef.current.add(run.id);
      awaitingRunRef.current = false;
      if (runWaitRef.current !== null) window.clearTimeout(runWaitRef.current);
      runWaitRef.current = null;
      boundRef.current = {
        runId: run.id,
        messageId: run.assistantMessageId,
        text: "",
        spokenUpTo: 0,
        budget: SPOKEN_BUDGET,
        first: true,
        approvalSaid: false,
        restSaid: false,
      };
    }
    const bound = boundRef.current;
    if (!bound) return;
    // A run drops out of `run` the moment it ends: gone (or another run in its
    // place) is its end, and what it said last is in the saved message.
    const live = run && run.id === bound.runId ? run : null;
    const final = !live || !isActiveRun(live);
    let text = live ? answerText(live) : bound.text;
    if (final) {
      const saved = messages.find((message) => message.id === bound.messageId)?.content ?? "";
      if (saved.length >= text.length && saved.startsWith(text.slice(0, bound.spokenUpTo))) text = saved;
    }
    bound.text = text;
    const lang = spokenLanguageOf(lastTurnTextRef.current);
    const { pieces, spokenUpTo } = nextSpokenPieces(text, bound.spokenUpTo, { final, first: bound.first });
    bound.spokenUpTo = spokenUpTo;
    for (const piece of pieces) {
      if (bound.budget <= 0) {
        if (!bound.restSaid) enqueue(VOICE_PHRASES.rest[lang]);
        bound.restSaid = true;
        break;
      }
      enqueue(piece);
      bound.first = false;
      bound.budget -= piece.length;
    }
    if (live && (live.pendingInterrupts ?? 0) > 0 && !bound.approvalSaid) {
      bound.approvalSaid = true;
      enqueue(VOICE_PHRASES.approval[lang]);
    }
    if (final) {
      boundRef.current = null;
      if (!isSpeaking() && !awaitingRunRef.current) {
        setStatus(mutedRef.current ? "muted" : "listening");
      }
    }
  }, [enqueue, isSpeaking, messages, run]);

  /** Wait for the run a turn starts; one that never comes stops "thinking". */
  const awaitRun = useCallback(() => {
    awaitingRunRef.current = true;
    if (runWaitRef.current !== null) window.clearTimeout(runWaitRef.current);
    runWaitRef.current = window.setTimeout(() => {
      runWaitRef.current = null;
      if (!awaitingRunRef.current || !sessionRef.current) return;
      awaitingRunRef.current = false;
      if (!isSpeaking()) setStatus(mutedRef.current ? "muted" : "listening");
    }, RUN_WAIT_MS);
  }, [isSpeaking]);

  /** One spoken turn: written down, then sent as the conversation's next message. */
  const sendSpokenTurn = useCallback(
    async (frames: Float32Array[], sampleRate: number) => {
      const session = sessionRef.current;
      if (!session) return;
      setStatus("thinking");
      try {
        const text = (
          await transcribeVoiceTurn(session.userId, encodeWav(frames, sampleRate), {
            conversationId: runRef.current?.conversationId ?? session.conversationId ?? null,
            browserLanguages: browserLanguages(),
          })
        ).trim();
        if (!sessionRef.current) return;
        // A breath or a cough came back empty: listen on.
        if (text.length < 2) {
          setStatus(mutedRef.current ? "muted" : "listening");
          return;
        }
        lastTurnTextRef.current = text;
        setHeard(text);
        awaitRun();
        await sendTurnRef.current(text);
      } catch (error) {
        awaitingRunRef.current = false;
        if (!sessionRef.current) return;
        setStatus(mutedRef.current ? "muted" : "listening");
        toastError(toast, i18n.t("voice:toasts.didNotCatch.title"), error, {
          description: i18n.t("voice:toasts.didNotCatch.description"),
        });
      }
    },
    [awaitRun, toast],
  );

  /** The user spoke over the answer: stop it, and listen. */
  const bargeIn = useCallback(() => {
    const bound = boundRef.current;
    const current = runRef.current;
    silence();
    if (bound && current && current.id === bound.runId && isActiveRun(current)) stopRunRef.current();
    boundRef.current = null;
    awaitingRunRef.current = false;
  }, [silence]);

  const onFrame = useCallback(
    (samples: Float32Array, nowMs: number, sampleRate: number) => {
      // A frame can still arrive just after the session closed: it is dropped.
      if (mutedRef.current || !sessionRef.current) return;
      const frame = new Float32Array(samples);
      const events = detectorRef.current.push(rms(frame), nowMs, playingRef.current);
      // A long turn is use too: the idle clock restarts every few seconds of
      // speech, not only when a turn starts.
      if (detectorRef.current.speaking && nowMs - lastSpeechMarkRef.current > SPEECH_MARK_EVERY_MS) {
        lastSpeechMarkRef.current = nowMs;
        markActivity();
      }
      if (captureRef.current) captureRef.current.push(frame);
      else {
        preRollRef.current.push(frame);
        if (preRollRef.current.length > PRE_ROLL_FRAMES) preRollRef.current.shift();
      }
      for (const event of events) {
        if (event === "start") {
          if (isSpeaking()) bargeIn();
          captureRef.current = [...preRollRef.current];
          preRollRef.current = [];
          setStatus("listening");
          markActivity();
        } else {
          const turn = captureRef.current;
          captureRef.current = null;
          if (event === "end" && turn) {
            // A new turn while the agent still works on the last one replaces
            // it, as in a conversation: that run stops, this one goes.
            if (boundRef.current) bargeIn();
            void sendSpokenTurn(turn, sampleRate);
          }
        }
      }
    },
    [bargeIn, isSpeaking, markActivity, sendSpokenTurn],
  );

  const teardown = useCallback(() => {
    sessionTimersRef.current.forEach((id) => window.clearTimeout(id));
    sessionTimersRef.current = [];
    if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
    idleTimerRef.current = null;
    silence();
    if (processorRef.current) {
      processorRef.current.onaudioprocess = null;
      processorRef.current.disconnect();
    }
    processorRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    void ctxRef.current?.close().catch(() => undefined);
    ctxRef.current = null;
    playerRef.current?.remove();
    playerRef.current = null;
    speakerRef.current?.close();
    speakerRef.current = null;
    sessionRef.current = null;
    captureRef.current = null;
    preRollRef.current = [];
    boundRef.current = null;
    awaitingRunRef.current = false;
    if (runWaitRef.current !== null) window.clearTimeout(runWaitRef.current);
    runWaitRef.current = null;
    detectorRef.current.reset();
    setMicStream(null);
    setReplyStream(null);
    setHeard(null);
  }, [silence]);

  const start = useCallback(
    async ({ userId, voice, conversationId }: StartArgs) => {
      if (!userId || sessionRef.current) return;
      setStatus("connecting");
      setErrorMessage(null);
      setMuted(false);
      mutedRef.current = false;
      // The user's MCP sessions start opening now, while the microphone does;
      // a failure only means the first turn opens them itself.
      void warmMcpSessions(userId);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          // The speakers' own sound must not come back as the user's voice.
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        const ctx = new AudioContext();
        const source = ctx.createMediaStreamSource(stream);
        const processor = ctx.createScriptProcessor(FRAME_SIZE, 1, 1);
        const mute = ctx.createGain();
        mute.gain.value = 0;
        processor.onaudioprocess = (event) =>
          onFrame(event.inputBuffer.getChannelData(0), ctx.currentTime * 1000, ctx.sampleRate);
        source.connect(processor);
        processor.connect(mute);
        mute.connect(ctx.destination);

        // The answer plays through the same context, so the voice body can
        // follow it (`replyStream`) and the echo canceller knows it.
        const player = document.createElement("audio");
        player.setAttribute("playsinline", "");
        player.style.display = "none";
        document.body.appendChild(player);
        const playback = ctx.createMediaElementSource(player);
        const reply = ctx.createMediaStreamDestination();
        playback.connect(ctx.destination);
        playback.connect(reply);
        player.onended = () => {
          playingRef.current = false;
          captionsRef.current.quiet();
          void playNext();
        };

        streamRef.current = stream;
        ctxRef.current = ctx;
        processorRef.current = processor;
        playerRef.current = player;
        sessionRef.current = { userId, voice, conversationId };
        detectorRef.current = createTurnDetector();
        let replyOut: MediaStream = reply.stream;
        // The realtime voice reads the answer; if it cannot connect (or fails
        // later), the standard voice speaks instead, so voice mode never goes mute.
        try {
          const speaker = await createRealtimeSpeaker({
            context: ctx,
            connect: (offer) => openVoiceSpeaker(userId, offer, voice),
            onSound: () => {
              playingRef.current = true;
              captionsRef.current.sound(performance.now());
              setStatus("speaking");
              markActivity();
            },
            onMade: (seconds) => captionsRef.current.made(seconds),
            onQuiet: () => captionsRef.current.quiet(),
            onIdle: () => {
              playingRef.current = false;
              afterSpeech();
            },
            onError: (error) => {
              speakerRef.current = null;
              playingRef.current = false;
              captionsRef.current.clear();
              setReplyStream(reply.stream);
              toastError(toast, i18n.t("voice:toasts.realtimeStopped.title"), error, {
                description: i18n.t("voice:toasts.realtimeStopped.description"),
              });
            },
          });
          if (!sessionRef.current) {
            speaker.close();
            return;
          }
          speakerRef.current = speaker;
          replyOut = speaker.stream;
        } catch (error) {
          toastError(toast, i18n.t("voice:toasts.realtimeUnavailable.title"), error, {
            description: i18n.t("voice:toasts.realtimeUnavailable.description"),
          });
        }
        setMicStream(stream);
        setReplyStream(replyOut);
        setStatus("listening");

        sessionTimersRef.current = [
          window.setTimeout(
            () =>
              toast({
                title: i18n.t("voice:toasts.endsSoon.title"),
                description: i18n.t("voice:toasts.endsSoon.description"),
              }),
            VOICE_SESSION_MAX_MS - VOICE_SESSION_WARNING_MS,
          ),
          window.setTimeout(
            () =>
              endRef.current(
                i18n.t("voice:toasts.ended.title"),
                i18n.t("voice:toasts.ended.maxLength", { count: VOICE_SESSION_MAX_MS / 60_000 }),
              ),
            VOICE_SESSION_MAX_MS,
          ),
        ];
        markActivity();
      } catch (error) {
        teardown();
        const message =
          error instanceof Error ? error.message : i18n.t("voice:toasts.startFailed.description");
        setErrorMessage(message);
        setStatus("error");
        toastError(toast, i18n.t("voice:toasts.startFailed.title"), error, { description: message });
      }
    },
    [afterSpeech, markActivity, onFrame, playNext, teardown, toast],
  );

  const close = useCallback(async () => {
    teardown();
    setStatus("closed");
    setMuted(false);
    mutedRef.current = false;
    setErrorMessage(null);
  }, [teardown]);

  useEffect(() => {
    endRef.current = (title: string, description: string) => {
      void close();
      toast({ title, description });
    };
  }, [close, toast]);

  const toggleMute = useCallback(() => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    streamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = !next;
    });
    if (next) {
      captureRef.current = null;
      detectorRef.current.reset();
    }
    setMuted(next);
    if (!isSpeaking()) setStatus(next ? "muted" : "listening");
    markActivity();
  }, [isSpeaking, markActivity]);

  const interrupt = useCallback(() => {
    bargeIn();
    setStatus(mutedRef.current ? "muted" : "listening");
  }, [bargeIn]);

  const sendText = useCallback(
    (text: string) => {
      const trimmed = text.trim().slice(0, VOICE_TEXT_MAX_CHARS);
      if (!trimmed || !sessionRef.current) return;
      if (isSpeaking() || boundRef.current) bargeIn();
      lastTurnTextRef.current = trimmed;
      setHeard(trimmed);
      awaitRun();
      setStatus("thinking");
      markActivity();
      void Promise.resolve(sendTurnRef.current(trimmed)).catch(() => {
        awaitingRunRef.current = false;
      });
    },
    [awaitRun, bargeIn, isSpeaking, markActivity],
  );

  /** The words being said right now, or null in silence; read a few times a second while speaking. */
  const readCaption = useCallback(() => captionsRef.current.at(performance.now()), []);

  useEffect(() => () => teardown(), [teardown]);

  return {
    status,
    muted,
    errorMessage,
    micStream,
    replyStream,
    /** What the user last said in this session, as it was understood. */
    heard,
    readCaption,
    isActive: status !== "closed",
    start,
    close,
    toggleMute,
    interrupt,
    sendText,
  };
}
