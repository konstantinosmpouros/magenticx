import { useCallback, useEffect, useRef, useState } from "react";
import {
  VOICE_IDLE_MS,
  VOICE_SESSION_MAX_MS,
  VOICE_SESSION_WARNING_MS,
  VOICE_TEXT_MAX_CHARS,
  type RealtimeVoice,
} from "@/shared/lib/consts";
import type { VoiceModeStatus } from "@/shared/lib/types";
import { createRealtimeVoiceSession } from "@/shared/lib/api";
import { toastError } from "@/shared/lib/toast";

type ToastFn = (opts: {
  title: string;
  description?: string;
  variant?: string;
  duration?: number;
}) => void;

type StartVoiceSessionArgs = {
  userId: string;
  selectedAgent: string;
  voice?: RealtimeVoice;
  /** The open conversation: its recent messages are the session's context and language hint. */
  conversationId?: string | null;
};

type UseRealtimeVoiceSessionArgs = {
  toast: ToastFn;
};

type RealtimeEvent = Record<string, unknown>;

const asRecord = (value: unknown): RealtimeEvent =>
  value && typeof value === "object" ? (value as RealtimeEvent) : {};

const readString = (value: unknown): string => (typeof value === "string" ? value : "");

/** The browser's preferred languages (`navigator.languages`), at most eight, for the session request. */
const browserLanguages = (): string[] => {
  const list = typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  return list.filter((tag): tag is string => typeof tag === "string" && tag.length > 0 && tag.length <= 35).slice(0, 8);
};

