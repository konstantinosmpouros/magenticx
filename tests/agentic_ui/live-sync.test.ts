// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ConversationDetail,
  ConversationSummary,
  InferenceRun,
  InferenceStartOutcome,
  MessageOut,
} from "@/shared/lib/types";

/**
 * One conversation live on every screen, the web half. One rule: when the server
 * says a run began, or this screen is back, what it lacks is read again.
 *
 * Pinned here: a start is taken in before its own announcement is looked at; the
 * read adds what is missing (and follows its run) without losing or re-rendering
 * what is on screen; the sidebar's first page follows the server; and a send from
 * a screen that does not know a run is going is queued.
 */

const api = vi.hoisted(() => ({
  startInference: vi.fn(),
  startInferenceOrQueue: vi.fn(),
  resumeInferenceRun: vi.fn(),
  cancelInferenceRun: vi.fn(),
  getActiveInferenceRuns: vi.fn(() => new Promise(() => {})),
  connectInferenceStream: vi.fn(() => new Promise(() => {})),
  getConversationDetail: vi.fn(),
  getSidebarConversations: vi.fn(async () => [] as unknown[]),
  getConversationGroups: vi.fn(async () => [] as unknown[]),
  connectSidebarChannel: vi.fn(() => new Promise(() => {})),
}));
vi.mock("@/shared/lib/api", () => api);

const { useInferenceRuns } = await import("@/features/inference/useInferenceRuns");
const { createInferenceHandlers } = await import("@/features/inference/inference");
const { mergeLiveRow, mergeSidebarPage, mergeStoredConversation, useScreenSync } =
  await import("@/features/chat/hooks/useScreenSync");

const CONV = "conv-1";
const T0 = 1_000_000;

const row = (id: string, parentMessageId: string | null, over: Partial<MessageOut> = {}) =>
  ({
    id,
    parentMessageId,
    sender: id.startsWith("a") ? "ai" : "user",
    content: id,
    created_at: new Date(T0),
    updated_at: new Date(T0),
    attachments: [],
    ...over,
  }) as MessageOut;

const conv = (messages: MessageOut[], over: Partial<ConversationDetail> = {}) =>
  ({ id: CONV, title: "Chat", messages, activeRunId: null, isStreaming: false, ...over }) as ConversationDetail;

const run = (id: string, status = "running") =>
  ({
    id,
    conversationId: CONV,
    assistantMessageId: id,
    status,
    messagePath: ["u1", "a1", "u2", id],
    rawEvents: [],
    pendingInterrupts: 0,
    startedAt: new Date(T0),
    updatedAt: new Date(T0),
  }) as unknown as InferenceRun;

const startAnswer = (id: string) => ({
  run: run(id),
  message: null,
  summary: { id: CONV, isPrivate: false, updated_at: new Date(T0).toISOString() },
  detail: conv([row("u1", null), row("a1", "u1"), row("u2", "a1"), row(id, "u2")]),
});

afterEach(() => vi.clearAllMocks());

describe("useInferenceRuns", () => {
  const setCurrentConversation = vi.fn();
  const mount = (currentActiveRunId: string | null = null) =>
    renderHook(
      (props: { currentActiveRunId: string | null }) =>
        useInferenceRuns({
          userId: "user-1",
          currentConversationId: CONV,
          ...props,
          setConversations: vi.fn(),
          setCurrentConversation,
          setThinkingState: vi.fn(),
          toast: vi.fn(),
        }),
      { initialProps: { currentActiveRunId } },
    );

  it("startSettled waits for a start on its way and for its messages, and never rejects", async () => {
    let answer: (value: unknown) => void = () => {};
    api.startInference.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const { result } = mount();
    let settled = false;
    let start: Promise<unknown> = Promise.resolve();
    await act(async () => {
      start = result.current.beginRun({ mode: "send", conversationId: CONV } as never);
      void result.current.startSettled().then(() => (settled = true));
    });
    // Its own announcement can come now: the stored message must not join the optimistic one.
    expect(settled).toBe(false);
    await act(async () => {
      answer(startAnswer("a2"));
      await start;
    });
    expect(settled).toBe(true);
    expect(setCurrentConversation).toHaveBeenCalled();

    api.startInference.mockRejectedValueOnce(new Error("busy"));
    await act(async () => {
      await expect(result.current.beginRun({ mode: "send" } as never)).rejects.toThrow("busy");
      await result.current.startSettled();
    });
  });

  it("follows the next queued run even when the last one's end comes after it", async () => {
    const push: Record<string, (frame: unknown) => void> = {};
    api.connectInferenceStream.mockImplementation(((_u: string, id: string, onEvent: (f: unknown) => void) => {
      push[id] = onEvent;
      return new Promise(() => {});
    }) as never);
    const { result, rerender } = mount("a1");
    act(() => push.a1({ type: "snapshot", run: run("a1") }));
    // The read brought the queue's next run; only then does the first one end.
    rerender({ currentActiveRunId: "a2" });
    act(() => push.a1({ type: "terminal", run: run("a1", "completed") }));
    rerender({ currentActiveRunId: null });
    act(() => push.a2({ type: "snapshot", run: run("a2") }));
    expect(result.current.getRunForConversation(CONV)?.id).toBe("a2");
  });
});

