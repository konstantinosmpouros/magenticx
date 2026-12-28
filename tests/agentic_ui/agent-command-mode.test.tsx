// @vitest-environment happy-dom
/**
 * The shared agent-command mode (plan 06): `useAgentCommandMode` through its
 * configs (Workflow builder, Research, Deep research) and the composer's
 * combiner — arming, following an answer up in the mode it ran in, leaving, one
 * mode at a time — plus the research turn rules and the commands' start-error
 * copy.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useComposerCommandModes } from "@/features/chat/hooks/useComposerCommandModes";
import { useResearchMode } from "@/features/chat/hooks/useResearchMode";
import { agentCommandFollowUpTarget, agentCommandTurns } from "@/features/chat/lib/agentCommandTurns";
import { messageResearch, messageResearchIn, researchCommandSpec } from "@/features/chat/lib/researchRuns";
import { getInferenceStartErrorCopy } from "@/features/inference";
import { ApiError } from "@/shared/lib/http";
import type { MessageOut } from "@/shared/lib/types";

const msg = (id: string, sender: "user" | "ai", extra: Partial<MessageOut> = {}) =>
  ({ id, sender, content: "", attachments: [], created_at: "2026-12-21T09:00:00Z", ...extra }) as unknown as MessageOut;

const report = (path: string, title = "EU AI Act duties", mode = "research") => [
  { type: "CUSTOM", name: "RESEARCH_PROGRESS", value: { researchId: "r", stage: "writing", documentPath: path, mode } },
  { type: "CUSTOM", name: "RESEARCH_REPORT", value: { researchId: "r", documentPath: path, title } },
];
const RESEARCH_SPEC = researchCommandSpec("research");
const ASKED = msg("u1", "user", { content: "EU AI Act", command: { name: "research" } });
const ANSWERED = msg("a1", "ai", {
  agentId: "research-1", agentName: "Deep research", rawEvents: report("/conversation/output/eu.md"),
} as never);
const DEEP_ASKED = msg("u1", "user", { content: "EU AI Act", command: { name: "deep-research" } });
const DEEP_ANSWERED = msg("a1", "ai", {
  agentId: "research-1", agentName: "Deep research", rawEvents: report("/conversation/output/eu.md", "EU AI Act duties", "deep"),
} as never);
const WF_ASKED = msg("u1", "user", { content: "digest", command: { name: "workflow" } });
const WF_ANSWERED = msg("a1", "ai", {
  agentId: "builder-1",
  agentName: "Workflow builder",
  rawEvents: [
    { type: "CUSTOM", name: "WORKFLOW_BUILD", value: { buildId: "a1", workflowId: "wf_1", stage: "done", progress: 1 } },
  ],
} as never);

const props = (messages: MessageOut[], busy = false, conversationId = "c1") => ({
  userId: "u", conversationId, messages, liveTimeline: null, liveMessageId: null, busy, onStop: null,
});

describe("useResearchMode", () => {
  it("arms /research or /deep-research from the menu, until its message is on screen", () => {
    const deep = renderHook((p) => useResearchMode("deep", p), { initialProps: props([]) });
    expect(deep.result.current.toggle).toMatchObject({ command: "deep-research", on: false, label: "Deep research" });
    act(() => deep.result.current.toggle.toggle());
    expect(deep.result.current.command).toEqual({ name: "deep-research" });
    expect(deep.result.current.composerMode).toMatchObject({ command: "deep-research", agentId: null, label: "Deep research" });
    const hook = renderHook((p) => useResearchMode("research", p), { initialProps: props([]) });
    expect(hook.result.current.toggle).toMatchObject({ command: "research", on: false, label: "Research" });
    act(() => hook.result.current.toggle.toggle());
    expect(hook.result.current.command).toEqual({ name: "research" });
    expect(hook.result.current.composerMode).toMatchObject({ command: "research", agentId: null, label: "Research" });
    hook.rerender(props([msg("temp-u1", "user")], true));
    expect(hook.result.current.command).toBeNull();
    // Arming belongs to its conversation.
    hook.rerender(props([], false, "c2"));
    expect(hook.result.current.command).toBeNull();
  });

  it("follows its answer up on the research agent, and leaving sends to the chat's agent again", () => {
    const hook = renderHook((p) => useResearchMode("research", p), { initialProps: props([ASKED, ANSWERED]) });
    // The chip names the mode, not the agent.
    expect(hook.result.current.target).toMatchObject({
      messageId: "a1", agentId: "research-1", title: "EU AI Act duties", agentName: "Research",
    });
    expect(hook.result.current.composerMode?.placeholder).toBe("Ask for changes to the report...");
    expect(hook.result.current.command).toBeNull();
    act(() => hook.result.current.leave());
    expect(hook.result.current.target).toBeNull();
    // On again from the menu: back to following that answer up.
    act(() => hook.result.current.toggle.toggle());
    expect(hook.result.current.target?.agentId).toBe("research-1");
  });

  it("cannot be switched on while a run goes", () => {
    const hook = renderHook((p) => useResearchMode("research", p), { initialProps: props([msg("u0", "user")], true) });
    expect(hook.result.current.toggle.unavailableReason).toBe("Available when the answer finishes");
  });
});

describe("useComposerCommandModes", () => {
  it("keeps one mode on at a time", () => {
    const hook = renderHook((p) => useComposerCommandModes(p), { initialProps: props([]) });
    expect(hook.result.current.toggles.map((toggle) => toggle.command)).toEqual(["research", "deep-research", "workflow"]);
    act(() => hook.result.current.toggles[2]!.toggle());
    expect(hook.result.current.command).toEqual({ name: "workflow" });
    act(() => hook.result.current.toggles[0]!.toggle());
    expect(hook.result.current.command).toEqual({ name: "research" });
    act(() => hook.result.current.toggles[1]!.toggle());
    expect(hook.result.current.command).toEqual({ name: "deep-research" });
    expect(hook.result.current.toggles.map((toggle) => toggle.on)).toEqual([false, true, false]);
    expect(hook.result.current.composerMode?.command).toBe("deep-research");
  });

  it("arming research leaves a Workflow follow-up, and the follow-up agent goes with it", () => {
    const hook = renderHook((p) => useComposerCommandModes(p), { initialProps: props([WF_ASKED, WF_ANSWERED]) });
    expect(hook.result.current.followUpAgentId).toBe("builder-1");
    act(() => hook.result.current.toggles[0]!.toggle());
    expect(hook.result.current.followUpAgentId).toBeNull();
    expect(hook.result.current.command).toEqual({ name: "research" });
    expect(hook.result.current.toggles.map((toggle) => toggle.on)).toEqual([true, false, false]);
  });

  it("follows a research answer up in the mode it ran in", () => {
    const hook = renderHook((p) => useComposerCommandModes(p), { initialProps: props([ASKED, ANSWERED]) });
    expect(hook.result.current.followUpAgentId).toBe("research-1");
    expect(hook.result.current.composerMode).toMatchObject({ command: "research", label: "Research" });
    expect(hook.result.current.toggles.map((toggle) => toggle.on)).toEqual([true, false, false]);
    const deep = renderHook((p) => useComposerCommandModes(p), { initialProps: props([DEEP_ASKED, DEEP_ANSWERED]) });
    expect(deep.result.current.composerMode).toMatchObject({ command: "deep-research", label: "Deep research" });
    expect(deep.result.current.toggles.map((toggle) => toggle.on)).toEqual([false, true, false]);
    expect(deep.result.current.researchContext.turnOf("a1")).toMatchObject({ followUp: false });
  });
});

describe("research turns", () => {
  it("reads the newest report path, title and mode of an answer, nothing for any other", () => {
    expect(messageResearch(ANSWERED)).toEqual({
      documentPath: "/conversation/output/eu.md", title: "EU AI Act duties", mode: "research",
    });
    expect(messageResearch(DEEP_ANSWERED)?.mode).toBe("deep");
    expect(messageResearchIn("research")(DEEP_ANSWERED)).toBeNull();
    expect(messageResearch(WF_ANSWERED)).toBeNull();
    expect(messageResearch(msg("x", "ai"))).toBeNull();
  });

  it("marks the earlier report updated by a follow-up, and /research again on the same report", () => {
    const reply = msg("u2", "user", { content: "add penalties" });
    const followUp = msg("a2", "ai", { agentId: "research-1", rawEvents: report("/conversation/output/eu.md") } as never);
    const messages = [ASKED, ANSWERED, reply, followUp];
    const cards = messages.map((m) => (m.sender === "user" ? null : messageResearch(m)));
    const turns = agentCommandTurns(messages, cards, null, RESEARCH_SPEC);
    expect(turns.get("a1")).toEqual({ followUp: false, previousTitle: null, supersededBy: "updated" });
    expect(turns.get("a2")).toEqual({ followUp: true, previousTitle: "EU AI Act duties", supersededBy: null });
    expect(agentCommandTurns(messages, cards, "a2", RESEARCH_SPEC).get("a1")?.supersededBy).toBe("updating");
    expect(
      agentCommandFollowUpTarget(messages, cards, { busy: false, leftFor: null }, RESEARCH_SPEC)?.messageId,
    ).toBe("a2");
    // A new /research turn is the command's own turn (card or not), never a follow-up.
    const again = msg("u2", "user", { content: "new topic", command: { name: "research" } });
    const fresh = [ASKED, ANSWERED, again, msg("a2", "ai", { agentId: "research-1" } as never)];
    const freshCards = fresh.map((m) => (m.sender === "user" ? null : messageResearch(m)));
    expect(agentCommandTurns(fresh, freshCards, null, RESEARCH_SPEC).get("a2")).toEqual({
      followUp: false, previousTitle: null, supersededBy: null,
    });
    // Nor is the other mode's command on the same agent, running or done.
    const deeper = msg("u2", "user", { content: "go deeper", command: { name: "deep-research" } });
    const running = [ASKED, ANSWERED, deeper, msg("a2", "ai", { agentId: "research-1" } as never)];
    const runningCards = running.map((m) => (m.sender === "user" ? null : messageResearchIn("research")(m)));
    expect(agentCommandTurns(running, runningCards, null, RESEARCH_SPEC).get("a2")).toBeUndefined();
    expect(agentCommandFollowUpTarget(running.slice(0, 3), runningCards.slice(0, 3), { busy: true, leftFor: null }, RESEARCH_SPEC))
      .toBeNull();
  });
});

describe("before the research starts (no card yet)", () => {
  // `/deep-research hey`: the agent asks what to research, in plain words — no card events.
  const HEY = msg("u1", "user", { content: "hey", command: { name: "deep-research" } });
  const ASKS = msg("a1", "ai", { agentId: "research-1", agentName: "Deep research", content: "What should I research?" } as never);
  const TOPIC = msg("u2", "user", { content: "heat pumps in Athens" });
  const PLAN = msg("a2", "ai", { agentId: "research-1", agentName: "Deep research", content: "Here is a plan…" } as never);

  it("keeps the mode on its answer, with the mode's own placeholder", () => {
    const hook = renderHook((p) => useComposerCommandModes(p), { initialProps: props([HEY, ASKS]) });
    expect(hook.result.current.followUpAgentId).toBe("research-1");
    expect(hook.result.current.composerMode).toMatchObject({
      command: "deep-research", label: "Deep research", placeholder: "Ask a deep research question...",
    });
    expect(hook.result.current.toggles.map((toggle) => toggle.on)).toEqual([false, true, false]);
  });

  it("routes a reply without a card back to the research agent, in the same mode", () => {
    const hook = renderHook((p) => useComposerCommandModes(p), { initialProps: props([HEY, ASKS, TOPIC, PLAN]) });
    expect(hook.result.current.followUpAgentId).toBe("research-1");
    expect(hook.result.current.command).toBeNull();
    expect(hook.result.current.composerMode?.command).toBe("deep-research");
    // The Research mode never claims the Deep research conversation.
    const research = renderHook((p) => useResearchMode("research", p), { initialProps: props([HEY, ASKS, TOPIC, PLAN]) });
    expect(research.result.current.target).toBeNull();
  });

  it("says “changes to the report” only once there is a report", () => {
    const hook = renderHook((p) => useComposerCommandModes(p), { initialProps: props([DEEP_ASKED, DEEP_ANSWERED]) });
    expect(hook.result.current.composerMode?.placeholder).toBe("Ask for changes to the report...");
  });
});

describe("start errors of the agent commands", () => {
  const fallback = { title: "Error", description: "Failed" };

  it("words the research limit with its own count and when to retry", () => {
    const limited = new ApiError("Too many", {
      status: 429,
      detailObject: { code: "build_rate_limited", retryAfter: 600, command: "research", limit: 5 },
    });
    expect(getInferenceStartErrorCopy(limited, fallback)).toEqual({
      title: "Research limit reached",
      description: "You can start up to 5 research runs of this kind an hour. Try again in 10 minutes.",
    });
    const deep = new ApiError("Too many", {
      status: 429,
      detailObject: { code: "build_rate_limited", retryAfter: 600, command: "deep-research", limit: 5 },
    });
    expect(getInferenceStartErrorCopy(deep, fallback).title).toBe("Research limit reached");
  });

  it("keeps the Workflow builder's limit copy when the command is not named", () => {
    const limited = new ApiError("Too many", { status: 429, detailObject: { code: "build_rate_limited", retryAfter: 30 } });
    expect(getInferenceStartErrorCopy(limited, fallback).title).toBe("Workflow build limit reached");
  });

  it("sends a research start without a web search connector to Plugins", () => {
    const missing = new ApiError("No web search", {
      status: 409,
      detailObject: { code: "research_no_web_search", message: "No web search server." },
    });
    expect(getInferenceStartErrorCopy(missing, fallback)).toEqual({
      title: "No web search available",
      description:
        "Research needs a web search connector in Plugins, or a model whose provider offers web search (OpenAI or Anthropic). Set one up, then send again.",
    });
    const deepMissing = new ApiError("No web search", {
      status: 409, detailObject: { code: "deep-research_no_web_search", message: "No web search server." },
    });
    expect(getInferenceStartErrorCopy(deepMissing, fallback).title).toBe("No web search available");
  });
});
