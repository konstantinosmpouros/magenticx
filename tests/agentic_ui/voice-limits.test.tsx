// @vitest-environment happy-dom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Voice mode running the real agent (useVoiceAgentSession), end to end with a
 * fake microphone: a spoken turn is transcribed and sent as the conversation's
 * message, the streaming answer is spoken piece by piece, speaking over it
 * stops the voice and the run, and the session's limits close it.
 */

const api = vi.hoisted(() => ({
  transcribeVoiceTurn: vi.fn(),
  speakVoiceText: vi.fn(),
  warmMcpSessions: vi.fn(),
  openVoiceSpeaker: vi.fn(),
}));
vi.mock("@/shared/lib/api", () => api);
// The realtime voice's WebRTC side is the browser's: faked here, its own logic
// (pieces one at a time, measures) is pure and lives in realtimeSpeaker.ts.
const realtime = vi.hoisted(() => ({ createRealtimeSpeaker: vi.fn() }));
vi.mock("@/features/voice/lib/realtimeSpeaker", () => realtime);

import { useVoiceAgentSession } from "@/features/voice/hooks/useVoiceAgentSession";
import { VOICE_IDLE_MS, VOICE_SESSION_MAX_MS, VOICE_TEXT_MAX_CHARS } from "@/shared/lib/consts";
import type { InferenceRun, MessageOut } from "@/shared/lib/types";

const RATE = 16_000;
const FRAME = 2048; // 128 ms at 16 kHz

let processor: { onaudioprocess: ((event: unknown) => void) | null; connect: () => void; disconnect: () => void };
let clock = 0;

class FakeAudioContext {
  sampleRate = RATE;
  destination = {};
  get currentTime() {
    return clock / 1000;
  }
  createMediaStreamSource() {
    return { connect: () => undefined };
  }
  createScriptProcessor() {
    processor = { onaudioprocess: null, connect: () => undefined, disconnect: () => undefined };
    return processor;
  }
  createGain() {
    return { gain: { value: 1 }, connect: () => undefined };
  }
  createMediaElementSource() {
    return { connect: () => undefined };
  }
  createMediaStreamDestination() {
    return { stream: { id: "reply" } };
  }
  async close() {}
}

const track = { stop: vi.fn(), enabled: true };
const stream = { getTracks: () => [track], getAudioTracks: () => [track] };

/** `ms` of microphone frames at loudness `level`. */
function speakFor(ms: number, level: number) {
  for (let at = 0; at < ms; at += (FRAME / RATE) * 1000) {
    clock += (FRAME / RATE) * 1000;
    processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(FRAME).fill(level) } });
  }
}

const run = (over: Partial<InferenceRun> & { text: string }): InferenceRun =>
  ({
    id: "run-1",
    userId: "u1",
    conversationId: "conv-1",
    assistantMessageId: "m2",
    status: "running",
    messagePath: [],
    timeline: { blocks: [{ kind: "content", id: "c1", text: over.text }] },
    ...over,
  }) as unknown as InferenceRun;

beforeEach(() => {
  clock = 0;
  track.stop.mockClear();
  api.transcribeVoiceTurn.mockReset().mockResolvedValue("Γεια σου, τι κάνεις;");
  api.speakVoiceText.mockReset().mockResolvedValue(new Blob(["mp3"], { type: "audio/mpeg" }));
  api.warmMcpSessions.mockReset().mockResolvedValue(undefined);
  // No WebRTC in tests: the realtime voice refuses, and the standard voice
  // speaks (its fallback) unless a test hands back a working one.
  realtime.createRealtimeSpeaker.mockReset().mockRejectedValue(new Error("no WebRTC here"));
  vi.stubGlobal("AudioContext", FakeAudioContext);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => stream) },
  });
  Object.defineProperty(navigator, "languages", { configurable: true, value: ["el-GR", "en-US"] });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  URL.createObjectURL = vi.fn(() => "blob:voice");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openSession(props: { run: InferenceRun | null } = { run: null }) {
  const toast = vi.fn();
  const sendTurn = vi.fn();
  const stopRun = vi.fn();
  const hook = renderHook(
    ({ current, messages = [] }: { current: InferenceRun | null; messages?: MessageOut[] }) =>
      useVoiceAgentSession({ toast, run: current, messages, sendTurn, stopRun }),
    { initialProps: { current: props.run } as { current: InferenceRun | null; messages?: MessageOut[] } },
  );
  await act(async () => {
    await hook.result.current.start({ userId: "u1", selectedAgent: "omni", conversationId: "conv-1" });
  });
  speakFor(500, 0.001); // the room, so the noise floor settles
  return { hook, toast, sendTurn, stopRun };
}

