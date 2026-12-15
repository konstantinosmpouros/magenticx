import { i18n } from "@/shared/lib/i18n";
import { providerBlockFrom } from "@/shared/lib/providers";
import { toastError } from "@/shared/lib/toast";
import { useProviderBlockStore } from "@/shared/stores/providerBlockStore";

type ApiErrorLike = Error & {
  status?: number;
  detail?: string;
  retryAfterSeconds?: number;
  detailObject?: Record<string, unknown>;
};

export function isInferenceRateLimitError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as ApiErrorLike).status === 429;
}

/** "in 12 minutes" / "in a minute" / "in a moment": when a refused build may try again. */
export function retryAfterPhrase(seconds: number | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return i18n.t("inference:retryAfter.moment");
  if (seconds < 60) return i18n.t("inference:retryAfter.minute");
  const minutes = Math.ceil(seconds / 60);
  return minutes >= 60
    ? i18n.t("inference:retryAfter.hour")
    : i18n.t("inference:retryAfter.minutes", { count: minutes });
}

/**
 * The Workflow builder's own refusals (plan 50 R10): its hourly build limit
 * (429 `build_rate_limited`, with when to retry), a builder id sent outside a
 * follow-up of its own answer (400), and "can't start right now" (503, the
 * server's words). Null for anything else.
 */
function workflowBuildErrorCopy(error: ApiErrorLike): { title: string; description: string } | null {
  const code = typeof error.detailObject?.code === "string" ? error.detailObject.code : null;
  if (error.status === 429 && code === "build_rate_limited") {
    const retryAfter =
      typeof error.detailObject?.retryAfter === "number" ? error.detailObject.retryAfter : error.retryAfterSeconds;
    return {
      title: i18n.t("inference:startErrors.buildLimit.title"),
      description: i18n.t("inference:startErrors.buildLimit.description", {
        when: retryAfterPhrase(retryAfter),
      }),
    };
  }
  const detail = (error.detail ?? error.message ?? "").trim();
  if (error.status === 400 && detail === "Unknown or inactive agent.") {
    return {
      title: i18n.t("inference:startErrors.builderWrongPlace.title"),
      description: i18n.t("inference:startErrors.builderWrongPlace.description"),
    };
  }
  if (error.status === 503 && /command is unavailable|Builds can't be started/i.test(detail)) {
    return { title: i18n.t("inference:startErrors.builderUnavailable"), description: detail };
  }
  return null;
}

export function getInferenceStartErrorCopy(
  error: unknown,
  fallback: { title: string; description: string },
): { title: string; description: string } {
  const build =
    typeof error === "object" && error !== null ? workflowBuildErrorCopy(error as ApiErrorLike) : null;
  if (build) return build;
  if (isInferenceRateLimitError(error)) {
    return {
      title: i18n.t("inference:startErrors.rateLimit.title"),
      description: i18n.t("inference:startErrors.rateLimit.description"),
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
