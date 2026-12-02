// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A sign-in popup closed by the user (plan 46 step-up, MCP OAuth): its handle
 * can't say so once it has been to Microsoft (COOP severs it), so the wait ends
 * a short grace after the app gets focus back with no answer — and a finished
 * sign-in, whose answer lands inside that grace, still resolves.
 */

import {
  POPUP_RETURN_GRACE_MS,
  PopupCancelledError,
  waitForPopupMessage,
} from "@/shared/lib/popupAuth";

const accept = (data: Record<string, unknown>) => (typeof data.ok === "boolean" ? data.ok : null);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("waiting for a popup's answer", () => {
  it("stops waiting when the app regains focus and no answer follows", async () => {
    const wait = waitForPopupMessage({ type: "magenticx:step-up", accept });
    const outcome = expect(wait).rejects.toBeInstanceOf(PopupCancelledError);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(POPUP_RETURN_GRACE_MS);
    await outcome;
  });

  it("keeps the answer that arrives just after focus returns", async () => {
    const wait = waitForPopupMessage({ type: "magenticx:step-up", accept });
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(POPUP_RETURN_GRACE_MS / 2);
    window.dispatchEvent(
      new MessageEvent("message", { data: { type: "magenticx:step-up", ok: true }, origin: window.location.origin }),
    );
    await expect(wait).resolves.toBe(true);
  });
});
