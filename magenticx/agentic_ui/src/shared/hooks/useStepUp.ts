import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { secretsStepUpUrl } from "@/shared/lib/api";
import {
  PopupRedirectedError,
  PopupSignInFailedError,
  isStepUpRequired,
  openAuthPopup,
  waitForPopupMessage,
} from "@/shared/lib/popupAuth";

/** The popup's window name, so a second request reuses the window already open. */
const STEP_UP_WINDOW = "magenticx-step-up";

/**
 * The fresh Microsoft sign-in in front of every secret write (plan 46,
 * shared with plan 47's provider keys).
 *
 * `run(action)` sends the write. If the bridge answers `403 step_up_required`
 * (the 10-minute window is closed), it opens the sign-in in a popup, waits
 * for the popup's same-origin answer (`{type: "magenticx:step-up", ok}`), and
 * sends the write once more — once: a second refusal is the caller's error.
 * When the caller already knows the window is closed (`required`), the popup
 * opens first, inside the click, so the browser lets it open; a popup opened
 * after a request has come back is often blocked.
 *
 * Popups blocked: the whole page goes to the sign-in instead and comes back
 * to `/plugins?tab=installed&reauth=done` (see `useStepUpReturn`); `run` rejects
 * with `PopupRedirectedError`, which callers ignore, as they ignore a
 * `PopupCancelledError` (the user pressed Cancel, or no answer in 5 minutes).
 * A failed sign-in rejects with `PopupSignInFailedError`.
 *
 * Secrets: the action closes over the values it sends; nothing here keeps or
 * logs them, and a retry re-runs the same closure.
 */
export function useStepUp() {
  const [pending, setPending] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  /** Open the popup (or leave for the full-page sign-in) and wait for its answer. */
  const confirm = useCallback(async (): Promise<void> => {
    const popup = openAuthPopup(secretsStepUpUrl(true), STEP_UP_WINDOW);
    if (!popup) {
      window.location.assign(secretsStepUpUrl(false));
      throw new PopupRedirectedError();
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setPending(true);
    try {
      const ok = await waitForPopupMessage({
        type: "magenticx:step-up",
        accept: (data) => (typeof data.ok === "boolean" ? data.ok : null),
        signal: controller.signal,
      });
      if (!ok) throw new PopupSignInFailedError();
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setPending(false);
    }
  }, []);

  const run = useCallback(
    async <T>(action: () => Promise<T>, options: { required?: boolean } = {}): Promise<T> => {
      if (options.required) {
        await confirm();
        return action();
      }
      try {
        return await action();
      } catch (error) {
        if (!isStepUpRequired(error)) throw error;
        await confirm();
        return action();
      }
    },
    [confirm],
  );

  /** Stop waiting for the popup (the user closed it, or changed their mind). */
  const cancel = useCallback(() => abortRef.current?.abort(), []);

  return {
    run,
    /** The sign-in alone, ahead of a write that needs it (call it inside the click). */
    confirm,
    /** Waiting for the sign-in popup to answer. */
    pending,
    cancel,
  };
}

/**
 * The return leg of a full-page step-up (popups were blocked): the bridge
 * lands on the page with `?reauth=done` (or `failed`). Strips it from the URL
 * so a reload does not replay it, then reports the outcome once. Mount it on
 * the page the bridge returns to (Plugins → MCP servers).
 */
export function useStepUpReturn(onReturn: (ok: boolean) => void): void {
  const [params, setParams] = useSearchParams();
  const outcome = params.get("reauth");
  const onReturnRef = useRef(onReturn);
  useEffect(() => {
    onReturnRef.current = onReturn;
  }, [onReturn]);

  useEffect(() => {
    if (outcome !== "done" && outcome !== "failed") return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("reauth");
        return next;
      },
      { replace: true },
    );
    onReturnRef.current(outcome === "done");
  }, [outcome, setParams]);
}