export function useRealtimeVoiceSession({ toast }: UseRealtimeVoiceSessionArgs) {
  const [status, setStatus] = useState<VoiceModeStatus>("closed");
  const [muted, setMuted] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // The two live audio streams, for the voice body's sound level (the pet's
  // mouth and halo follow them): the user's microphone and the reply's voice.
  const [micStream, setMicStream] = useState<MediaStream | null>(null);
  const [replyStream, setReplyStream] = useState<MediaStream | null>(null);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const userIdRef = useRef<string | null>(null);
  // Bumped on every start() and close(); in-flight start() awaits compare against
  // their captured value and bail out if the user already closed the session.
  const generationRef = useRef(0);
  // The session's limits (VOICE_SESSION_MAX_MS, VOICE_IDLE_MS): the stream
  // goes straight to OpenAI, so only the browser can end a forgotten one.
  const sessionTimersRef = useRef<number[]>([]);
  const idleTimerRef = useRef<number | null>(null);
  // End the session for a limit; set below, read by the timers (no dependency cycle).
  const endForLimitRef = useRef<(title: string, description: string) => void>(() => {});

  const clearLimitTimers = useCallback(() => {
    sessionTimersRef.current.forEach((id) => window.clearTimeout(id));
    sessionTimersRef.current = [];
    if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
    idleTimerRef.current = null;
  }, []);

  /** Something happened (speech, a reply, a typed message): the idle clock starts over. */
  const markActivity = useCallback(() => {
    if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
    idleTimerRef.current = window.setTimeout(
      () =>
        endForLimitRef.current(
          "Voice mode ended",
          `Nobody spoke for ${VOICE_IDLE_MS / 60_000} minutes, so it closed to free the microphone.`,
        ),
      VOICE_IDLE_MS,
    );
  }, []);

  /** The session's own clock: a notice a minute before the end, then the end. */
  const armSessionLimit = useCallback(() => {
    sessionTimersRef.current = [
      window.setTimeout(
        () => toast({ title: "Voice mode ends in a minute", description: "Start it again to keep talking." }),
        VOICE_SESSION_MAX_MS - VOICE_SESSION_WARNING_MS,
      ),
      window.setTimeout(
        () =>
          endForLimitRef.current(
            "Voice mode ended",
            `A voice session lasts at most ${VOICE_SESSION_MAX_MS / 60_000} minutes. Start it again to keep talking.`,
          ),
        VOICE_SESSION_MAX_MS,
      ),
    ];
    markActivity();
  }, [markActivity, toast]);

  const cleanup = useCallback(() => {
    clearLimitTimers();
    try {
      dcRef.current?.close();
    } catch {
      // ignore
    }
    try {
      pcRef.current?.close();
    } catch {
      // ignore
    }
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    if (remoteAudioRef.current) {
      remoteAudioRef.current.pause();
      remoteAudioRef.current.srcObject = null;
      remoteAudioRef.current.remove();
    }
    dcRef.current = null;
    pcRef.current = null;
    localStreamRef.current = null;
    remoteAudioRef.current = null;
    setMicStream(null);
    setReplyStream(null);
  }, [clearLimitTimers]);

  const handleRealtimeEvent = useCallback(
    (event: RealtimeEvent) => {
      const type = readString(event.type);
      // Speech, a reply starting, its audio, its end: the session is in use.
      if (
        type === "input_audio_buffer.speech_started" ||
        type === "response.created" ||
        type === "response.output_audio.delta" ||
        type === "response.audio.delta" ||
        type === "response.done"
      )
        markActivity();
      if (type === "input_audio_buffer.speech_started") setStatus("listening");
      if (type === "input_audio_buffer.speech_stopped") setStatus("thinking");
      if (type === "response.created") setStatus("thinking");
      if (type === "response.audio.delta" || type === "response.output_audio.delta")
        setStatus("speaking");
      if (type === "response.done" || type === "response.audio.done")
        setStatus(muted ? "muted" : "listening");
      if (type === "error") {
        // cleanup() is load-bearing here, not tidiness: without it a server-side
        // error mid-session left the peer connection open and the microphone
        // tracks live and unmuted — the browser recording indicator stayed lit
        // and audio kept flowing — until the user happened to press hang up.
        // The connect-time catch in start() already cleans up; this is the
        // in-band path, which did not.
        cleanup();
        const error = asRecord(event.error);
        setErrorMessage(readString(error.message) || "Realtime voice session failed.");
        setStatus("error");
      }
    },
    [muted, cleanup, markActivity],
  );

  const start = useCallback(
    async ({ userId, selectedAgent, voice, conversationId }: StartVoiceSessionArgs) => {
      if (!userId || !selectedAgent || status !== "closed") return;
      const myGeneration = ++generationRef.current;
      const isStale = () => generationRef.current !== myGeneration;

      setStatus("connecting");
      setErrorMessage(null);
      setMuted(false);
      userIdRef.current = userId;

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (isStale()) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        localStreamRef.current = stream;
        setMicStream(stream);

        const pc = new RTCPeerConnection();
        pcRef.current = pc;
        // Transport death has no other signal: without this the session sat at
        // "listening" forever after an ICE failure, mic still open, showing no
        // error at all.
        pc.onconnectionstatechange = () => {
          if (isStale()) return;
          if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
            cleanup();
            setErrorMessage("Voice connection lost.");
            setStatus("error");
          }
        };
        stream.getAudioTracks().forEach((track) => pc.addTrack(track, stream));

        const audio = document.createElement("audio");
        audio.autoplay = true;
        audio.setAttribute("playsinline", "");
        audio.style.display = "none";
        document.body.appendChild(audio);
        remoteAudioRef.current = audio;
        pc.ontrack = (event) => {
          if (isStale()) return;
          audio.srcObject = event.streams[0];
          setReplyStream(event.streams[0] ?? null);
        };

        const dc = pc.createDataChannel("oai-events");
        dcRef.current = dc;
        dc.addEventListener("open", () => {
          if (isStale()) return;
          setStatus("listening");
          armSessionLimit();
        });
        // deepcode ignore InsufficientPostmessageValidation: a WebRTC data-channel message from the realtime peer, not window.postMessage; no other origin can send on it.
        dc.addEventListener("message", (message) => {
          if (isStale()) return;
          try {
            handleRealtimeEvent(JSON.parse(String(message.data)));
          } catch {
            // ignore non-JSON frames
          }
        });

        const offer = await pc.createOffer();
        if (isStale()) return;
        await pc.setLocalDescription(offer);
        if (isStale()) return;
        if (!offer.sdp) throw new Error("Browser did not create a WebRTC offer.");

        const session = await createRealtimeVoiceSession(userId, {
          agentId: selectedAgent,
          conversationId: conversationId ?? null,
          sdp: offer.sdp,
          voice,
          // The bridge infers the one or two languages the user likely speaks
          // from these and the chat (no picker): never a language unspoken.
          browserLanguages: browserLanguages(),
        });
        if (isStale()) return;
        await pc.setRemoteDescription({ type: "answer", sdp: session.sdp });
      } catch (error) {
        if (isStale()) return;
        cleanup();
        const message = error instanceof Error ? error.message : "Unable to start realtime voice.";
        setErrorMessage(message);
        setStatus("error");
        toastError(toast, "Voice mode failed", error, { description: message });
      }
    },
    [armSessionLimit, cleanup, handleRealtimeEvent, status, toast],
  );

  const close = useCallback(async () => {
    generationRef.current += 1;
    cleanup();
    setStatus("closed");
    setMuted(false);
    setErrorMessage(null);
    userIdRef.current = null;
  }, [cleanup]);

  // Kept current in an effect, not during render: the timers call it later.
  useEffect(() => {
    endForLimitRef.current = (title: string, description: string) => {
      void close();
      toast({ title, description });
    };
  }, [close, toast]);

  const toggleMute = useCallback(() => {
    const nextMuted = !muted;
    localStreamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = !nextMuted;
    });
    setMuted(nextMuted);
    setStatus(nextMuted ? "muted" : "listening");
    markActivity();
  }, [markActivity, muted]);

  const interrupt = useCallback(() => {
    if (dcRef.current?.readyState === "open") {
      dcRef.current.send(JSON.stringify({ type: "response.cancel" }));
      setStatus(muted ? "muted" : "listening");
    }
  }, [muted]);

  const sendText = useCallback((text: string) => {
    // Typed text goes to OpenAI as is: bounded like any input we pass on.
    const trimmed = text.trim().slice(0, VOICE_TEXT_MAX_CHARS);
    if (!trimmed || dcRef.current?.readyState !== "open") return;
    dcRef.current.send(
      JSON.stringify({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: trimmed }],
        },
      }),
    );
    dcRef.current.send(JSON.stringify({ type: "response.create" }));
    setStatus("thinking");
    markActivity();
  }, [markActivity]);

  useEffect(() => () => cleanup(), [cleanup]);

  return {
    status,
    muted,
    errorMessage,
    micStream,
    replyStream,
    isActive: status !== "closed",
    start,
    close,
    toggleMute,
    interrupt,
    sendText,
  };
}
