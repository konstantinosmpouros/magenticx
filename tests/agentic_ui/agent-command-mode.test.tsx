// @vitest-environment happy-dom
/**
 * The shared agent-command mode (plan 06 P0): `useAgentCommandMode` through its
 * two configs (Workflow builder, Deep research) and the composer's combiner —
 * arming, following an answer up, leaving, one mode at a time — plus the
 * research turn rules and the commands' start-error copy.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useComposerCommandModes } from "@/features/chat/hooks/useComposerCommandModes";
import { useDeepResearch } from "@/features/chat/hooks/useDeepResearch";
import { agentCommandFollowUpTarget, agentCommandTurns } from "@/features/chat/lib/agentCommandTurns";
import { messageResearch, RESEARCH_COMMAND_SPEC } from "@/features/chat/lib/researchRuns";
import { getInferenceStartErrorCopy } from "@/features/inference";
import { ApiError } from "@/shared/lib/http";
import type { MessageOut } from "@/shared/lib/types";

const msg = (id: string, sender: "user" | "ai", extra: Partial<MessageOut> = {}) =>
  ({ id, sender, content: "", attachments: [], created_at: "2026-12-21T09:00:00Z", ...extra }) as unknown as MessageOut;

const report = (path: string, title = "EU AI Act duties") => [
  { type: "CUSTOM", name: "RESEARCH_PROGRESS", value: { researchId: "r", stage: "writing", documentPath: path } },
  { type: "CUSTOM", name: "RESEARCH_REPORT", value: { researchId: "r", documentPath: path, title } },
];
const ASKED = msg("u1", "user", { content: "EU AI Act", command: { name: "research" } });
const ANSWERED = msg("a1", "ai", {
  agentId: "research-1", agentName: "Deep research", rawEvents: report("/conversation/output/eu.md"),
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

describe("useDeepResearch", () => {
  it("arms /research from the menu, until its message is on screen", () => {
    const hook = renderHook((p) => useDeepResearch(p), { initialProps: props([]) });
    expect(hook.result.current.toggle).toMatchObject({ command: "research", on: false, label: "Deep research" });
    act(() => hook.result.current.toggle.toggle());
    expect(hook.result.current.command).toEqual({ name: "research" });
    expect(hook.result.current.composerMode).toMatchObject({ command: "research", agentId: null, label: "Deep research" });
    hook.rerender(props([msg("temp-u1", "user")], true));
    expect(hook.result.current.command).toBeNull();
    // Arming belongs to its conversation.
    hook.rerender(props([], false, "c2"));
    expect(hook.result.current.command).toBeNull();
  });

  it("follows its answer up on the research agent, and leaving sends to the chat's agent again", () => {
    const hook = renderHook((p) => useDeepResearch(p), { initialProps: props([ASKED, ANSWERED]) });
    expect(hook.result.current.target).toMatchObject({ messageId: "a1", agentId: "research-1", title: "EU AI Act duties" });
    expect(hook.result.current.composerMode?.placeholder).toBe("Ask for changes to the report...");
    expect(hook.result.current.command).toBeNull();
    act(() => hook.result.current.leave());
    expect(hook.result.current.target).toBeNull();
    // On again from the menu: back to following that answer up.
    act(() => hook.result.current.toggle.toggle());
    expect(hook.result.current.target?.agentId).toBe("research-1");
  });

  it("cannot be switched on while a run goes", () => {
    const hook = renderHook((p) => useDeepResearch(p), { initialProps: props([msg("u0", "user")], true) });
    expect(hook.result.current.toggle.unavailableReason).toBe("Available when the answer finishes");
  });
});

describe("useComposerCommandModes", () => {
  it("keeps one mode on at a time", () => {
    const hook = renderHook((p) => useComposerCommandModes(p), { initialProps: props([]) });
    const [research, workflow] = hook.result.current.toggles;
    expect(research!.command).toBe("research");
    expect(workflow!.command).toBe("workflow");
    act(() => hook.result.current.toggles[1]!.toggle());
    expect(hook.result.current.command).toEqual({ name: "workflow" });
    act(() => hook.result.current.toggles[0]!.toggle());
    expect(hook.result.current.command).toEqual({ name: "research" });
    expect(hook.result.current.toggles.map((toggle) => toggle.on)).toEqual([true, false]);
    expect(hook.result.current.composerMode?.command).toBe("research");
  });

  it("arming research leaves a Workflow follow-up, and the follow-up agent goes with it", () => {
    const hook = renderHook((p) => useComposerCommandModes(p), { initialProps: props([WF_ASKED, WF_ANSWERED]) });
    expect(hook.result.current.followUpAgentId).toBe("builder-1");
    act(() => hook.result.current.toggles[0]!.toggle());
    expect(hook.result.current.followUpAgentId).toBeNull();
    expect(hook.result.current.command).toEqual({ name: "research" });
    expect(hook.result.current.toggles.map((toggle) => toggle.on)).toEqual([true, false]);
  });

  it("follows a research answer up", () => {
    const hook = renderHook((p) => useComposerCommandModes(p), { initialProps: props([ASKED, ANSWERED]) });
    expect(hook.result.current.followUpAgentId).toBe("research-1");
    expect(hook.result.current.composerMode?.command).toBe("research");
  });
});

describe("research turns", () => {
  it("reads the newest report path and title of an answer, nothing for any other", () => {
    expect(messageResearch(ANSWERED)).toEqual({ documentPath: "/conversation/output/eu.md", title: "EU AI Act duties" });
    expect(messageResearch(WF_ANSWERED)).toBeNull();
    expect(messageResearch(msg("x", "ai"))).toBeNull();
  });

  it("marks the earlier report updated by a follow-up, and /research again on the same report", () => {
    const reply = msg("u2", "user", { content: "add penalties" });
    const followUp = msg("a2", "ai", { agentId: "research-1", rawEvents: report("/conversation/output/eu.md") } as never);
    const messages = [ASKED, ANSWERED, reply, followUp];
    const cards = messages.map((m) => (m.sender === "user" ? null : messageResearch(m)));
    const turns = agentCommandTurns(messages, cards, null, RESEARCH_COMMAND_SPEC);
    expect(turns.get("a1")).toEqual({ followUp: false, previousTitle: null, supersededBy: "updated" });
    expect(turns.get("a2")).toEqual({ followUp: true, previousTitle: "EU AI Act duties", supersededBy: null });
    expect(agentCommandTurns(messages, cards, "a2", RESEARCH_COMMAND_SPEC).get("a1")?.supersededBy).toBe("updating");
    expect(
      agentCommandFollowUpTarget(messages, cards, { busy: false, leftFor: null }, RESEARCH_COMMAND_SPEC)?.messageId,
    ).toBe("a2");
    // A new /research turn is not a follow-up.
    const again = msg("u2", "user", { content: "new topic", command: { name: "research" } });
    const fresh = [ASKED, ANSWERED, again, msg("a2", "ai", { agentId: "research-1" } as never)];
    const freshCards = fresh.map((m) => (m.sender === "user" ? null : messageResearch(m)));
    expect(agentCommandTurns(fresh, freshCards, null, RESEARCH_COMMAND_SPEC).get("a2")).toBeUndefined();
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
      title: "Deep research limit reached",
      description: "You can start up to 5 deep research runs an hour. Try again in 10 minutes.",
    });
  });

  it("keeps the Workflow builder's limit copy when the command is not named", () => {
    const limited = new ApiError("Too many", { status: 429, detailObject: { code: "build_rate_limited", retryAfter: 30 } });
    expect(getInferenceStartErrorCopy(limited, fallback).title).toBe("Workflow build limit reached");
  });

  it("sends a research start without a web search server to Plugins", () => {
    const missing = new ApiError("No web search", {
      status: 409,
      detailObject: { code: "research_no_web_search", message: "No web search server." },
    });
    expect(getInferenceStartErrorCopy(missing, fallback)).toEqual({
      title: "Connect a web search server",
      description: "Deep research searches the web through your own web search server. Add one in Plugins, then send again.",
    });
  });
});
