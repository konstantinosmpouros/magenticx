import { createContext, useContext } from "react";

/**
 * Why the chat cannot start a run right now, or null when it can (plan 47:
 * the agent's provider is off, its key was rejected, or no provider is on).
 *
 * The composer gets it as a prop, but Try again and the edit's Send sit deep
 * in the message list: the chat page provides it here so every message reads
 * it without threading it through ChatBody and ChatMessage. Its value is the
 * hint the disabled control shows ("Turn on OpenAI in Settings → Providers").
 * Outside a provider nothing is blocked: a shared conversation shows neither
 * control, and the bridge refuses a run it cannot start anyway.
 */
export const RunBlockContext = createContext<string | null>(null);

export function useRunBlockedReason(): string | null {
  return useContext(RunBlockContext);
}

/**
 * Why dictation can't run right now, or null when it can: transcription runs
 * on the user's OpenAI key, so it is off whenever OpenAI is, whatever the
 * agent. Read by the edit box's mic, which sits in the message list like Try
 * again; the composer's mic gets the same reason as a prop.
 */
export const SpeechOffContext = createContext<string | null>(null);

export function useSpeechOffReason(): string | null {
  return useContext(SpeechOffContext);
}