/**
 * A stream is a connection held open, and a browser allows six per site for all
 * its tabs: one per running conversation left the chat just opened empty, its
 * approval card too, until another run ended.
 */
describe("useInferenceRuns listens to the open conversation's run only", () => {
  type Props = { currentConversationId: string | null; currentActiveRunId: string | null };
  const setConversations = vi.fn();
  const inConversation = (id: string, conversationId: string, over = {}) =>
    ({ ...run(id), conversationId, ...over }) as InferenceRun;
  const open = (initialProps: Props) => {
    const listening = new Map<string, AbortSignal>();
    const push: Record<string, (frame: unknown) => void> = {};
    api.connectInferenceStream.mockImplementation(((
      _u: string,
      id: string,
      onEvent: (f: unknown) => void,
      signal: AbortSignal,
    ) => {
      listening.set(id, signal);
      push[id] = onEvent;
      return new Promise(() => {});
    }) as never);
    const hook = renderHook(
      (props: Props) =>
        useInferenceRuns({
          userId: "user-1",
          ...props,
          setConversations,
          setCurrentConversation: vi.fn(),
          setThinkingState: vi.fn(),
          toast: vi.fn(),
        }),
      { initialProps },
    );
    const live = () => [...listening].filter(([, signal]) => !signal.aborted).map(([id]) => id);
    return { ...hook, push, live };
  };
  const text = { type: "TEXT_MESSAGE_CHUNK", delta: "Hello", seq: 1 };

  it("opens no stream for the others, and says which of them wait", async () => {
    api.getActiveInferenceRuns.mockResolvedValueOnce([
      inConversation("a1", "conv-1"),
      inConversation("b1", "conv-2", { pendingInterrupts: 1 }),
    ] as never);
    const { live } = open({ currentConversationId: "conv-1", currentActiveRunId: "a1" });
    await act(async () => {});
    expect(live()).toEqual(["a1"]);
    const rows = setConversations.mock.calls[0][0]([{ id: "conv-1" }, { id: "conv-2" }]);
    expect(rows.map((r: ConversationSummary) => r.isWaiting)).toEqual([false, true]);
  });

  it("moves the stream with the open conversation and keeps what it had", () => {
    const { result, rerender, push, live } = open({ currentConversationId: "conv-1", currentActiveRunId: "a1" });
    act(() => push.a1({ type: "snapshot", run: inConversation("a1", "conv-1", { rawEvents: [text] }) }));
    rerender({ currentConversationId: "conv-2", currentActiveRunId: "b1" });
    expect(live()).toEqual(["b1"]);
    rerender({ currentConversationId: "conv-1", currentActiveRunId: "a1" });
    expect(live()).toEqual(["a1"]);
    expect(result.current.getRunForConversation("conv-1")?.timeline?.blocks).toHaveLength(1);
  });

  it("forgets a run that ended while its conversation was closed", () => {
    const { result, rerender, push } = open({ currentConversationId: "conv-1", currentActiveRunId: "a1" });
    act(() => push.a1({ type: "snapshot", run: inConversation("a1", "conv-1", { rawEvents: [text] }) }));
    rerender({ currentConversationId: "conv-2", currentActiveRunId: null });
    rerender({ currentConversationId: "conv-1", currentActiveRunId: null });
    expect(result.current.isConversationStreaming("conv-1")).toBe(false);
  });

  it("keeps the open run's events when the list of runs, which has none, comes after them", async () => {
    let list: (runs: unknown) => void = () => {};
    api.getActiveInferenceRuns.mockReturnValueOnce(new Promise((resolve) => (list = resolve)) as never);
    const { result, push } = open({ currentConversationId: "conv-1", currentActiveRunId: "a1" });
    act(() => push.a1({ type: "snapshot", run: inConversation("a1", "conv-1", { rawEvents: [text] }) }));
    await act(async () => list([inConversation("a1", "conv-1")]));
    expect(result.current.getRunForConversation("conv-1")?.timeline?.blocks).toHaveLength(1);
  });
});

