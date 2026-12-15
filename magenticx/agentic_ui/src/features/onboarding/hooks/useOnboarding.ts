import { useCallback, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { mergeOnboarding, settledCount } from "@/features/onboarding/lib/progress";
import { toast } from "@/shared/hooks/use-toast";
import { i18n } from "@/shared/lib/i18n";
import { getOnboarding, updateOnboarding } from "@/shared/lib/api";
import { toastError } from "@/shared/lib/toast";
import type {
  OnboardingLessonId,
  OnboardingLessonState,
  OnboardingPatch,
  OnboardingState,
} from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/** The query key of a user's Get started progress. */
export const onboardingKey = (userId: string | null) => ["preferences", "onboarding", userId] as const;
const WRITE_KEY = ["preferences", "onboarding", "write"] as const;

/**
 * The signed-in user's Get started checklist: the lessons they did or
 * skipped and whether they hid the card, kept on the bridge
 * (`user_preferences.onboarding`) so it follows them between browsers.
 *
 * Writes are optimistic: the card ticks at the click, and a refused write
 * puts back what the bridge holds, with a toast. Only the last write of a
 * burst re-reads the bridge, so a quick second click is never undone by the
 * first one's answer.
 */
export function useOnboarding() {
  const userId = useWorkspaceStore((s) => s.userId);
  const queryClient = useQueryClient();
  const key = useMemo(() => onboardingKey(userId), [userId]);
  const query = useQuery({
    queryKey: key,
    queryFn: () => getOnboarding(userId as string),
    enabled: Boolean(userId),
    staleTime: 5 * 60_000,
  });

  const { mutate } = useMutation({
    mutationKey: WRITE_KEY,
    mutationFn: (patch: OnboardingPatch) => updateOnboarding(userId as string, patch),
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<OnboardingState>(key);
      if (previous) queryClient.setQueryData<OnboardingState>(key, mergeOnboarding(previous, patch));
      return { previous };
    },
    onError: (error, _patch, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
      toastError(toast, i18n.t("onboarding:card.saveFailed"), error);
    },
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey: WRITE_KEY }) <= 1) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    },
  });

  /** Lessons done or skipped at once; a done lesson stays done, and nothing that changes nothing is sent. */
  const settle = useCallback(
    (changes: Partial<Record<OnboardingLessonId, OnboardingLessonState>>) => {
      const now = queryClient.getQueryData<OnboardingState>(key);
      if (!now || !userId) return;
      const lessons = Object.fromEntries(
        Object.entries(changes).filter(
          ([id, state]) => now.lessons[id as OnboardingLessonId] !== "done" && now.lessons[id as OnboardingLessonId] !== state,
        ),
      ) as OnboardingPatch["lessons"];
      if (lessons && Object.keys(lessons).length) mutate({ lessons });
    },
    [mutate, queryClient, key, userId],
  );

  /** Hide the card (or show it again, from the profile menu). */
  const setHidden = useCallback(
    (hidden: boolean) => {
      const now = queryClient.getQueryData<OnboardingState>(key);
      if (!now || !userId || now.hidden === hidden) return;
      mutate({ hidden });
    },
    [mutate, queryClient, key, userId],
  );

  const state = query.data;
  return useMemo(
    () => ({
      /** The bridge has answered; nothing shows before, so nothing flashes. */
      loaded: query.isSuccess && Boolean(state),
      state,
      settled: state ? settledCount(state) : 0,
      settle,
      setHidden,
    }),
    [query.isSuccess, state, settle, setHidden],
  );
}
