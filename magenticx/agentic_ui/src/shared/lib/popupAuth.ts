/**
 * Sign-in popups and their answer: the fresh Microsoft sign-in before a secret
 * is written ("step-up", plan 46, shared with plan 47) and an MCP server's
 * OAuth connection.
 *
 * Why two channels. The page that ends a popup (`public/step-up-done.html`,
 * `public/mcp-oauth-done.html`, served from our own origin) posts its answer
 * to `window.opener` AND on a same-origin `BroadcastChannel`. The app is served
 * with `Cross-Origin-Opener-Policy: same-origin`, so once the popup has been
 * to Microsoft (or an OAuth provider) and back, the browser has severed the
 * opener link: `window.opener` is null in the popup and the popup handle here
 * reports `closed` although it is still open. The channel still reaches us,
 * because it is keyed by origin, not by opener. For the same reason there is
 * no "popup was closed" polling — that signal lies after the first redirect.
 * What does tell us the popup is gone is the page getting focus back: closing
 * the popup (or finishing in it — the ending page posts, then closes itself)
 * hands focus back to the app. So waiting ends with the answer, a short grace
 * after the app regains focus with no answer, a Cancel, or a timeout.
 *
 * Every message is checked: same origin, the expected `type`, and the fields
 * it must carry. Anything else is ignored.
 */
import { ApiError } from "./http";

/** The same-origin channel the popup-ending pages also post on (see above). */
export const POPUP_CHANNEL = "magenticx:popup";

/** How long to wait for a popup's answer before giving up. */
export const POPUP_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Once the app has focus again, how long an answer may still take to arrive
 * before the popup counts as closed. A finished sign-in posts just before its
 * window closes, so its answer lands well inside this.
 */
export const POPUP_RETURN_GRACE_MS = 1500;

/** Thrown when the user cancels the wait or the popup never answers. Callers stay quiet on it. */
export class PopupCancelledError extends Error {
  constructor(message = "The sign-in was cancelled.") {
    super(message);
    this.name = "PopupCancelledError";
  }
}

/**
 * Thrown when popups are blocked and the page is leaving for a full-page
 * sign-in instead. Nothing more should happen on this page: it is unloading.
 */
export class PopupRedirectedError extends Error {
  constructor() {
    super("Continuing the sign-in in this window.");
    this.name = "PopupRedirectedError";
  }
}

/** The popup answered, but the sign-in itself did not succeed. */
export class PopupSignInFailedError extends Error {
  constructor(message = "The sign-in didn't complete. Please try again.") {
    super(message);
    this.name = "PopupSignInFailedError";
  }
}

/** An outcome the caller should not report as an error (cancelled, or leaving the page). */
export const isQuietPopupOutcome = (error: unknown): boolean =>
  error instanceof PopupCancelledError || error instanceof PopupRedirectedError;

/** The bridge's "fresh sign-in needed" answer to a secret write: `403 {detail: {code: "step_up_required"}}`. */
export const isStepUpRequired = (error: unknown): boolean =>
  error instanceof ApiError &&
  error.status === 403 &&
  error.detailObject?.code === "step_up_required";

/**
 * Open a centred sign-in popup. Must run inside the click that asked for it
 * (before any `await`), or the browser blocks it. Returns null when blocked.
 * Not `noopener`: that would make `window.open` return null every time, and
 * the handle is what tells a blocked popup from an open one.
 */
export function openAuthPopup(url: string, name: string): Window | null {
  const width = 520;
  const height = 680;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
  try {
    return window.open(url, name, `popup,width=${width},height=${height},left=${left},top=${top}`);
  } catch {
    // Some embedded browsers throw instead of returning null.
    return null;
  }
}

/**
 * Wait for the popup-ending page's message of one `type`. Resolves with the
 * message once `accept` recognises it; rejects with `PopupCancelledError` on
 * `signal` abort, after `timeoutMs`, or `POPUP_RETURN_GRACE_MS` after the app
 * regains focus with no answer (the user closed the popup).
 */
export function waitForPopupMessage<T>({
  type,
  accept,
  signal,
  timeoutMs = POPUP_TIMEOUT_MS,
}: {
  type: string;
  /** Validates the message's other fields and returns its typed form, or null to ignore it. */
  accept: (data: Record<string, unknown>) => T | null;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let channel: BroadcastChannel | null = null;
    let timer = 0;
    let returnTimer = 0;

    const cleanup = () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("focus", onReturn);
      channel?.close();
      window.clearTimeout(timer);
      window.clearTimeout(returnTimer);
      signal?.removeEventListener("abort", onAbort);
    };
    // Focus back on the app: the popup was closed or has just finished. Give a
    // finished sign-in's answer a moment to land, then stop waiting.
    const onReturn = () => {
      window.clearTimeout(returnTimer);
      returnTimer = window.setTimeout(() => {
        cleanup();
        reject(new PopupCancelledError("The sign-in window was closed."));
      }, POPUP_RETURN_GRACE_MS);
    };
    const onAbort = () => {
      cleanup();
      reject(new PopupCancelledError());
    };
    function onMessage(event: MessageEvent) {
      // Only our own origin may answer: a message from any other window
      // (an ad frame, another site's popup) is ignored outright.
      if (event.origin !== window.location.origin) return;
      const data = event.data as unknown;
      if (!data || typeof data !== "object" || Array.isArray(data)) return;
      const record = data as Record<string, unknown>;
      if (record.type !== type) return;
      const accepted = accept(record);
      if (accepted === null) return;
      cleanup();
      resolve(accepted);
    }

    if (signal?.aborted) {
      reject(new PopupCancelledError());
      return;
    }
    window.addEventListener("message", onMessage);
    window.addEventListener("focus", onReturn);
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(POPUP_CHANNEL);
      channel.onmessage = onMessage;
    }
    timer = window.setTimeout(() => {
      cleanup();
      reject(new PopupCancelledError("The sign-in window didn't answer in time."));
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort);
  });
}
