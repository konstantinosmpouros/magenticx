// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Where we left off": asked for once per opening of a conversation left a day
 * ago or more, shown while its message is the last on screen, closed for good.
 */
vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  fetchRecap: vi.fn(),
  closeRecap: vi.fn(),
}));

import { useRecap } from "@/features/chat/hooks/useRecap";
import { closeRecap, fetchRecap } from "@/shared/lib/api";
import type { MessageOut } from "@/shared/lib/types";

const ask = vi.mocked(fetchRecap);
const close = vi.mocked(closeRecap);
const HOUR = 60 * 60 * 1000;

const message = (id: string, hoursAgo: number) =>
  ({ id, sender: "ai", created_at: new Date(Date.now() - hoursAgo * HOUR) }) as MessageOut;
const open = (id: string, hoursAgo = 48) => ({
  userId: "u1",
  conversation: { id, isPrivate: false, messages: [message("m1", hoursAgo), message("m2", hoursAgo)] },
  leafMessageId: "m2" as string | null,
  busy: false,
  replaced: false,
});
const mount = async (props: ReturnType<typeof open>) => {
  const view = renderHook((current: ReturnType<typeof open>) => useRecap(current), { initialProps: props });
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  return view;
};

describe("the recap of an old conversation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    ask.mockReset().mockResolvedValue("The plan is ready.");
    close.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => vi.useRealTimers());

  it("is asked for once per opening and goes when the conversation goes on", async () => {
    const props = open("c1");
    const { result, rerender } = await mount(props);
    expect(ask.mock.calls).toEqual([["u1", "c1", "m2", expect.any(AbortSignal)]]);
    expect(result.current.current?.text).toBe("The plan is ready.");
    rerender({ ...props, busy: true });
    expect(result.current.current).toBeNull();
    rerender({ ...props, leafMessageId: "m1" });
    expect(result.current.current).toBeNull();
    rerender(props);
    expect(result.current.current).not.toBeNull();
    expect(ask).toHaveBeenCalledTimes(1);
    rerender(open("c2", 2));
    expect(result.current.current).toBeNull();
    rerender(props);
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("is not asked for when recent, private or being answered, nor later in that opening", async () => {
    const props = open("c1");
    await mount(open("c1", 23));
    await mount({ ...props, conversation: { ...props.conversation, isPrivate: true } });
    const { rerender } = await mount({ ...props, busy: true });
    rerender(props);
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(ask).not.toHaveBeenCalled();
  });

  it("costs nothing when only passing by, and is dropped when left before it is written", async () => {
    const { rerender, result } = renderHook((p: ReturnType<typeof open>) => useRecap(p), { initialProps: open("c1") });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    rerender(open("c2"));
    let answer: (text: string) => void = () => undefined;
    ask.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(ask.mock.calls.map(([, id]) => id)).toEqual(["c2"]);
    const signal = ask.mock.calls[0][3];
    expect(signal.aborted).toBe(false);
    rerender(open("c3", 2));
    expect(signal.aborted).toBe(true);
    await act(async () => answer("Late."));
    expect(result.current.current).toBeNull();

    const going = await mount(open("c4"));
    going.rerender({ ...open("c4"), busy: true });
    expect(ask.mock.calls.at(-1)?.[3].aborted).toBe(true);
  });

  it("closes for good, gives way to a side answer, and says nothing of a failure", async () => {
    const first = await mount(open("c1"));
    act(() => first.result.current.close());
    expect(close).toHaveBeenCalledWith("u1", "c1", "m2");
    expect(first.result.current.current).toBeNull();

    const props = open("c1");
    const second = await mount(props);
    second.rerender({ ...props, replaced: true });
    second.rerender(props);
    expect(second.result.current.current).toBeNull();
    expect(close).toHaveBeenCalledTimes(1);

    ask.mockRejectedValueOnce(new Error("x"));
    expect((await mount(props)).result.current.current).toBeNull();
  });
});
