import { useCallback } from "react";
import type { RealtimeVoice } from "@/shared/lib/consts";
import type { InferenceRun, MessageOut } from "@/shared/lib/types";
import { createVoiceModeHandlers } from "@/features/voice/handlers/voice";
import { useVoiceAgentSession } from "@/features/voice/hooks/useVoiceAgentSession";

type ToastFn = (opts: {
  title: string;
  description?: string;
  variant?: string;
  duration?: number;
}) => void;

type UseChatVoiceModeArgs = {
  toast: ToastFn;
  userId: string | null;
  selectedAgent: string;
  voiceModeVoice?: RealtimeVoice;
  /** The open conversation, if any: the voice session's context. */
  conversationId?: string | null;
  /** The open conversation's run: the answer voice mode reads out. */
  run: InferenceRun | null;
  /** The visible messages: an ended run's saved answer is read from them. */
  messages: MessageOut[];
  /** Send a spoken turn as the conversation's next message. */
  sendTurn: (text: string) => Promise<void> | void;
  /** Stop the conversation's run (the user spoke over it). */
  stopRun: () => void;
};

export function useChatVoiceMode({
  toast,
  userId,
  selectedAgent,
  voiceModeVoice,
  conversationId,
  run,
  messages,
  sendTurn,
  stopRun,
}: UseChatVoiceModeArgs) {
  // Voice mode runs the real agent: every spoken turn is a message of the
  // conversation, its answer read out as it streams (useVoiceAgentSession).
  const voiceSession = useVoiceAgentSession({ toast, run, messages, sendTurn, stopRun });

  const handleStartVoiceMode = useCallback(async () => {
    if (!userId) {
      toast({
        title: "Authentication required",
        description: "Please sign in again to use voice mode.",
        variant: "destructive",
      });
      return;
    }
    if (!selectedAgent) {
      toast({
        title: "No agent selected",
        description: "Choose an agent before starting voice mode.",
        variant: "destructive",
      });
      return;
    }
    if (voiceSession.isActive) return;
    await voiceSession.start({
      userId,
      selectedAgent,
      voice: voiceModeVoice,
      conversationId,
    });
  }, [conversationId, selectedAgent, toast, userId, voiceModeVoice, voiceSession]);

  const { handleVoiceMode } = createVoiceModeHandlers({
    toast,
    onStartVoiceMode: handleStartVoiceMode,
  });

  return {
    voiceSession,
    handleVoiceMode,
  };
}
