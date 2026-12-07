import { useCallback } from "react";
import type { RealtimeVoice } from "@/shared/lib/consts";
import { createVoiceModeHandlers } from "@/features/voice/handlers/voice";
import { useRealtimeVoiceSession } from "@/features/voice/hooks/useRealtimeVoiceSession";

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
};

export function useChatVoiceMode({
  toast,
  userId,
  selectedAgent,
  voiceModeVoice,
  conversationId,
}: UseChatVoiceModeArgs) {
  const voiceSession = useRealtimeVoiceSession({ toast });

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
