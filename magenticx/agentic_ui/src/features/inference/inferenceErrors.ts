import { providerBlockFrom } from "@/shared/lib/providers";
import { toastError } from "@/shared/lib/toast";
import { useProviderBlockStore } from "@/shared/stores/providerBlockStore";

type ApiErrorLike = Error & {
  status?: number;
  detail?: string;
};

const INFERENCE_RATE_LIMIT_TITLE = "Agent run limit reached";
const INFERENCE_RATE_LIMIT_DESCRIPTION =
  "You have reached the maximum number of agent runs per minute. Please wait a few seconds and try again.";

export function isInferenceRateLimitError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as ApiErrorLike).status === 429;
}

export function getInferenceStartErrorCopy(
  error: unknown,
  fallback: { title: string; description: string },
): { title: string; description: string } {
  if (isInferenceRateLimitError(error)) {
    return {
      title: INFERENCE_RATE_LIMIT_TITLE,
      description: INFERENCE_RATE_LIMIT_DESCRIPTION,
    };
  }

  return fallback;
}

/**
 * A start refused because a provider the agent needs is off or its key was
 * rejected (plan 47): reported to the composer's banner, which says what to
 * do, instead of a generic toast. True when the error was one of those.
 */
export function reportProviderBlock(error: unknown): boolean {
  const block = providerBlockFrom(error);
  if (!block) return false;
  useProviderBlockStore.getState().report(block);
  return true;
}

/**
 * Tell the user a run did not start: a provider refusal goes to the
 * composer's banner (`reportProviderBlock`), anything else is a toast in the
 * caller's words (a rate limit in its own).
 */
export function toastStartError(
  toast: Parameters<typeof toastError>[0],
  error: unknown,
  fallback: { title: string; description: string },
): void {
  if (reportProviderBlock(error)) return;
  const copy = getInferenceStartErrorCopy(error, fallback);
  toastError(toast, copy.title, error, { description: copy.description });
}
