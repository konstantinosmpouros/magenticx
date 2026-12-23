// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createRealtimeSpeaker } from "@/features/voice/lib/realtimeSpeaker";

/** What the realtime voice tells voice mode about its sound (the avatar's words follow it), over a stand-in WebRTC channel. */

class FakeChannel extends EventTarget {
  readyState = "open";
  sent: { type: string }[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: string }) => void) | null = null;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {}
}
let channel: FakeChannel;

const hooks = {
  onSound: vi.fn(),
  onMade: vi.fn(),
  onQuiet: vi.fn(),
  onIdle: vi.fn(),
  onError: vi.fn(),
};
const server = (event: Record<string, unknown>) =>
  channel.onmessage?.({ data: JSON.stringify(event) });
const done = (status: string, tokens?: number) =>
  server({
    type: "response.done",
    response: {
      status,
      usage: tokens ? { output_token_details: { audio_tokens: tokens } } : undefined,
    },
  });

beforeEach(() => {
  channel = new FakeChannel();
  Object.values(hooks).forEach((hook) => hook.mockReset());
  vi.stubGlobal(
    "RTCPeerConnection",
    class {
      addTrack() {}
      createDataChannel = () => channel;
      createOffer = async () => ({ type: "offer", sdp: "offer" });
      async setLocalDescription() {}
      async setRemoteDescription() {}
      close() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

const open = () =>
  createRealtimeSpeaker({
    context: {
      createMediaStreamDestination: () => ({
        stream: { getAudioTracks: () => [], getTracks: () => [] },
      }),
    } as unknown as AudioContext,
    connect: async () => "answer",
    ...hooks,
  });

describe("the realtime voice", () => {
  it("reads one piece after another and says how long each one plays", async () => {
    const speaker = await open();
    speaker.say("One.");
    speaker.say("Two.");
    expect(channel.sent).toHaveLength(1);
    server({ type: "output_audio_buffer.started" });
    expect(hooks.onSound).toHaveBeenCalledTimes(1);
    done("completed", 40); // 40 tokens of 50 ms
    expect(hooks.onMade).toHaveBeenLastCalledWith(2);
    expect(channel.sent).toHaveLength(2);
    done("completed");
    expect(hooks.onMade).toHaveBeenLastCalledWith(null);
    expect(hooks.onIdle).not.toHaveBeenCalled();
    server({ type: "output_audio_buffer.stopped" });
    expect(hooks.onQuiet).toHaveBeenCalledTimes(1);
    expect(hooks.onIdle).toHaveBeenCalledTimes(1);
  });

  it("does not take a cancelled piece for the next one's length", async () => {
    const speaker = await open();
    speaker.say("One.");
    speaker.stop();
    done("cancelled", 10);
    expect(hooks.onMade).not.toHaveBeenCalled();
  });
});
