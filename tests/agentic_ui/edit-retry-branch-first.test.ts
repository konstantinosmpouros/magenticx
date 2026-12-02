// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

import { createMessageEditHandlers, createRetryHandlers } from "@/features/inference";
import type {
  ConversationDetail,
  InferenceStartRequest,
  InferenceStartResponse,
  MessageOut,
} from "@/shared/lib/types";

/**
 * An edit or a retry moves the chat onto its new branch BEFORE the reply-wait
 * orb shows: the old branch's later messages must already be off screen when
 * the pet appears (it used to sit under the old answers for the whole /start
 * round-trip). A start that fails takes the new branch back out.
 */

const msg = (over: Partial<MessageOut>): MessageOut => ({
  id: "x",
  sender: "user",
  created_at: new Date(0),
  updated_at: new Date(0),
  attachments: [],
  ...over,
});

const prompt = msg({ id: "u1", content: "hello" });
const answer = msg({ id: "r1", sender: "ai", parentMessageId: "u1", agentId: "a1", content: "hi" });
const followUp = msg({ id: "u2", parentMessageId: "r1", content: "more" });

/** A tiny store standing in for the workspace: the handlers' setters apply to it. */
function makeHarness(start: () => Promise<InferenceStartResponse>) {
  const state = {
    messages: [prompt, answer, followUp] as MessageOut[],
    selections: {} as Record<string, number>,
  };
  const seenWhenOrbShowed: { messages: MessageOut[]; selections: Record<string, number> }[] = [];
  const conversation = {
    id: "c1",
    agent: { id: "a1", name: "First" },
    messages: state.messages,
  } as unknown as ConversationDetail;
  const ctx = {
    userId: "user",
    currentConversation: conversation,
    setConversationMessages: (updater: (prev: MessageOut[]) => MessageOut[]) => {
      state.messages = updater(state.messages);
    },
    setCurrentConversation: vi.fn(),
    setConversations: vi.fn(),
    toast: vi.fn(),
    setThinkingState: vi.fn(),
    setShowAiTransition: vi.fn((visible: boolean) => {
      if (visible) {
        seenWhenOrbShowed.push({ messages: [...state.messages], selections: { ...state.selections } });
      }
    }),
    streamAbortRef: { current: null as AbortController | null },
    rootBranchKey: "root",
    setBranchSelections: (
      next:
        | Record<string, number>
        | ((prev: Record<string, number>) => Record<string, number>),
    ) => {
      state.selections = typeof next === "function" ? next(state.selections) : next;
    },
    setIsSendingMessage: vi.fn(),
    persistUIState: vi.fn(),
    beginInferenceRun: vi.fn(async (_request: InferenceStartRequest) => start()),
    pickerAgentId: null,
    effort: null,
  };
  return { ctx, state, seenWhenOrbShowed };
}

const started = async () => ({ runId: "run" }) as unknown as InferenceStartResponse;
const refused = async (): Promise<InferenceStartResponse> => {
  throw new Error("start failed");
};

describe("an edit", () => {
  it("shows the edited prompt as the selected new branch before the orb", async () => {
    const { ctx, seenWhenOrbShowed } = makeHarness(started);
    await createMessageEditHandlers(ctx).handleSubmitMessageEdit({
      targetMessageId: "u1",
      newContent: "hello again",
    });
    expect(seenWhenOrbShowed).toHaveLength(1);
    const { messages, selections } = seenWhenOrbShowed[0];
    const roots = messages.filter((m) => (m.parentMessageId ?? null) === null);
    // The edit is the newest root sibling, and the selection already points at it.
    expect(roots).toHaveLength(2);
    expect(roots[1]).toMatchObject({ sender: "user", content: "hello again" });
    expect(roots[1].id.startsWith("temp-")).toBe(true);
    expect(selections.root).toBe(1);
  });

  it("takes the new branch back out when the start fails", async () => {
    const { ctx, state } = makeHarness(refused);
    await expect(
      createMessageEditHandlers(ctx).handleSubmitMessageEdit({
        targetMessageId: "u1",
        newContent: "hello again",
      }),
    ).rejects.toThrow("start failed");
    expect(state.messages.map((m) => m.id)).toEqual(["u1", "r1", "u2"]);
    expect(state.selections).toEqual({});
  });
});

describe("a retry", () => {
  it("replaces the old answer with an empty placeholder branch before the orb", async () => {
    const { ctx, seenWhenOrbShowed } = makeHarness(started);
    await createRetryHandlers(ctx).handleRetryAiMessage(answer);
    expect(seenWhenOrbShowed).toHaveLength(1);
    const { messages, selections } = seenWhenOrbShowed[0];
    const replies = messages.filter((m) => m.parentMessageId === "u1");
    expect(replies).toHaveLength(2);
    expect(replies[1]).toMatchObject({ sender: "ai" });
    expect(replies[1].content).toBeUndefined();
    expect(replies[1].id.startsWith("temp-")).toBe(true);
    expect(selections.u1).toBe(1);
  });

  it("restores the previous branch when the start fails", async () => {
    const { ctx, state } = makeHarness(refused);
    state.selections = { u1: 0 };
    await createRetryHandlers(ctx).handleRetryAiMessage(answer);
    expect(state.messages.map((m) => m.id)).toEqual(["u1", "r1", "u2"]);
    expect(state.selections).toEqual({ u1: 0 });
  });
});