describe("mergeStoredConversation", () => {
  const open = conv([row("u1", null), row("a1", "u1")]);

  it("returns the same object when the server has nothing new", () => {
    expect(mergeStoredConversation(open, conv([row("u1", null), row("a1", "u1")]))).toBe(open);
  });

  it("adds what is missing and takes over a run it does not know", () => {
    const stored = conv([...open.messages, row("u2", "a1"), row("a2", "u2")], {
      activeRunId: "a2",
      isStreaming: true,
    });
    const merged = mergeStoredConversation(open, stored);
    expect(merged.messages.map((m) => m.id)).toEqual(["u1", "a1", "u2", "a2"]);
    expect(merged.messages[0]).toBe(open.messages[0]);
    expect([merged.activeRunId, merged.isStreaming]).toEqual(["a2", true]);
  });

  it("keeps an optimistic message and a row that is newer here", () => {
    const finished = row("a1", "u1", { content: "the whole answer", updated_at: new Date(T0 + 5000) });
    const mine = conv([row("u1", null), finished, row("temp-1", "a1")]);
    // Read just before the answer ended: its row is still the empty placeholder,
    // and the run it names is one this screen saw end.
    const stale = conv([row("u1", null), row("a1", "u1", { content: "" })], { activeRunId: "a1" });
    expect(mergeStoredConversation(mine, stale)).toBe(mine);
  });

  it("takes a row that is newer on the server", () => {
    const stored = conv([row("u1", null), row("a1", "u1", { liked: true, updated_at: new Date(T0 + 1) })]);
    expect(mergeStoredConversation(open, stored).messages[1].liked).toBe(true);
  });
});

describe("mergeSidebarPage", () => {
  const chat = (id: string, minute: number, over: Partial<ConversationSummary> = {}) =>
    ({ id, title: id, updated_at: new Date(T0 + minute * 60_000).toISOString(), ...over }) as ConversationSummary;
  const merged = (rows: ConversationSummary[], page: ConversationSummary[], before = rows, size = 2) =>
    mergeSidebarPage(rows, page, new Map(before.map((r) => [r.id, r])), size).map((r) => r.id);

  it("brings in a new chat, drops one deleted elsewhere and keeps the later pages", () => {
    const rows = [chat("deleted", 9), chat("b", 8), chat("old", 1)];
    expect(merged(rows, [chat("new", 10), chat("b", 8)])).toEqual(["new", "b", "old"]);
  });

  it("keeps a chat made here while the read was on its way", () => {
    const rows = [chat("b", 8), chat("a", 7)];
    expect(merged([chat("mine", 11), ...rows], rows, rows)).toEqual(["mine", "b", "a"]);
  });

  it("a page that is not full is the whole list", () => {
    expect(merged([chat("b", 8), chat("old", 1)], [chat("b", 8)])).toEqual(["b"]);
  });

  it("nested ones come and go with their parent, whatever their age", () => {
    const nested = (id: string, minute: number, parent: string) => chat(id, minute, { nestedParentId: parent });
    const rows = [chat("a", 9), nested("a1", 1, "a"), nested("a2", 2, "a"), chat("b", 8), chat("old", 1), nested("old1", 0, "old")];
    // `a2` was deleted elsewhere, `a3` is new; `old` is past the page, so its nested one stays.
    expect(merged(rows, [chat("a", 9), nested("a1", 1, "a"), nested("a3", 3, "a"), chat("b", 8)])).toEqual(["a", "b", "a3", "a1", "old", "old1"]);
    // The parent is gone: so are they.
    expect(merged([chat("a", 9), nested("a1", 1, "a"), chat("b", 8)], [chat("b", 8)])).toEqual(["b"]);
  });

  it("takes the title and the live answer from the server, unless the row changed here meanwhile", () => {
    const quiet = chat("b", 8, { isStreaming: false, activeRunId: null });
    const busy = chat("b", 8, { isStreaming: true, activeRunId: "r" });
    const read = (held: ConversationSummary, page: ConversationSummary) =>
      mergeSidebarPage([held], [{ ...page, title: "Renamed" }], new Map([["b", quiet]]), 2)[0];
    expect(read(quiet, busy)).toMatchObject({ title: "Renamed", isStreaming: true, activeRunId: "r" });
    // It began here after the page was read.
    expect(read(busy, quiet)).toMatchObject({ title: "Renamed", isStreaming: true, activeRunId: "r" });
  });
});

