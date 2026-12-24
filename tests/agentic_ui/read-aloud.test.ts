// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createReadAloudHandlers } from "@/features/chat/handlers/messages";
import { createStreamedSound } from "@/features/chat/lib/streamedSound";
import * as api from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import type { MessageOut } from "@/shared/lib/types";

/** Read aloud plays the voice while it is still arriving, and stops asking for it when nobody listens. */

type Source = {
  at: number;
  samples: number[];
  onended: (() => void) | null;
};
let sources: Source[] = [];
let contexts: FakeContext[] = [];

class FakeContext {
  currentTime = 1;
  destination = {};
  closed = false;
  constructor(readonly options: { sampleRate: number }) {
    contexts.push(this);
  }
  resume = () => Promise.resolve();
  close = () => {
    this.closed = true;
    return Promise.resolve();
  };
  createBuffer = (_channels: number, length: number, rate: number) => {
    const data = new Float32Array(length);
    return { duration: length / rate, getChannelData: () => data };
  };
  createBufferSource = () => {
    const source = {
      at: -1,
      samples: [] as number[],
      onended: null,
      buffer: null as null | { getChannelData: () => Float32Array },
      connect: () => undefined,
      start(at: number) {
        source.at = at;
        source.samples = [...source.buffer!.getChannelData()];
        sources.push(source);
      },
    };
    return source;
  };
}

/** A sound the test feeds by hand; `left` tells whether the player gave it up. */
function feed() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const state = { left: false };
  const stream = new ReadableStream<Uint8Array>({
    start: (c) => void (controller = c),
    cancel: () => void (state.left = true),
  });
  return {
    stream,
    state,
    send: (bytes: number) => controller.enqueue(new Uint8Array(bytes)),
    raw: (bytes: number[]) => controller.enqueue(new Uint8Array(bytes)),
    end: () => controller.close(),
    fail: () => controller.error(new TypeError("network")),
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.restoreAllMocks();
  sources = [];
  contexts = [];
  vi.stubGlobal("AudioContext", FakeContext);
});

describe("the streamed sound", () => {
  it("is heard before the stream ends, each batch where the last one stops", async () => {
    const wire = feed();
    const played = createStreamedSound().play(wire.stream);
    wire.send(4_800); // 0.1 s
    await settle();
    expect(sources).toHaveLength(1);
    wire.send(19_200); // 0.4 s
    await settle();
    expect(sources).toHaveLength(2);
    expect(sources[1]!.at).toBeCloseTo(sources[0]!.at + 0.1);
    wire.end();
    await settle();
    sources[1]!.onended?.();
    await played;
    expect(contexts[0]!.closed).toBe(true);
  });

  it("puts a sample split between two chunks back together", async () => {
    const wire = feed();
    void createStreamedSound().play(wire.stream);
    wire.raw([0x00, 0x40, 0x00]);
    wire.raw([0xc0]);
    wire.end();
    await settle();
    expect(sources[0]!.samples).toEqual([0.5, -0.5]);
  });

  it("leaves the stream when it is stopped, so no more of it is made", async () => {
    const wire = feed();
    const sound = createStreamedSound();
    const played = sound.play(wire.stream);
    wire.send(4_800);
    await settle();
    sound.stop();
    await played;
    await settle();
    expect(wire.state.left).toBe(true);
    expect(contexts[0]!.closed).toBe(true);
  });
});

describe("Read aloud on a message", () => {
  const message = { id: "m1", sender: "ai", content: "Hello" } as MessageOut;
  const setup = () => {
    const speaking: (string | null)[] = [];
    const toast = vi.fn();
    const handlers = createReadAloudHandlers({
      userId: "u1",
      conversationId: "c1",
      setSpeakingMessageId: (id) => speaking.push(id),
      toast,
    });
    return { ...handlers, speaking, toast };
  };

  it("stops on a second click and drops the request", async () => {
    const wire = feed();
    const open = vi.spyOn(api, "openMessageReadAloud").mockResolvedValue(wire.stream);
    const { handleReadAloud, speaking, toast } = setup();
    const first = handleReadAloud(message);
    await settle();
    expect(speaking.at(-1)).toBe("m1");
    await handleReadAloud(message);
    await first;
    expect(speaking.at(-1)).toBeNull();
    expect(open.mock.calls[0]![3].aborted).toBe(true);
    expect(toast).not.toHaveBeenCalled();
  });

  it("says when there is nothing to read, and when the sound broke off", async () => {
    const open = vi.spyOn(api, "openMessageReadAloud");
    open.mockRejectedValueOnce(new ApiError("empty", { status: 400 }));
    const { handleReadAloud, speaking, toast } = setup();
    await handleReadAloud(message);
    expect(toast.mock.calls[0]![0].title).toBe("Nothing to read");

    const wire = feed();
    open.mockResolvedValueOnce(wire.stream);
    const reading = handleReadAloud(message);
    wire.fail();
    await reading;
    expect(toast.mock.calls[1]![0].description).toContain("before the end");
    expect(speaking.at(-1)).toBeNull();
  });
});
