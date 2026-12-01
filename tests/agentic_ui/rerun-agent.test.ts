// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

import { createMessageEditHandlers, createRetryHandlers, rerunAgent } from "@/features/inference";
import type {
  AgentEffortChoice,
  ConversationDetail,
  InferenceStartRequest,
  InferenceStartResponse,
  MessageOut,
} from "@/shared/lib/types";

/**
 * Retry and edit run on the header picker's agent, like a send. The start
 * request names that agent (none picked → no `agentId`, and the bridge keeps
 * the original answer's). A retry handed to another agent also carries the
 * effort a send to that agent would use; an edit carries it on its message.
 */

const msg = (over: Partial<MessageOut>): MessageOut => ({
  id: "x",
  sender: "user",
  created_at: new Date(0),
  updated_at: new Date(0),
  attachments: [],
  ...over,
});

const prompt = msg({ id: "u1", content: "hello", effort: "low" });
const answer = msg({ id: "r1", sender: "ai", parentMessageId: "u1", agentId: "a1", content: "hi" });

const conversation = {
  id: "c1",
  agent: { id: "a1", name: "First" },
  messages: [prompt, answer],
} as unknown as ConversationDetail;

const startResponse = { runId: "run" } as unknown as InferenceStartResponse;

const makeCtx = (pickerAgentId: string | null, effort: AgentEffortChoice | null) => ({
  userId: "user",
  currentConversation: conversation,
  setConversationMessages: vi.fn(),
  setCurrentConversation: vi.fn(),
  setConversations: vi.fn(),
  toast: vi.fn(),
  setThinkingState: vi.fn(),
  setShowAiTransition: vi.fn(),
  streamAbortRef: { current: null as AbortController | null },
  rootBranchKey: "root",
  setBranchSelections: vi.fn(),
  setIsSendingMessage: vi.fn(),
  persistUIState: vi.fn(),
  beginInferenceRun: vi.fn(async (_request: InferenceStartRequest) => startResponse),
  pickerAgentId,
  effort,
});

describe("rerunAgent", () => {
  it("runs on the picked agent and says when it is another one", () => {
    expect(rerunAgent("a2", "a1")).toEqual({ agentId: "a2", changed: true });
    expect(rerunAgent("a1", "a1")).toEqual({ agentId: "a1", changed: false });
  });

  it("keeps the original agent when none is picked", () => {
    expect(rerunAgent(null, "a1")).toEqual({ agentId: "a1", changed: false });
    expect(rerunAgent(undefined, null)).toEqual({ agentId: null, changed: false });
  });
});

describe("a retry's start request", () => {
  it("names the picked agent and carries its effort when the agent changes", async () => {
    const ctx = makeCtx("a2", { agentId: "a2", level: "high" });
    await createRetryHandlers(ctx).handleRetryAiMessage(answer);
    const request = ctx.beginInferenceRun.mock.calls[0][0];
    expect(request).toMatchObject({ mode: "retry", agentId: "a2", targetMessageId: "r1", effort: "high" });
  });

  it("sends no effort on the same agent: the bridge keeps the answer's", async () => {
    const ctx = makeCtx("a1", { agentId: "a1", level: "high" });
    await createRetryHandlers(ctx).handleRetryAiMessage(answer);
    const request = ctx.beginInferenceRun.mock.calls[0][0];
    expect(request.agentId).toBe("a1");
    expect("effort" in request).toBe(false);
  });

  it("sends no effort when the new agent takes none", async () => {
    const ctx = makeCtx("a2", { agentId: "a2", level: null });
    await createRetryHandlers(ctx).handleRetryAiMessage(answer);
    const request = ctx.beginInferenceRun.mock.calls[0][0];
    expect(request.agentId).toBe("a2");
    expect("effort" in request).toBe(false);
  });

  it("names no agent when none is picked", async () => {
    const ctx = makeCtx(null, { agentId: "a1", level: "high" });
    await createRetryHandlers(ctx).handleRetryAiMessage(answer);
    const request = ctx.beginInferenceRun.mock.calls[0][0];
    expect("agentId" in request).toBe(false);
    expect("effort" in request).toBe(false);
  });
});

describe("an edit's start request", () => {
  const edit = (ctx: ReturnType<typeof makeCtx>) =>
    createMessageEditHandlers(ctx).handleSubmitMessageEdit({
      targetMessageId: "u1",
      newContent: "hello again",
    });

  it("names the picked agent and carries the pick's effort on the message", async () => {
    const ctx = makeCtx("a2", { agentId: "a2", level: "high" });
    await edit(ctx);
    const request = ctx.beginInferenceRun.mock.calls[0][0];
    expect(request.mode).toBe("edit");
    expect(request.agentId).toBe("a2");
    expect(request.message?.effort).toBe("high");
  });

  it("with no agent picked names none and keeps the original's effort", async () => {
    const ctx = makeCtx(null, { agentId: "a9", level: "high" });
    await edit(ctx);
    const request = ctx.beginInferenceRun.mock.calls[0][0];
    expect("agentId" in request).toBe(false);
    expect(request.message?.effort).toBe("low");
  });
});
