import { useCallback, useEffect, useRef, useState } from "react";

import { reportProviderBlock } from "@/features/inference";
import { askSideQuestion } from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import { i18n } from "@/shared/lib/i18n";

/** A `/btw` question and where it stands: being answered, answered or failed. */
export type SideQuestion = {
  question: string;
  answer: string | null;
  error: string | null;
};

/**
 * The one `/btw` question on screen. It is asked beside the conversation, also
 * while an answer is being written, and lives only here: a new question
 * replaces it, and closing it or leaving the conversation forgets it. Once
 * answered it also goes when the branch on screen ends in another message
 * (`leafMessageId`): the next message, a retry, an edit, another branch.
 */
export function useSideQuestion(userId: string | null, conversationId: string | null, leafMessageId: string | null) {
  const [current, setCurrent] = useState<SideQuestion | null>(null);
  const requestRef = useRef<AbortController | null>(null);

  const dismiss = useCallback(() => {
    requestRef.current?.abort();
    requestRef.current = null;
    setCurrent(null);
  }, []);

  useEffect(() => dismiss, [conversationId, dismiss]);

  /** The conversation goes on: an answer that was read goes, one still awaited stays. */
  const dismissAnswered = useCallback(
    () => setCurrent((side) => (side && side.answer === null && side.error === null ? side : null)),
    [],
  );

  useEffect(dismissAnswered, [leafMessageId, dismissAnswered]);

  const ask = useCallback(
    async (leafMessageId: string, question: string) => {
      if (!userId || !conversationId) return;
      requestRef.current?.abort();
      const request = new AbortController();
      requestRef.current = request;
      setCurrent({ question, answer: null, error: null });
      try {
        const answer = await askSideQuestion(userId, conversationId, { leafMessageId, question }, request.signal);
        if (!request.signal.aborted) setCurrent({ question, answer, error: null });
      } catch (error) {
        if (request.signal.aborted) return;
        // A provider that is off is said by the composer's own banner.
        if (reportProviderBlock(error)) {
          setCurrent(null);
          return;
        }
        const message = error instanceof ApiError && error.status === 429
          ? i18n.t("chat:sideQuestion.tooMany")
          : i18n.t("chat:sideQuestion.failed");
        setCurrent({ question, answer: null, error: message });
      }
    },
    [conversationId, userId],
  );

  return { current, ask, dismiss, dismissAnswered };
}
