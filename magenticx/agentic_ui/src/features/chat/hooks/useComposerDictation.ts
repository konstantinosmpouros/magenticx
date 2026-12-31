import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { toastError } from "@/shared/lib/toast";
import type { DictationStatus, ToastFn } from "@/shared/lib/types";

type Options = {
  status: DictationStatus;
  onStatusChange?: (status: DictationStatus) => void;
  /** The finished take, to be transcribed, and whether the text is then sent at once. */
  onSubmit?: (audio: Blob, send: boolean) => void;
  /** Counters: a new value asks to start, or to give up (the shortcuts live outside the composer). */
  requestSignal?: number;
  cancelSignal?: number;
  /** Why it cannot start; the shortcut obeys it as the microphone button does. */
  unavailableReason?: string | null;
  toast?: ToastFn;
};

/**
 * The composer's recorder: start, then write the take, send it, or throw it away.
 *
 * The status is the caller's (the shell reads it too); this owns the
 * microphone. It hands out the live `stream` for the wave to listen to, and
 * re-renders nobody while recording. A take that ended by itself (the phone
 * took the microphone away) waits in "review" for the user to use or discard it.
 */
export function useComposerDictation({
  status,
  onStatusChange,
  onSubmit,
  requestSignal = 0,
  cancelSignal = 0,
  unavailableReason,
  toast,
}: Options) {
  const { t } = useTranslation("chat");
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [take, setTake] = useState<Blob | null>(null);
  const [sending, setSending] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  /** What to do with the take once the recorder stops; null: it stopped by itself. */
  const endingRef = useRef<"insert" | "send" | "discard" | null>(null);
  /** One number per start: an answer to an older permission prompt is ignored. */
  const attemptRef = useRef(0);
  const latest = useRef({ onStatusChange, onSubmit, toast });
  latest.current = { onStatusChange, onSubmit, toast };

  const failed = useCallback(
    (error?: unknown) => {
      const { toast: show, onStatusChange: tell } = latest.current;
      if (show && error) toastError(show, t("composer.dictation.micUnavailable"), error);
      else
        show?.({
          title: t("composer.dictation.noRecordingTitle"),
          description: t("composer.dictation.noRecordingBody"),
          duration: 2500,
        });
      tell?.("idle");
    },
    [t],
  );

  const start = useCallback(async () => {
    if (status !== "idle") return;
    const attempt = (attemptRef.current += 1);
    endingRef.current = null;
    setTake(null);
    latest.current.onStatusChange?.("recording");
    let microphone: MediaStream | null = null;
    let recorder: MediaRecorder;
    const release = () => microphone?.getTracks().forEach((track) => track.stop());
    try {
      microphone = await navigator.mediaDevices.getUserMedia({ audio: true });
      // Given up while the browser was asking for permission.
      if (attempt !== attemptRef.current) return release();
      const chunks: Blob[] = [];
      recorder = new MediaRecorder(microphone);
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      recorder.onstop = () => {
        release();
        recorderRef.current = null;
        setStream(null);
        if (endingRef.current === "discard") return;
        if (chunks.length === 0) return failed();
        const audio = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        if (endingRef.current) {
          latest.current.onSubmit?.(audio, endingRef.current === "send");
          return;
        }
        setTake(audio);
        latest.current.onStatusChange?.("review");
      };
      recorder.start();
    } catch (error) {
      release();
      if (attempt === attemptRef.current) failed(error);
      return;
    }
    recorderRef.current = recorder;
    setStream(microphone);
  }, [failed, status]);

  /** Stop recording, if it is; false when nothing was. */
  const end = useCallback((ending: "insert" | "send" | "discard") => {
    endingRef.current = ending;
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === "inactive") return false;
    recorder.stop();
    return true;
  }, []);

  const cancel = useCallback(() => {
    if (status === "idle" || status === "submitting") return;
    attemptRef.current += 1;
    end("discard");
    setTake(null);
    latest.current.onStatusChange?.("idle");
  }, [end, status]);

  const finish = useCallback((send: boolean) => {
    if (status === "idle" || status === "submitting") return;
    setSending(send);
    latest.current.onStatusChange?.("submitting");
    if (end(send ? "send" : "insert")) return;
    if (take) latest.current.onSubmit?.(take, send);
    else failed();
    setTake(null);
  }, [end, failed, status, take]);

  const seenRequest = useRef(requestSignal);
  useEffect(() => {
    if (requestSignal === seenRequest.current) return;
    seenRequest.current = requestSignal;
    // Taken even when it may not start, so it never fires late.
    if (!unavailableReason) void start();
  }, [requestSignal, start, unavailableReason]);
  const seenCancel = useRef(cancelSignal);
  useEffect(() => {
    if (cancelSignal === seenCancel.current) return;
    seenCancel.current = cancelSignal;
    cancel();
  }, [cancel, cancelSignal]);

  // The composer went away while recording: let go of the microphone.
  useEffect(
    () => () => {
      attemptRef.current += 1;
      end("discard");
    },
    [end],
  );

  return {
    stream,
    start,
    cancel,
    /** Stop, and have the take written into the draft. */
    insert: useCallback(() => finish(false), [finish]),
    /** The same, and send the message. */
    send: useCallback(() => finish(true), [finish]),
    /** The take being transcribed is to be sent. */
    sending,
    canFinish: stream !== null || take !== null,
  };
}
