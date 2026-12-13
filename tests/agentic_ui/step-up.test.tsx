// @vitest-environment happy-dom
import { act, renderHook, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The fresh Microsoft sign-in in front of a secret write (plan 46 "step-up",
 * `shared/hooks/useStepUp`): a 403 `step_up_required` opens the sign-in in a
 * popup and the write is retried once when the popup answers. The answer is
 * trusted only from our own origin and only in its exact shape; a refused
 * sign-in, a Cancel or a second 403 never loop. Blocked popups fall back to a
 * full-page sign-in that returns to `?reauth=done`. And the static page the
 * sign-in ends on (`public/step-up-done.html` + `.js`, CSP-safe) posts that
 * answer to the opener on our origin only.
 */

vi.mock("@/shared/lib/api", () => ({
  secretsStepUpUrl: (popup: boolean) =>
    `/api/v1/auth/oidc/login?reauth=true&purpose=secrets${popup ? "&popup=1" : ""}`,
}));

import { useStepUp, useStepUpReturn } from "@/shared/hooks/useStepUp";
import { ApiError } from "@/shared/lib/http";
import {
  PopupCancelledError,
  PopupRedirectedError,
  PopupSignInFailedError,
  isStepUpRequired,
} from "@/shared/lib/popupAuth";

const stepUpRequired = () =>
  new ApiError("Confirm it's you", {
    status: 403,
    detailObject: { code: "step_up_required", message: "Confirm it's you" },
  });

function post(data: unknown, origin = window.location.origin) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin }));
  });
}

let openSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  openSpy = vi
    .spyOn(window, "open")
    .mockImplementation(() => ({ closed: false, close: vi.fn(), location: { href: "" } }) as unknown as Window);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useStepUp", () => {
  it("knows the bridge's step-up answer from any other 403", () => {
    expect(isStepUpRequired(stepUpRequired())).toBe(true);
    expect(isStepUpRequired(new ApiError("Forbidden", { status: 403 }))).toBe(false);
    expect(
      isStepUpRequired(new ApiError("x", { status: 401, detailObject: { code: "step_up_required" } })),
    ).toBe(false);
    expect(isStepUpRequired(new Error("step_up_required"))).toBe(false);
  });

  it("passes a write straight through when no sign-in is needed", async () => {
    const { result } = renderHook(() => useStepUp());
    const action = vi.fn().mockResolvedValue("saved");
    await expect(result.current.run(action)).resolves.toBe("saved");
    expect(action).toHaveBeenCalledTimes(1);
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("opens the sign-in popup on step_up_required and retries the write once it answers", async () => {
    const { result } = renderHook(() => useStepUp());
    const action = vi.fn().mockRejectedValueOnce(stepUpRequired()).mockResolvedValueOnce("saved");
    let outcome!: Promise<string>;
    act(() => {
      outcome = result.current.run(action);
    });
    await waitFor(() =>
      expect(openSpy).toHaveBeenCalledWith(
        "/api/v1/auth/oidc/login?reauth=true&purpose=secrets&popup=1",
        "magenticx-step-up",
        expect.stringContaining("popup"),
      ),
    );
    await waitFor(() => expect(result.current.pending).toBe(true));
    expect(action).toHaveBeenCalledTimes(1);

    post({ type: "magenticx:step-up", ok: true });
    await expect(outcome).resolves.toBe("saved");
    expect(action).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(result.current.pending).toBe(false));
  });

  it("ignores an answer from another origin, or of another shape", async () => {
    const { result } = renderHook(() => useStepUp());
    const action = vi.fn().mockRejectedValueOnce(stepUpRequired()).mockResolvedValueOnce("saved");
    let outcome!: Promise<string>;
    act(() => {
      outcome = result.current.run(action);
    });
    await waitFor(() => expect(result.current.pending).toBe(true));

    post({ type: "magenticx:step-up", ok: true }, "https://evil.example.com");
    post({ type: "magenticx:step-up", ok: "yes" });
    post({ type: "magenticx:mcp-oauth", ok: true });
    post("magenticx:step-up");
    post(null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(action).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toBe(true);

    post({ type: "magenticx:step-up", ok: true });
    await expect(outcome).resolves.toBe("saved");
  });

  it("retries once only: a second step_up_required is the caller's error", async () => {
    const { result } = renderHook(() => useStepUp());
    const action = vi.fn().mockRejectedValue(stepUpRequired());
    let outcome!: Promise<unknown>;
    act(() => {
      outcome = result.current.run(action);
    });
    await waitFor(() => expect(result.current.pending).toBe(true));
    post({ type: "magenticx:step-up", ok: true });
    await expect(outcome).rejects.toMatchObject({ status: 403 });
    expect(action).toHaveBeenCalledTimes(2);
    expect(openSpy).toHaveBeenCalledTimes(1);
  });

  it("does not retry when the sign-in failed", async () => {
    const { result } = renderHook(() => useStepUp());
    const action = vi.fn().mockRejectedValueOnce(stepUpRequired()).mockResolvedValueOnce("saved");
    let outcome!: Promise<unknown>;
    act(() => {
      outcome = result.current.run(action);
    });
    await waitFor(() => expect(result.current.pending).toBe(true));
    post({ type: "magenticx:step-up", ok: false });
    await expect(outcome).rejects.toBeInstanceOf(PopupSignInFailedError);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("stops waiting on Cancel, without retrying", async () => {
    const { result } = renderHook(() => useStepUp());
    const action = vi.fn().mockRejectedValueOnce(stepUpRequired()).mockResolvedValueOnce("saved");
    let outcome!: Promise<unknown>;
    act(() => {
      outcome = result.current.run(action);
    });
    await waitFor(() => expect(result.current.pending).toBe(true));
    act(() => result.current.cancel());
    await expect(outcome).rejects.toBeInstanceOf(PopupCancelledError);
    expect(action).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(result.current.pending).toBe(false));
  });

  it("signs in first, inside the click, when the caller knows the window is closed", async () => {
    const { result } = renderHook(() => useStepUp());
    const action = vi.fn().mockResolvedValue("saved");
    let outcome!: Promise<string>;
    act(() => {
      outcome = result.current.run(action, { required: true });
    });
    // Opened synchronously in the same call — before any await — so the
    // browser still counts it as the click's popup.
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(action).not.toHaveBeenCalled();
    post({ type: "magenticx:step-up", ok: true });
    await expect(outcome).resolves.toBe("saved");
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("falls back to a full-page sign-in when popups are blocked", async () => {
    openSpy.mockImplementation(() => null);
    const assign = vi.fn();
    const realLocation = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...realLocation, origin: realLocation.origin, assign },
    });
    try {
      const { result } = renderHook(() => useStepUp());
      const action = vi.fn().mockRejectedValueOnce(stepUpRequired());
      await expect(result.current.run(action)).rejects.toBeInstanceOf(PopupRedirectedError);
      expect(assign).toHaveBeenCalledWith("/api/v1/auth/oidc/login?reauth=true&purpose=secrets");
      expect(action).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: realLocation });
    }
  });

  it("also hears the answer on the same-origin channel (the opener link is cut by COOP)", async () => {
    // A stand-in channel: the test delivers to the hook's listener by hand.
    const channels: FakeChannel[] = [];
    class FakeChannel {
      name: string;
      onmessage: ((event: MessageEvent) => void) | null = null;
      closed = false;
      constructor(name: string) {
        this.name = name;
        channels.push(this);
      }
      close() {
        this.closed = true;
      }
    }
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    try {
      const { result } = renderHook(() => useStepUp());
      const action = vi.fn().mockRejectedValueOnce(stepUpRequired()).mockResolvedValueOnce("saved");
      let outcome!: Promise<string>;
      act(() => {
        outcome = result.current.run(action);
      });
      await waitFor(() => expect(result.current.pending).toBe(true));
      const channel = channels.find((c) => c.name === "magenticx:popup" && !c.closed);
      expect(channel?.onmessage).toBeTruthy();
      act(() =>
        channel?.onmessage?.(
          new MessageEvent("message", {
            data: { type: "magenticx:step-up", ok: true },
            origin: window.location.origin,
          }),
        ),
      );
      await expect(outcome).resolves.toBe("saved");
      // The channel is closed once the answer is in.
      expect(channel?.closed).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("useStepUpReturn", () => {
  const wrapper =
    (path: string) =>
    ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>;

  it("reports a full-page sign-in's return once and takes it out of the URL", async () => {
    const onReturn = vi.fn();
    const { result } = renderHook(
      () => {
        useStepUpReturn(onReturn);
        return useLocation();
      },
      { wrapper: wrapper("/plugins?tab=installed&reauth=done") },
    );
    await waitFor(() => expect(onReturn).toHaveBeenCalledWith(true));
    expect(onReturn).toHaveBeenCalledTimes(1);
    expect(result.current.search).toBe("?tab=installed");
  });

  it("reports a failed one, and ignores any other value", async () => {
    const failed = vi.fn();
    renderHook(() => useStepUpReturn(failed), { wrapper: wrapper("/plugins?tab=installed&reauth=failed") });
    await waitFor(() => expect(failed).toHaveBeenCalledWith(false));
    const other = vi.fn();
    renderHook(() => useStepUpReturn(other), { wrapper: wrapper("/plugins?tab=installed&reauth=maybe") });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(other).not.toHaveBeenCalled();
  });
});

describe("the static page the sign-in ends on", () => {
  const source = (name: string) =>
    readFileSync(path.resolve(__dirname, "../../magenticx/agentic_ui/public", name), "utf-8");

  it("has no inline script (the CSP allows same-origin script files only)", () => {
    for (const page of ["step-up-done.html", "mcp-oauth-done.html"]) {
      const html = source(page);
      const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
      expect(scripts.length).toBe(1);
      expect(scripts[0][1]).toMatch(/src="\/[a-z-]+\.js"/);
      expect(scripts[0][2].trim()).toBe("");
    }
  });

  it("posts the answer to the opener on our own origin only, then closes", () => {
    const postMessage = vi.fn();
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    Object.defineProperty(window, "opener", { configurable: true, value: { postMessage } });
    window.history.replaceState({}, "", "/step-up-done.html?ok=1&popup=1");
    try {
      new Function(source("step-up-done.js"))();
      expect(postMessage).toHaveBeenCalledWith({ type: "magenticx:step-up", ok: true }, window.location.origin);
      expect(close).toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, "opener", { configurable: true, value: null });
      window.history.replaceState({}, "", "/");
    }
  });

  it("ends an OAuth connection the same way, naming the server and the error", () => {
    const postMessage = vi.fn();
    vi.spyOn(window, "close").mockImplementation(() => undefined);
    Object.defineProperty(window, "opener", { configurable: true, value: { postMessage } });
    window.history.replaceState({}, "", "/mcp-oauth-done.html?server_id=notion&ok=0&error_code=access_denied&popup=1");
    try {
      new Function(source("mcp-oauth-done.js"))();
      expect(postMessage).toHaveBeenCalledWith(
        { type: "magenticx:mcp-oauth", server_id: "notion", ok: false, error_code: "access_denied" },
        window.location.origin,
      );
    } finally {
      Object.defineProperty(window, "opener", { configurable: true, value: null });
      window.history.replaceState({}, "", "/");
    }
  });
});
