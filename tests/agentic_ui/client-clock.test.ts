// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startAgentTrial, startInference, startInferenceOrQueue } from "@/shared/lib/api";
import { clientClock } from "@/shared/lib/clientClock";
import type { AgentTrialStartRequest, InferenceStartMode } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/**
 * The browser's clock context on every run start: `clientClock()` gives the
 * IANA time zone and the language tag (each only when it has a sane shape),
 * and every start body — new, send, edit, retry, shared continue, a queued
 * send and a "Try it" message — carries them as `timeZone` / `locale`.
 */

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
beforeEach(() => {
  fetchMock.mockReset();
  // The body is what is checked; the answer is a failure the caller sees.
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ detail: "stop" }), { status: 500 }));
  vi.stubGlobal("fetch", fetchMock);
  document.cookie = "mx_csrf=tok";
  useWorkspaceStore.setState({ userId: "u1", pendingDeletion: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const sentBody = (index = 0) => JSON.parse(String(fetchMock.mock.calls[index][1]?.body));

const stubBrowser = (timeZone: unknown, language: unknown) => {
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
    timeZone,
  } as Intl.ResolvedDateTimeFormatOptions);
  vi.spyOn(navigator, "language", "get").mockReturnValue(language as string);
};

describe("clientClock", () => {
  it("gives the browser's time zone and language", () => {
    stubBrowser("Europe/Athens", "el-GR");
    expect(clientClock()).toEqual({ timeZone: "Europe/Athens", locale: "el-GR" });
  });

  it("leaves out a value of an unexpected shape", () => {
    stubBrowser("../../etc/passwd", "en-GB; drop");
    expect(clientClock()).toEqual({});
    stubBrowser(undefined, "x".repeat(40));
    expect(clientClock()).toEqual({});
  });

  it("survives a browser without Intl time zone support", () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(() => {
      throw new RangeError("no tz");
    });
    vi.spyOn(navigator, "language", "get").mockReturnValue("en-US");
    expect(clientClock()).toEqual({ locale: "en-US" });
  });
});

describe("every run start carries the clock context", () => {
  const modes: InferenceStartMode[] = ["new", "send", "edit", "retry", "shared_continue"];

  it.each(modes)("a %s start sends timeZone and locale", async (mode) => {
    stubBrowser("America/New_York", "en-US");
    await expect(startInference("u1", { mode, conversationId: "c1" })).rejects.toThrow();
    expect(sentBody()).toMatchObject({ mode, conversationId: "c1", timeZone: "America/New_York", locale: "en-US" });
  });

  it("a send that may be queued sends them too", async () => {
    stubBrowser("Asia/Tokyo", "ja");
    await expect(startInferenceOrQueue("u1", { mode: "send", conversationId: "c1" })).rejects.toThrow();
    expect(sentBody()).toMatchObject({ queue_if_busy: true, timeZone: "Asia/Tokyo", locale: "ja" });
  });

  it("a Try it message sends them", async () => {
    stubBrowser("Europe/Athens", "el");
    const request = {
      agentId: null, conversationId: null, message: "hi", draft: {}, approvals: {},
    } as unknown as AgentTrialStartRequest;
    await expect(startAgentTrial("u1", request)).rejects.toThrow();
    expect(sentBody()).toMatchObject({ message: "hi", timeZone: "Europe/Athens", locale: "el" });
  });

  it("a browser with no usable values sends neither key", async () => {
    stubBrowser("", "");
    await expect(startInference("u1", { mode: "new", agentId: "a1" })).rejects.toThrow();
    const body = sentBody();
    expect(body).not.toHaveProperty("timeZone");
    expect(body).not.toHaveProperty("locale");
  });
});