describe("a chat in a group", () => {
  const chat = (id: string, day: number, over: Partial<ConversationSummary> = {}) =>
    ({ id, updated_at: `2026-01-${String(day).padStart(2, "0")}T00:00:00Z`, ...over }) as ConversationSummary;
  const old = chat("old", 1, { groupId: "g" });

  it("has a place whatever its age, also when it was just put there", () => {
    const rows = [chat("a", 9), chat("b", 8)];
    expect(mergeLiveRow(rows, old, null)?.map((r) => r.id)).toEqual(["a", "b", "old"]);
    expect(mergeLiveRow([chat("a", 9), old], chat("b", 5), null)).toBeNull();
  });

  it("does not count as the reach of Recent's page, and leaves when the server has it no more", () => {
    const [a, b] = [chat("a", 9), chat("b", 8)];
    const before = new Map([a, b, old].map((r) => [r.id, r]));
    expect(mergeSidebarPage([a, b, old], [a, old], before, 1).map((r) => r.id)).toEqual(["a", "b", "old"]);
    expect(mergeSidebarPage([a, b, old], [a], before, 1).map((r) => r.id)).toEqual(["a", "b"]);
  });
});

describe("mergeLiveRow", () => {
  const chat = (id: string, minute: number, over: Partial<ConversationSummary> = {}) =>
    ({ id, title: id, updated_at: new Date(T0 + minute * 60_000).toISOString(), ...over }) as ConversationSummary;
  const rows = [chat("a", 9), chat("b", 8), chat("c", 7), chat("c1", 6, { nestedParentId: "c" })];
  const ids = (next: ConversationSummary[] | null) => next?.map((r) => r.id);

  it("a chat that began to work on another device goes to the top with its circle", () => {
    const next = mergeLiveRow(rows, chat("c", 10, { isStreaming: true, activeRunId: "r" }), "a");
    expect(ids(next)).toEqual(["c", "a", "b", "c1"]);
    expect(next?.[0]).toMatchObject({ isStreaming: true, activeRunId: "r" });
  });

  it("brings in a chat started elsewhere, and takes out an archived one with those under it", () => {
    expect(ids(mergeLiveRow(rows, chat("new", 11), null))).toEqual(["new", "a", "b", "c", "c1"]);
    expect(ids(mergeLiveRow(rows, chat("c", 7, { isArchived: true }), null))).toEqual(["a", "b"]);
  });

  it("a message in a nested chat moves its parent up", () => {
    expect(ids(mergeLiveRow(rows, chat("c1", 12, { nestedParentId: "c" }), null))?.sort()).toEqual(["a", "b", "c", "c1"]);
    expect(mergeLiveRow(rows, chat("c1", 12, { nestedParentId: "c" }), null)?.find((r) => r.id === "c")?.updated_at)
      .toBe(chat("c", 12).updated_at);
  });

  it("has no place for one on a page not loaded, or under a parent that is not here", () => {
    expect(mergeLiveRow(rows, chat("old", 1), null)).toBeNull();
    expect(mergeLiveRow(rows, chat("x1", 12, { nestedParentId: "x" }), null)).toBeNull();
  });

  it("a rename keeps an answer waiting; its end does not", () => {
    const held = [chat("a", 9, { activeRunId: "r", isWaiting: true })];
    const waits = (over: Partial<ConversationSummary>) => mergeLiveRow(held, chat("a", 9, over), null)?.[0].isWaiting;
    expect(waits({ title: "New", activeRunId: "r" })).toBe(true);
    expect(waits({ activeRunId: "r", isWaiting: false })).toBe(false);
    expect(waits({ activeRunId: null })).toBe(false);
  });

  it("leaves the open chat's unread mark to this screen", () => {
    const unread = (id: string, openId: string) =>
      mergeLiveRow(rows, chat(id, 10, { isUnread: true }), openId)?.find((r) => r.id === id)?.isUnread;
    expect(unread("b", "a")).toBe(true);
    expect(unread("b", "b")).toBeFalsy();
  });
});

