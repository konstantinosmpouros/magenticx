// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Voice mode's limits, kept by the browser because the audio goes straight to
 * OpenAI: a session nobody speaks in closes after VOICE_IDLE_MS, any session
 * after VOICE_SESSION_MAX_MS (a notice a minute before), a typed message is cut
 * at VOICE_TEXT_MAX_CHARS, and the open conversation and the browser's
 * languages go with the session request.
 */

const api = vi.hoisted(() => ({ createRealtimeVoiceSession: vi.fn() }));
vi.mock("@/shared/lib/api", () => api);

import { useRealtimeVoiceSession } from "@/features/voice/hooks/useRealtimeVoiceSession";
import { VOICE_IDLE_MS, VOICE_SESSION_MAX_MS, VOICE_TEXT_MAX_CHARS } from "@/shared/lib/consts";

/** The data channel the hook opens: an EventTarget that records what is sent. */
class FakeChannel extends EventTarget {
  readyState = "open";
  sent: string[] = [];
  send(data: string) {
    this.sent.push(data);
  }
  close() {}
}

let channel: FakeChannel;

class FakePeer {
  connectionState = "new";
  onconnectionstatechange: (() => void) | null = null;
  ontrack: ((event: unknown) => void) | null = null;
  addTrack() {}
  createDataChannel() {
    channel = new FakeChannel();
    return channel;
  }
  async createOffer() {
    return { type: "offer", sdp: "v=0 offer" };
  }
  async setLocalDescription() {}
  async setRemoteDescription() {}
  close() {}
}

const track = { stop: vi.fn(), enabled: true };
const stream = { getTracks: () => [track], getAudioTracks: () => [track] };

beforeEach(() => {
  vi.useFakeTimers();
  api.createRealtimeVoiceSession.mockReset().mockResolvedValue({ sdp: "answer", model: "m", voice: "alloy" });
  vi.stubGlobal("RTCPeerConnection", FakePeer);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => stream) },
  });
  Object.defineProperty(navigator, "languages", { configurable: true, value: ["el-GR", "en-US"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openSession(toast = vi.fn()) {
  const hook = renderHook(() => useRealtimeVoiceSession({ toast }));
  await act(async () => {
    await hook.result.current.start({ userId: "u1", selectedAgent: "omni", conversationId: "conv-1" });
  });
  await act(async () => {
    channel.dispatchEvent(new Event("open"));
  });
  return { hook, toast };
}

const speak = () =>
  act(async () => {
    channel.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type: "input_audio_buffer.speech_started" }) }));
  });

describe("voice mode's limits", () => {
  it("sends the open conversation and the browser's languages with the session", async () => {
    await openSession();
    expect(api.createRealtimeVoiceSession).toHaveBeenCalledWith(
      "u1",
      expect.objectContaining({ conversationId: "conv-1", browserLanguages: ["el-GR", "en-US"] }),
    );
  });

  it("closes a session nobody speaks in, and speech keeps it open", async () => {
    const { hook, toast } = await openSession();
    await act(async () => {
      vi.advanceTimersByTime(VOICE_IDLE_MS - 1_000);
    });
    await speak();
    await act(async () => {
      vi.advanceTimersByTime(VOICE_IDLE_MS - 1_000);
    });
    expect(hook.result.current.status).not.toBe("closed");

    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });
    expect(hook.result.current.status).toBe("closed");
    expect(track.stop).toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Voice mode ended" }));
  });

  it("ends any session at its maximum, with a notice a minute before", async () => {
    const { hook, toast } = await openSession();
    // Talk every two minutes so the idle limit never fires, up to a minute before the end.
    for (let elapsed = 0; elapsed < VOICE_SESSION_MAX_MS - 120_000; elapsed += 120_000) {
      await act(async () => {
        vi.advanceTimersByTime(120_000);
      });
      await speak();
    }
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Voice mode ends in a minute" }));
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Voice mode ends in a minute" }));
    expect(hook.result.current.status).not.toBe("closed");
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(hook.result.current.status).toBe("closed");
  });

  it("cuts a typed message at its limit", async () => {
    const { hook } = await openSession();
    await act(async () => {
      hook.result.current.sendText("a".repeat(VOICE_TEXT_MAX_CHARS + 500));
    });
    const item = JSON.parse(channel.sent[0]!);
    expect(item.item.content[0].text).toHaveLength(VOICE_TEXT_MAX_CHARS);
  });
});
