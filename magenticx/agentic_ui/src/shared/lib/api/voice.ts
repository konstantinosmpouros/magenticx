/**
 * Voice API — read-aloud TTS, dictation transcription, and voice mode's turns
 * (a spoken turn transcribed, a piece of the answer spoken).
 */
import { requestBlob, requestJson, requestRaw } from "../http";
import { normalizeRealtimeVoice } from "../utils";
import { type RealtimeVoice } from "../consts";
import { SPEECH_BASE_PATH, VOICE_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

/** An AI message read aloud: its sound as it is made (16-bit mono samples at 24 kHz). */
export async function openMessageReadAloud(
  userId: string,
  conversationId: string,
  messageId: string,
  signal: AbortSignal,
): Promise<ReadableStream<Uint8Array>> {
  const response = await requestRaw(
    `${SPEECH_BASE_PATH}/read-aloud/${userId}/${conversationId}/${messageId}`,
    {
      method: "POST",
      csrf: true,
      accept: "audio/*",
      signal,
      fallbackMessage: i18n.t("common:errors.api.failedGenerateReadAloudAudio"),
    },
  );
  if (!response.body) throw new Error(i18n.t("common:errors.api.failedGenerateReadAloudAudio"));
  return response.body;
}

// Generate a short read-aloud preview for a selected voice
export async function generateReadAloudPreviewAudio(
  userId: string,
  voice: RealtimeVoice,
  text = "Hey! I am your AI speaker.",
): Promise<Blob> {
  return requestBlob(`${SPEECH_BASE_PATH}/read-aloud-preview/${userId}`, {
    method: "POST",
    csrf: true,
    accept: "audio/*",
    body: { voice: normalizeRealtimeVoice(voice), text },
    fallbackMessage: i18n.t("common:errors.api.failedGenerateReadAloudPreview"),
  });
}

// Transcribe an audio dictation blob via the backend
export async function transcribeDictation(
  userId: string,
  audio: Blob,
  filename?: string,
): Promise<string> {
  const formData = new FormData();
  const safeName = filename || "dictation.webm";
  formData.append("audio", audio, safeName);

  const data = await requestJson(`${SPEECH_BASE_PATH}/dictation/${userId}`, {
    method: "POST",
    csrf: true,
    body: formData,
    fallbackMessage: i18n.t("common:errors.api.failedTranscribeDictation"),
  });

  if (!data || typeof (data as { text?: unknown }).text !== "string") {
    throw new Error("Invalid dictation response.");
  }

  return (data as { text: string }).text;
}

/**
 * Voice mode running the real agent: one spoken turn (a WAV the browser cut
 * out of the microphone) to text. The open conversation and the browser's
 * languages let the bridge hint the speech-to-text with the one or two
 * languages the user likely speaks.
 */
export async function transcribeVoiceTurn(
  userId: string,
  audio: Blob,
  { conversationId, browserLanguages }: { conversationId?: string | null; browserLanguages: string[] },
): Promise<string> {
  const formData = new FormData();
  formData.append("audio", audio, "turn.wav");
  if (conversationId) formData.append("conversationId", conversationId);
  if (browserLanguages.length) formData.append("browserLanguages", browserLanguages.join(","));
  const data = await requestJson(`${VOICE_BASE_PATH}/agent/${userId}/transcribe`, {
    method: "POST",
    csrf: true,
    body: formData,
    fallbackMessage: i18n.t("common:errors.api.failedHearVoiceTurn"),
  });
  if (!data || typeof (data as { text?: unknown }).text !== "string") {
    throw new Error("Invalid voice turn response.");
  }
  return (data as { text: string }).text;
}

/**
 * Voice mode's realtime voice: the browser's WebRTC offer for a
 * Realtime model that reads the answer aloud, answered with OpenAI's SDP (the
 * bridge opens it on the user's own key; the key never reaches the browser).
 */
export async function openVoiceSpeaker(userId: string, sdp: string, voice?: RealtimeVoice): Promise<string> {
  const data = await requestJson(`${VOICE_BASE_PATH}/agent/${userId}/speaker`, {
    method: "POST",
    csrf: true,
    body: voice ? { sdp, voice: normalizeRealtimeVoice(voice) } : { sdp },
    fallbackMessage: i18n.t("common:errors.api.failedOpenRealtimeVoice"),
  });
  if (!data || typeof (data as { sdp?: unknown }).sdp !== "string") {
    throw new Error("Invalid realtime voice response.");
  }
  return (data as { sdp: string }).sdp;
}

/** Voice mode: one piece of the streaming answer, spoken in the user's voice (a WAV file). */
export async function speakVoiceText(userId: string, text: string, voice?: RealtimeVoice): Promise<Blob> {
  return requestBlob(`${VOICE_BASE_PATH}/agent/${userId}/speak`, {
    method: "POST",
    csrf: true,
    accept: "audio/*",
    body: voice ? { text, voice: normalizeRealtimeVoice(voice) } : { text },
    fallbackMessage: i18n.t("common:errors.api.failedSpeakAnswer"),
  });
}