describe("useScreenSync", () => {
  beforeEach(() => vi.useFakeTimers({ now: T0, toFake: ["Date"] }));
  afterEach(() => vi.useRealTimers());

  const mount = (conversationId: string | null = CONV) =>
    renderHook(() => {
      const [open, setOpen] = useState<ConversationDetail | null>(conv([row("u1", null)]));
      const read = useScreenSync({
        userId: "u",
        conversationId,
        setCurrentConversation: setOpen,
        setConversations: vi.fn(),
      });
      return { open, read };
    });
  const comeBack = () =>
    act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });

  it("reads once on coming back, and shows what was missed", async () => {
    api.getConversationDetail.mockResolvedValue(conv([row("u1", null), row("a1", "u1")]));
    const { result } = mount();
    vi.setSystemTime(T0 + 60_000);
    await comeBack();
    expect(api.getConversationDetail).toHaveBeenCalledTimes(1);
    expect(api.getSidebarConversations).toHaveBeenCalledTimes(1);
    expect(result.current.open?.messages.map((m) => m.id)).toEqual(["u1", "a1"]);
  });

  it("skips a conversation opened a moment ago, unless told the server has more", async () => {
    api.getConversationDetail.mockRejectedValue(new Error("offline"));
    const { result } = mount();
    const before = result.current.open;
    await act(async () => result.current.read(false));
    expect(api.getConversationDetail).not.toHaveBeenCalled();
    await act(async () => result.current.read(true));
    expect(api.getConversationDetail).toHaveBeenCalledTimes(1);
    expect(result.current.open).toBe(before); // a failed read changes nothing
  });

  it("on a new chat or a shared view reads only the sidebar", async () => {
    mount(null);
    vi.setSystemTime(T0 + 60_000);
    await comeBack();
    expect(api.getConversationDetail).not.toHaveBeenCalled();
    expect(api.getSidebarConversations).toHaveBeenCalledTimes(1);
  });
});

describe("a send from a screen that does not know a run is going", () => {
  const makeCtx = (queueInferenceSend: (request: unknown) => Promise<InferenceStartOutcome>) => {
    let messages = [row("u1", null), row("a1", "u1")];
    const ctx = {
      userId: "u1",
      selectedAgent: "agent-1",
      isPrivateMode: false,
      messages,
      attachments: [] as File[],
      agents: [{ id: "agent-1" }],
      currentConversation: conv(messages, { agent: { id: "agent-1" } as never }),
      currentMessage: "and also this",
      pendingCommand: null,
      isSendingMessage: false,
      isConversationStreaming: false,
      queueInferenceSend: vi.fn(queueInferenceSend),
      onMessageQueued: vi.fn(),
      setMessages: vi.fn((update: (prev: MessageOut[]) => MessageOut[]) => {
        messages = update(messages);
      }),
      setCurrentMessage: vi.fn(), getQuote: () => null, setQuote: vi.fn(),
      setPendingCommand: vi.fn(),
      setAttachments: vi.fn(),
      setIsSendingMessage: vi.fn(),
      setCurrentConversation: vi.fn(),
      setConversations: vi.fn(),
      toast: vi.fn(),
      setThinkingState: vi.fn(),
      setShowAiTransition: vi.fn(),
      streamAbortRef: { current: null },
      beginInferenceRun: vi.fn(),
    };
    return { ctx, shown: () => messages.map((m) => m.id) };
  };

  it("is held in the queue: the optimistic bubble goes and nothing fails", async () => {
    const held = [{ id: "q1", content: "and also this" }];
    const { ctx, shown } = makeCtx(async () => ({ queued: true, queuedMessages: held }) as never);
    await createInferenceHandlers(ctx as never).handleSendMessage();
    expect(ctx.onMessageQueued).toHaveBeenCalledWith(held);
    expect(shown()).toEqual(["u1", "a1"]);
    expect(ctx.setShowAiTransition).toHaveBeenLastCalledWith(false);
    expect(ctx.toast).not.toHaveBeenCalled();
    expect(ctx.beginInferenceRun).not.toHaveBeenCalled();
  });

  it("starts as usual when nothing is running", async () => {
    const { ctx } = makeCtx(async () => ({ queued: false, response: startAnswer("a2") }) as never);
    await createInferenceHandlers(ctx as never).handleSendMessage();
    expect(ctx.queueInferenceSend).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "send", parentMessageId: "a1", messagePath: ["u1", "a1"] }),
    );
    expect(ctx.onMessageQueued).not.toHaveBeenCalled();
    // The dot stays until the agent's first sign.
    expect(ctx.setShowAiTransition).toHaveBeenLastCalledWith(true);
  });
});
