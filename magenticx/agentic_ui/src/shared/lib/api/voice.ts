/**
 * Voice API — read-aloud TTS, dictation transcription, and voice mode's turns
 * (a spoken turn transcribed, a piece of the answer spoken).
 */
import { requestBlob, requestJson } from "../http";
import { normalizeRealtimeVoice } from "../utils";
import { type RealtimeVoice } from "../consts";
import { SPEECH_BASE_PATH, VOICE_BASE_PATH } from "./paths";

// Generate read-aloud audio for an AI message
export async function generateMessageReadAloudAudio(
  userId: string,
  conversationId: string,
  messageId: string,
): Promise<Blob> {
  return requestBlob(`${SPEECH_BASE_PATH}/read-aloud/${userId}/${conversationId}/${messageId}`, {
    method: "POST",
    csrf: true,
    accept: "audio/mpeg,audio/*",
    fallbackMessage: "Failed to generate read-aloud audio",
  });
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
    accept: "audio/mpeg,audio/*",
    body: { voice: normalizeRealtimeVoice(voice), text },
    fallbackMessage: "Failed to generate read-aloud preview",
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
    fallbackMessage: "Failed to transcribe dictation",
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
    fallbackMessage: "Failed to hear the voice turn",
  });
  if (!data || typeof (data as { text?: unknown }).text !== "string") {
    throw new Error("Invalid voice turn response.");
  }
  return (data as { text: string }).text;
}

/**
 * Voice mode started: the bridge opens the user's MCP sessions now, so the
 * first spoken turn does not wait seconds for them. Answers at once.
 */
export async function warmVoiceSession(userId: string): Promise<void> {
  await requestJson(`${VOICE_BASE_PATH}/agent/${userId}/warm`, {
    method: "POST",
    csrf: true,
    fallbackMessage: "Failed to prepare voice mode",
  });
}

/** Voice mode: one piece of the streaming answer, spoken in the user's voice (audio/mpeg). */
export async function speakVoiceText(userId: string, text: string, voice?: RealtimeVoice): Promise<Blob> {
  return requestBlob(`${VOICE_BASE_PATH}/agent/${userId}/speak`, {
    method: "POST",
    csrf: true,
    accept: "audio/mpeg,audio/*",
    body: voice ? { text, voice: normalizeRealtimeVoice(voice) } : { text },
    fallbackMessage: "Failed to speak the answer",
  });
}