describe("voice mode running the agent", () => {
  it("sends a spoken turn as the conversation's message, hinted with the languages", async () => {
    const { hook, sendTurn } = await openSession();
    await act(async () => {
      speakFor(800, 0.3);
      speakFor(1200, 0.001);
    });
    await waitFor(() => expect(sendTurn).toHaveBeenCalledWith("Γεια σου, τι κάνεις;"));
    expect(api.transcribeVoiceTurn).toHaveBeenCalledWith(
      "u1",
      expect.any(Blob),
      { conversationId: "conv-1", browserLanguages: ["el-GR", "en-US"] },
    );
    expect(hook.result.current.status).toBe("thinking");
  });

  it("speaks the answer as it streams, the first sentence at once", async () => {
    const { hook } = await openSession();
    await act(async () => {
      speakFor(800, 0.3);
      speakFor(1200, 0.001);
    });
    await waitFor(() => expect(api.transcribeVoiceTurn).toHaveBeenCalled());
    await act(async () => {
      hook.rerender({ current: run({ text: "Καλά είμαι! Εσύ " }) });
    });
    await waitFor(() => expect(api.speakVoiceText).toHaveBeenCalledWith("u1", "Καλά είμαι!", undefined));
    await act(async () => {
      hook.rerender({ current: run({ text: "Καλά είμαι! Εσύ πώς είσαι;", status: "completed" }) });
    });
    await waitFor(() => expect(api.speakVoiceText).toHaveBeenCalledWith("u1", "Εσύ πώς είσαι;", undefined));
  });

  it("speaks the end of an answer whose run has already left, from the saved message", async () => {
    // A run drops out of the run map the moment it ends: the last words (all
    // of a short answer) are only in the message it was saved as.
    const { hook } = await openSession();
    await act(async () => {
      speakFor(800, 0.3);
      speakFor(1200, 0.001);
    });
    await waitFor(() => expect(api.transcribeVoiceTurn).toHaveBeenCalled());
    await act(async () => {
      hook.rerender({ current: run({ text: "Γεια" }) });
    });
    const saved = { id: "m2", sender: "ai", content: "Γεια σου! Πώς μπορώ να βοηθήσω;" } as unknown as MessageOut;
    await act(async () => {
      hook.rerender({ current: null, messages: [saved] });
    });
    await waitFor(() =>
      expect(api.speakVoiceText).toHaveBeenCalledWith("u1", "Γεια σου! Πώς μπορώ να βοηθήσω;", undefined),
    );
    // The piece finishes playing: nothing is left, so it listens again.
    await act(async () => {
      document.querySelector("audio")?.dispatchEvent(new Event("ended"));
    });
    await waitFor(() => expect(hook.result.current.status).toBe("listening"));
  });

  it("a new turn while the agent still works stops that run", async () => {
    const { hook, stopRun, sendTurn } = await openSession();
    await act(async () => {
      speakFor(800, 0.3);
      speakFor(1200, 0.001);
    });
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    await act(async () => {
      hook.rerender({ current: run({ text: "" }) });
    });
    await act(async () => {
      speakFor(800, 0.3);
      speakFor(1200, 0.001);
    });
    expect(stopRun).toHaveBeenCalled();
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
  });

  it("stops the voice and the run when spoken over", async () => {
    const { hook, stopRun } = await openSession();
    await act(async () => {
      speakFor(800, 0.3);
      speakFor(1200, 0.001);
    });
    await waitFor(() => expect(api.transcribeVoiceTurn).toHaveBeenCalled());
    await act(async () => {
      hook.rerender({ current: run({ text: "Μια μεγάλη απάντηση. " }) });
    });
    await waitFor(() => expect(hook.result.current.status).toBe("speaking"));
    await act(async () => {
      speakFor(800, 0.6); // loud enough over the answer
    });
    expect(stopRun).toHaveBeenCalled();
    expect(hook.result.current.status).toBe("listening");
  });

  it("closes a session nobody speaks in, and ends any at its maximum", async () => {
    vi.useFakeTimers();
    const first = await openSession();
    await act(async () => {
      vi.advanceTimersByTime(VOICE_IDLE_MS + 1_000);
    });
    expect(first.hook.result.current.status).toBe("closed");
    expect(track.stop).toHaveBeenCalled();
    expect(first.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Voice mode ended" }));

    const second = await openSession();
    for (let elapsed = 0; elapsed < VOICE_SESSION_MAX_MS; elapsed += 120_000) {
      await act(async () => {
        vi.advanceTimersByTime(120_000);
        speakFor(300, 0.3); // a turn starts: the session is in use
        speakFor(1200, 0.001); // the turn ends
      });
    }
    expect(second.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Voice mode ends in a minute" }));
    expect(second.hook.result.current.status).toBe("closed");
  });

  it("opens the user's MCP sessions as soon as voice mode starts", async () => {
    await openSession();
    expect(api.warmMcpSessions).toHaveBeenCalledWith("u1");
  });

  it("the realtime voice reads the answer, not the speech route", async () => {
    const said: string[] = [];
    let hooks: { onSound: () => void; onIdle: () => void } | null = null;
    realtime.createRealtimeSpeaker.mockImplementation(async (options) => {
      hooks = options;
      return { stream: { id: "realtime" }, say: (text: string) => said.push(text), stop: vi.fn(), busy: () => false, close: vi.fn() };
    });
    const { hook } = await openSession();
    expect(hook.result.current.replyStream).toEqual({ id: "realtime" });
    await act(async () => {
      speakFor(800, 0.3);
      speakFor(1200, 0.001);
    });
    await waitFor(() => expect(api.transcribeVoiceTurn).toHaveBeenCalled());
    await act(async () => {
      hook.rerender({ current: run({ text: "Καλά είμαι! Εσύ " }) });
    });
    expect(said).toEqual(["Καλά είμαι!"]);
    expect(api.speakVoiceText).not.toHaveBeenCalled();
    await act(async () => hooks?.onSound());
    expect(hook.result.current.status).toBe("speaking");
  });

  it("falls back to the standard voice when the realtime one cannot connect", async () => {
    const { hook, toast } = await openSession();
    expect(hook.result.current.status).toBe("listening");
    expect(toast).toHaveBeenCalled();
    await act(async () => {
      speakFor(800, 0.3);
      speakFor(1200, 0.001);
    });
    await waitFor(() => expect(api.transcribeVoiceTurn).toHaveBeenCalled());
    await act(async () => {
      hook.rerender({ current: run({ text: "Καλά είμαι! Εσύ " }) });
    });
    await waitFor(() => expect(api.speakVoiceText).toHaveBeenCalledWith("u1", "Καλά είμαι!", undefined));
  });

  it("cuts a typed message at its limit", async () => {
    const { hook, sendTurn } = await openSession();
    await act(async () => {
      hook.result.current.sendText("a".repeat(VOICE_TEXT_MAX_CHARS + 500));
    });
    expect(sendTurn).toHaveBeenCalledWith("a".repeat(VOICE_TEXT_MAX_CHARS));
  });
});
