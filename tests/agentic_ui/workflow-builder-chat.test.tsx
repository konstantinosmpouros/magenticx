// @vitest-environment happy-dom
import { fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Workflows built in the chat (plan 50 R10, UI), by the conversation's own agent.
 *
 * Pinned:
 * - the reducer: one card per build, its stage / progress / every log line /
 *   the last graph, a malformed event dropped, the draft turning it into the
 *   tile, a follow-up's new build a card of its own; replayed the same;
 * - the card's view rules: phase from the draft and the run, the last log
 *   lines, issue counts; a vague request that was asked about and answered
 *   in chat is never a failure (waiting on the questions, then answered);
 * - the conversation rules: a later build of the same workflow turns the
 *   earlier card `updating` then `updated`, whichever answer, agent or card of
 *   the same answer it is in; another workflow's card stays as it was;
 * - the slash command, an ordinary prompt one, and the send shapes: `/workflow
 *   <text>`, `/workflow` alone;
 * - the start errors (400 for an agent that can't answer);
 * - the card / tile: one bordered surface (graph strip, body, footer) in
 *   every state; building, the tile's name / steps / status badge / issues /
 *   assumptions, Open draft + Discard in the footer, Discard (asks first),
 *   "Updating…", "Saved" once saved (no footer, actions in ⋯), the card's
 *   width within 360-600px, stopped, waiting for the answers (beside the ask-user
 *   questions), answered in chat (a neutral line), a real failure;
 * - a changed saved workflow (`existing`): its details show the draft's
 *   changes against the live version; Publish and Discard changes (asks
 *   first) send the revision that was read; a newer change (409) is read
 *   again, never published or thrown away; then "Published" / "Changes
 *   discarded", quietly;
 * - the builder's "Draft from chat" banner: Save / Discard / Back to chat.
 */
vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  discardAgentWorkflow: vi.fn(async () => undefined),
  getWorkflow: vi.fn(async () => ({ origin: "agent", status: "draft" })),
  publishWorkflow: vi.fn(),
  discardWorkflowChanges: vi.fn(),
}));

import { discardAgentWorkflow, discardWorkflowChanges, getWorkflow, publishWorkflow } from "@/shared/lib/api";
import { createTimeline, finalizeTimeline, reduceTimelineEvents } from "@/features/inference/timeline";
import { createInferenceHandlers, getInferenceStartErrorCopy } from "@/features/inference";
import { SlashCommandListSchema } from "@/shared/lib/schemas";
import { findCommand, offeredCommands, takesText } from "@/features/chat/lib/slashCommands";
import {
  buildCardPhase,
  cardStatusLabel,
  issuesLabel,
  recentLog,
} from "@/features/chat/lib/workflowBuildView";
import { messageBuilds, workflowBuildTurns } from "@/features/chat/lib/workflowBuilds";
import { useWorkflowBuildTurns } from "@/features/chat/hooks/useWorkflowBuildTurns";
import { WorkflowBuildsContext, type WorkflowBuildsContextValue } from "@/features/chat/lib/workflowBuildContext";
import { WorkflowBuildCard } from "@/features/chat/components/message_parts/WorkflowBuildCard";
import { BuilderBanners } from "@/features/workflows/components/builder/builder_parts/BuilderBanners";
import { workflowFromChatPath, workflowPath } from "@/features/workflows/lib/routes";
import { composeDraftOf, composeDraftState, WORKFLOW_COMPOSE_DRAFT } from "@/features/chat/lib/composeDraft";
import { ApiError } from "@/shared/lib/http";
import type { InferenceStartResponse, MessageOut, RunTimeline, WorkflowBuildBlock } from "@/shared/lib/types";

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
const build = (value: Record<string, unknown>) => ({ type: "CUSTOM", name: "WORKFLOW_BUILD", value });
const draftEvent = (value: Record<string, unknown>) => ({ type: "CUSTOM", name: "WORKFLOW_DRAFT", value });
const text = (delta: string) => ({ type: "TEXT_MESSAGE_CHUNK", delta });

const G1 = { nodes: [{ id: "start", kind: "trigger.schedule", label: "Every day 9:00" }], edges: [] };
const G3 = {
  nodes: [
    { id: "start", kind: "trigger.schedule", label: "Every day 9:00" },
    { id: "search", kind: "tool", label: "Search" },
    { id: "post", kind: "tool", label: "Post" },
  ],
  edges: [
    { source: "start", target: "search" },
    { source: "search", target: "post", branch: null },
  ],
};
const DRAFT = {
  buildId: "b1",
  workflowId: "wf_1",
  name: "Daily ops digest",
  steps: 3,
  issues: [],
  assumptions: ["Runs at 09:00 in your timezone", "Posts to #ops"],
  summary: "Searches and posts every morning.",
  status: "done",
};

const FIRST_BUILD = [
  build({ buildId: "b1", stage: "asking", progress: 0.1, log: { ts: 1, text: "Asked 2 questions" } }),
  build({ buildId: "b1", stage: "planning", progress: 0.2, log: { ts: 2, text: "Planned 3 steps" } }),
  build({ buildId: "b1", workflowId: "wf_1", stage: "building", progress: 0.4, log: { ts: 3, text: "Added Schedule" }, graph: G1 }),
  build({ buildId: "b1", workflowId: "wf_1", stage: "building", progress: 0.6, log: { ts: 4, text: "Added Search, Post" }, graph: G3 }),
  build({ buildId: "b1", workflowId: "wf_1", stage: "checking", progress: 0.9, log: { ts: 5, text: "No issues" } }),
];

const lastBuildBlock = (timeline: RunTimeline) =>
  timeline.blocks.filter((block): block is WorkflowBuildBlock => block.kind === "workflow_build").at(-1);
const blockOf = (events: Record<string, unknown>[]) =>
  lastBuildBlock(reduceTimelineEvents(createTimeline(), events))!;

// `/workflow can you build workflows?`: the builder asks (the harness makes
// sure), the run pauses on the questions; after the answers it replied in
// chat without building — `done` with no draft (the agents service's settle).
const ASKED = [
  text("Yes, I can build workflows."),
  build({ buildId: "v1", stage: "asking", progress: 0.1, log: { ts: 1, text: "Asking you a few questions." } }),
  {
    type: "CUSTOM",
    name: "HITL_INTERRUPT",
    value: {
      thread_id: "t-v1",
      interrupt: {
        id: "int-v1",
        value: {
          type: "ask_user",
          questions: [
            { id: "q1", question: "What should the workflow do, and with what data or sources?", options: [], multiple: false },
            { id: "q2", question: "How should it start?", options: ["When I start it by hand", "On a schedule"], multiple: false },
            { id: "q3", question: "Where should the result go?", options: ["Keep it as the run's result"], multiple: false },
          ],
        },
      },
    },
  },
];
const ANSWERED = [
  ...ASKED,
  build({ buildId: "v1", stage: "planning", progress: 0.15, log: { ts: 2, text: "Got your answers." } }),
  build({ buildId: "v1", stage: "done", progress: 1, log: { ts: 3, text: "No workflow built yet · answered in chat." } }),
];

describe("the reducer", () => {
  it("folds a build into ONE card: last stage and progress, every log line, the last graph", () => {
    const state = reduceTimelineEvents(createTimeline(), [text("On it."), ...FIRST_BUILD]);
    const cards = state.blocks.filter((b) => b.kind === "workflow_build") as WorkflowBuildBlock[];
    expect(cards).toHaveLength(1);
    const [card] = cards;
    expect(card).toMatchObject({ buildId: "b1", workflowId: "wf_1", stage: "checking", progress: 0.9, draft: null });
    expect(card!.log.map((l) => [l.text, l.stage])).toEqual([
      ["Asked 2 questions", "asking"],
      ["Planned 3 steps", "planning"],
      ["Added Schedule", "building"],
      ["Added Search, Post", "building"],
      ["No issues", "checking"],
    ]);
    // The graph grew; an event without one keeps the last seen.
    expect(card!.graph?.nodes.map((n) => n.id)).toEqual(["start", "search", "post"]);
    expect(card!.graph?.edges).toEqual([
      { source: "start", target: "search" },
      { source: "search", target: "post" },
    ]);
    // The text before it stays above it, at its log position.
    expect(state.blocks[0]!.kind).toBe("content");
  });

  it("grows the graph event by event (each frame its own fold, like the live stream)", () => {
    let state = createTimeline();
    const sizes: number[] = [];
    for (const event of FIRST_BUILD) {
      state = reduceTimelineEvents(state, [event]);
      sizes.push(lastBuildBlock(state)!.graph?.nodes.length ?? 0);
    }
    expect(sizes).toEqual([0, 0, 1, 3, 3]);
  });

  it("turns the card into its tile when the draft comes, and drops a malformed event", () => {
    const card = blockOf([
      ...FIRST_BUILD,
      build({ buildId: "", stage: "building", progress: 2 }),
      draftEvent({ buildId: "b1", workflowId: "wf_1" }),
      draftEvent({ ...DRAFT, issues: [{ nodeId: "post", message: "Pick a channel.", severity: "error" }, { message: "Asks no one", severity: "warning" }] }),
    ]);
    expect(card.stage).toBe("done");
    expect(card.progress).toBe(1);
    expect(card.draft).toMatchObject({ name: "Daily ops digest", steps: 3, status: "done" });
    expect(card.draft!.issues).toEqual([
      { nodeId: "post", message: "Pick a channel.", severity: "error" },
      { message: "Asks no one", severity: "warning" },
    ]);
  });

  it("opens a new card for a follow-up's build, and replays a stored answer the same", () => {
    const state = reduceTimelineEvents(createTimeline(), [
      ...FIRST_BUILD,
      draftEvent(DRAFT),
      build({ buildId: "b2", workflowId: "wf_1", stage: "building", progress: 0.5, log: { ts: 9, text: "Changed the schedule" } }),
    ]);
    expect(state.blocks.filter((b) => b.kind === "workflow_build")).toHaveLength(2);
    const stored = { id: "a1", sender: "ai", rawEvents: [...FIRST_BUILD, draftEvent(DRAFT)] } as unknown as MessageOut;
    expect(messageBuilds(stored)).toMatchObject([{ buildId: "b1", draft: { name: "Daily ops digest" } }]);
  });
});

// ---------------------------------------------------------------------------
// The card's rules
// ---------------------------------------------------------------------------
describe("the card's view rules", () => {
  it("is the card while the run goes, the tile with a draft, stopped or failed without one", () => {
    const running = blockOf(FIRST_BUILD);
    const done = blockOf([...FIRST_BUILD, draftEvent(DRAFT)]);
    const failed = blockOf([...FIRST_BUILD, build({ buildId: "b1", stage: "failed", progress: 0.9 })]);
    expect(buildCardPhase(running, "live")).toBe("building");
    expect(buildCardPhase(done, "completed")).toBe("tile");
    expect(buildCardPhase(done, "live")).toBe("tile");
    expect(buildCardPhase(running, "cancelled")).toBe("stopped");
    expect(buildCardPhase(running, "failed")).toBe("failed");
    expect(buildCardPhase(failed, "live")).toBe("failed");
  });

  it("waits on its questions, then reads answered — never failed — when it built nothing", () => {
    const asked = reduceTimelineEvents(createTimeline(), ASKED);
    const waiting = lastBuildBlock(asked)!;
    expect(waiting).toMatchObject({ stage: "asking", draft: null });
    // The questions are the chat's ask-user takeover: a pending interrupt beside the card.
    expect(asked.interrupts.map((item) => [item.id, item.status])).toEqual([["int-v1", "pending"]]);
    expect(buildCardPhase(waiting, undefined)).toBe("waiting"); // the run is paused
    expect(buildCardPhase(waiting, "live")).toBe("waiting");
    const answered = blockOf(ANSWERED);
    expect(answered).toMatchObject({ stage: "done", draft: null });
    for (const run of ["live", "completed", undefined] as const) {
      expect(buildCardPhase(answered, run)).toBe("answered");
    }
    // A finished run with nothing built and no failure is an answer, too.
    expect(buildCardPhase(blockOf(FIRST_BUILD.slice(0, 2)), "completed")).toBe("answered");
    expect(buildCardPhase(waiting, "completed")).toBe("answered");
    // Failed stays for real errors: a `failed` stage, or the run failing.
    expect(buildCardPhase(answered, "failed")).toBe("failed");
    expect(buildCardPhase(waiting, "cancelled")).toBe("stopped");
  });

  it("shows the last three log lines, the newest pulsing while it runs", () => {
    const card = blockOf(FIRST_BUILD);
    const live = recentLog(card, true);
    expect(live.map((l) => l.text)).toEqual(["Added Schedule", "Added Search, Post", "No issues"]);
    expect(live.map((l) => l.finished)).toEqual([true, true, false]);
    expect(recentLog(card, false).every((l) => l.finished)).toBe(true);
    expect(issuesLabel(0)).toBeNull();
    expect(issuesLabel(1)).toBe("1 issue to fix");
    expect(issuesLabel(3)).toBe("3 issues to fix");
  });

  it("names every status the card's badge can show", () => {
    expect(cardStatusLabel("building")).toBe("Building…");
    expect(cardStatusLabel("updating")).toBe("Updating…");
    expect(cardStatusLabel("waiting")).toBe("Waiting for your answers");
    expect(cardStatusLabel("ready")).toBe("Ready to review");
    expect(cardStatusLabel("issues", 2)).toBe("2 issues to fix");
    expect(cardStatusLabel("failed")).toBe("Failed");
    expect(cardStatusLabel("stopped")).toBe("Stopped");
  });
});

// ---------------------------------------------------------------------------
// The conversation: which card of a workflow is the newest
// ---------------------------------------------------------------------------
const msg = (id: string, sender: "user" | "ai", extra: Partial<MessageOut> = {}) =>
  ({ id, sender, content: "", attachments: [], created_at: "2026-12-14T09:00:00Z", ...extra }) as unknown as MessageOut;

describe("the conversation rules", () => {
  const draftOf = (buildId: string, workflowId: string, name = "Daily ops digest") =>
    blockOf([draftEvent({ ...DRAFT, buildId, workflowId, name })]);
  const building = (buildId: string, workflowId?: string) =>
    blockOf([build({ buildId, workflowId, stage: "building", progress: 0.5 })]);
  const answer = (...builds: WorkflowBuildBlock[]) => ({ live: false, builds });
  const live = (...builds: WorkflowBuildBlock[]) => ({ live: true, builds });

  it("marks the earlier card `updating` while a later build changes its workflow, then `updated`", () => {
    const first = answer(draftOf("b1", "wf_1"));
    const running = workflowBuildTurns([first, live(building("b2", "wf_1"))]);
    expect(running.get("b1")).toEqual({ followUp: false, previousDraftName: null, supersededBy: "updating" });
    expect(running.get("b2")).toEqual({ followUp: true, previousDraftName: "Daily ops digest", supersededBy: null });
    // Its draft is in: the new card is the current one, though the answer goes on.
    expect(workflowBuildTurns([first, live(draftOf("b2", "wf_1"))]).get("b1")?.supersededBy).toBe("updated");
    // One that ended before a draft changed nothing.
    expect(workflowBuildTurns([first, answer(building("b2", "wf_1"))]).get("b1")?.supersededBy).toBeNull();
  });

  it("keeps the earlier card until the user approves the change", () => {
    const asked = (approval: string) =>
      blockOf([draftEvent({ ...DRAFT, buildId: "b2", workflowId: "wf_1", approval, live: false, nextRun: null, needs: [] })]);
    const first = answer(draftOf("b1", "wf_1"));
    const standing = (approval: string) => workflowBuildTurns([first, live(asked(approval))]).get("b1")?.supersededBy;
    expect(standing("waiting")).toBe("updating");
    expect(standing("approved")).toBe("updated");
    expect(standing("declined")).toBeNull();
    expect(standing("not_asked")).toBeNull();
    // A change after a refused one is a change of the card that stayed.
    const turns = workflowBuildTurns([first, answer(asked("declined")), answer(draftOf("b3", "wf_1"))]);
    expect(turns.get("b1")?.supersededBy).toBe("updated");
  });

  it("reads the approval, what it needs and each tested step from the events", () => {
    const block = blockOf([
      build({ buildId: "b9", stage: "checking", progress: 0.8, test: { stepId: "get", status: "running" } }),
      build({ buildId: "b9", stage: "checking", progress: 0.8, test: { stepId: "get", status: "passed" } }),
      build({ buildId: "b9", stage: "checking", progress: 0.8, test: { stepId: "send", status: "failed" } }),
      draftEvent({ ...DRAFT, buildId: "b9", approval: "approved", live: true, nextRun: "2027-01-04T06:00:00Z", needs: ["Turn on Gmail."] }),
    ]);
    expect(block.tests).toEqual({ get: "passed", send: "failed" });
    expect(block.draft).toMatchObject({ approval: "approved", live: true, nextRun: "2027-01-04T06:00:00Z", needs: ["Turn on Gmail."] });
    expect(draftOf("b8", "wf_1").draft?.approval).toBeUndefined();
  });

  it("counts per workflow, not per answer", () => {
    // Two workflows in one answer, then a change of the first alone.
    const turns = workflowBuildTurns([
      answer(draftOf("a1", "wf_1", "Digest"), draftOf("a1:2", "wf_2", "Report")),
      answer(),
      answer(draftOf("a3", "wf_1", "Digest")),
    ]);
    expect(turns.get("a1")?.supersededBy).toBe("updated");
    expect(turns.get("a1:2")).toEqual({ followUp: false, previousDraftName: null, supersededBy: null });
    expect(turns.get("a3")).toEqual({ followUp: true, previousDraftName: "Digest", supersededBy: null });
    // The same workflow twice in one answer: the second card is the current one.
    const twice = workflowBuildTurns([answer(draftOf("a1", "wf_1"), draftOf("a1:2", "wf_1"))]);
    expect([twice.get("a1")?.supersededBy, twice.get("a1:2")?.supersededBy]).toEqual(["updated", null]);
  });

  it("leaves the earlier card alone when a build ends in words, or names no workflow yet", () => {
    const spoke = blockOf([build({ buildId: "b2", workflowId: "wf_1", stage: "done", progress: 1 })]);
    expect(workflowBuildTurns([answer(draftOf("b1", "wf_1")), answer(spoke)]).get("b1")?.supersededBy).toBeNull();
    const fresh = workflowBuildTurns([answer(draftOf("b1", "wf_1")), live(building("b2"))]);
    expect(fresh.get("b1")?.supersededBy).toBeNull();
    expect(fresh.get("b2")?.followUp).toBe(false);
  });

  it("reads a stored conversation of the old builder with the live answer on top", () => {
    const messages = [
      msg("u1", "user", { command: { name: "workflow" } }),
      msg("a1", "ai", { agentId: "builder-1", rawEvents: [...FIRST_BUILD, draftEvent(DRAFT)] } as never),
      msg("u2", "user", { content: "also post to #ops" }),
      msg("a2", "ai", { agentId: "omni" }),
    ];
    const timeline = reduceTimelineEvents(createTimeline(), [
      build({ buildId: "a2", workflowId: "wf_1", stage: "building", progress: 0.5 }),
    ]);
    const args = { userId: "u", messages, liveTimeline: timeline, liveMessageId: "a2", busy: true, onStop: null };
    const hook = renderHook((p) => useWorkflowBuildTurns(p), { initialProps: args });
    expect(hook.result.current.turnOf("b1")?.supersededBy).toBe("updating");
    expect(hook.result.current.turnOf("a2")?.previousDraftName).toBe("Daily ops digest");
    expect(hook.result.current.turnOf("nobody")).toBeNull();
    const before = hook.result.current;
    // A token of text changes no turn: the cards are not drawn again.
    hook.rerender({ ...args, liveTimeline: reduceTimelineEvents(timeline, [text("Working on it.")]) });
    expect(hook.result.current).toBe(before);
    hook.rerender({ ...args, busy: false });
    expect(hook.result.current.turnOf("b1")?.supersededBy).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The slash command and the send shapes
// ---------------------------------------------------------------------------
const WORKFLOW_ROW = {
  name: "workflow",
  kind: "prompt",
  description: "Build a workflow from a description",
  argumentHint: "[what the workflow should do]",
  readOnly: false,
  source: "builtin",
  available: true,
  unavailableReason: null,
};

describe("the /workflow command", () => {
  it("lives in the text like any other prompt command", () => {
    const [command] = SlashCommandListSchema.parse({ commands: [WORKFLOW_ROW] });
    expect(command).toMatchObject({ name: "workflow", kind: "prompt", agent: null });
    expect(offeredCommands([command!])).toHaveLength(1);
    expect(takesText(command!)).toBe(true);
    expect(findCommand("/workflow a daily digest of #ops", [command!])?.command.name).toBe("workflow");
    expect(findCommand("/workflow", [command!])?.command.name).toBe("workflow");
  });

  const startResponse = { runId: "r1" } as unknown as InferenceStartResponse;
  const conversation = {
    id: "c1",
    agent: { id: "omni", name: "Omni" },
    messages: [msg("u1", "user"), msg("a1", "ai", { agentId: "builder-1" })],
  };
  const makeCtx = (overrides: Record<string, unknown> = {}) => ({
    userId: "u", selectedAgent: "omni", isPrivateMode: false,
    messages: conversation.messages, attachments: [] as File[], agents: [{ id: "omni", name: "Omni" }],
    currentConversation: conversation,
    currentMessage: "/workflow a daily digest of #ops", pendingCommand: { name: "workflow" }, isSendingMessage: false,
    setMessages: vi.fn(), setCurrentMessage: vi.fn(), getQuote: () => null, setQuote: vi.fn(), setPendingCommand: vi.fn(), setAttachments: vi.fn(),
    setIsSendingMessage: vi.fn(), setCurrentConversation: vi.fn(), setConversations: vi.fn(), toast: vi.fn(),
    setThinkingState: vi.fn(), setShowAiTransition: vi.fn(), streamAbortRef: { current: null },
    beginInferenceRun: vi.fn(async () => startResponse), stopActiveInferenceRun: vi.fn(), persistUIState: vi.fn(),
    ...overrides,
  });
  const sent = (ctx: ReturnType<typeof makeCtx>) => (ctx.beginInferenceRun.mock.calls[0] as unknown[])[0] as Record<string, any>;

  it("sends /workflow <text> on the conversation's agent, the command beside the text", async () => {
    const ctx = makeCtx();
    await createInferenceHandlers(ctx as never).handleSendMessage();
    expect(sent(ctx)).toMatchObject({
      mode: "send",
      agentId: "omni",
      parentMessageId: "a1",
      message: { content: "a daily digest of #ops", command: { name: "workflow" } },
    });
  });

  it("sends /workflow alone (From this chat) with no text", async () => {
    const ctx = makeCtx({ currentMessage: "/workflow " });
    await createInferenceHandlers(ctx as never).handleSendMessage();
    expect(sent(ctx).message).toMatchObject({ content: undefined, command: { name: "workflow" } });
  });

  it("starts a new chat (Describe it) on the user's agent", async () => {
    const ctx = makeCtx({ messages: [], currentConversation: null });
    await createInferenceHandlers(ctx as never).handleSendMessage();
    expect(sent(ctx)).toMatchObject({ mode: "new", agentId: "omni", message: { command: { name: "workflow" } } });
  });

  it("sends a reply under an old builder's answer to the conversation's agent", async () => {
    const ctx = makeCtx({ currentMessage: "also post to #ops", pendingCommand: null });
    await createInferenceHandlers(ctx as never).handleSendMessage();
    expect(sent(ctx)).toMatchObject({ mode: "send", agentId: "omni", parentMessageId: "a1" });
    expect(sent(ctx).message.command).toBeUndefined();
  });

  it("says when an agent can't answer, and the run limit", () => {
    const fallback = { title: "Error", description: "Failed" };
    const wrongAgent = new ApiError("Unknown or inactive agent.", { status: 400, detail: "Unknown or inactive agent." });
    expect(getInferenceStartErrorCopy(wrongAgent, fallback)).toEqual({
      title: "This agent can't answer here",
      description: "Choose another agent and send again.",
    });
    const plain429 = new ApiError("slow down", { status: 429 });
    expect(getInferenceStartErrorCopy(plain429, fallback).title).toBe("Agent run limit reached");
  });

  it("carries the Describe it draft in the route state only", () => {
    expect(composeDraftOf(composeDraftState(WORKFLOW_COMPOSE_DRAFT))).toBe("/workflow ");
    expect(composeDraftOf(null)).toBeNull();
    expect(composeDraftOf({ composeDraft: 3 })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The card and the tile
// ---------------------------------------------------------------------------
function Where() {
  const location = useLocation();
  return <p data-testid="where">{location.pathname + location.search}</p>;
}

const renderCard = (
  block: WorkflowBuildBlock,
  run: "live" | "completed" | "cancelled" | "failed",
  context: Partial<WorkflowBuildsContextValue> = {},
) => {
  const value: WorkflowBuildsContextValue = { userId: "u", turnOf: () => null, onStop: vi.fn(), ...context };
  render(
    <MemoryRouter initialEntries={["/c/c1"]}>
      <WorkflowBuildsContext.Provider value={value}>
        <Routes>
          <Route path="*" element={<><WorkflowBuildCard block={block} run={run} /><Where /></>} />
        </Routes>
      </WorkflowBuildsContext.Provider>
    </MemoryRouter>,
  );
  return value;
};

describe("the build card", () => {
  beforeEach(() => vi.mocked(discardAgentWorkflow).mockClear());

  it("shows the stage, the progress, the graph and the log while building, with Stop", () => {
    const ctx = renderCard(blockOf(FIRST_BUILD), "live");
    const card = screen.getByTestId("workflow-build-card");
    expect(within(card).getByTestId("workflow-build-status")).toHaveTextContent("Building…");
    expect(within(card).getByTestId("workflow-build-stage")).toHaveTextContent("Workflow draft · Checking it");
    expect(within(card).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "90");
    // One surface: the graph strip on top, Open details in the footer.
    expect(within(within(card).getByTestId("workflow-card-header")).getByTestId("workflow-build-graph")).toBeInTheDocument();
    expect(within(within(card).getByTestId("workflow-card-footer")).getByRole("button", { name: "Open details" })).toBeInTheDocument();
    expect(within(card).getByText("No issues")).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("button", { name: "Stop building" }));
    expect(ctx.onStop).toHaveBeenCalledTimes(1);
  });

  it("says Updating for a follow-up's build", () => {
    renderCard(blockOf(FIRST_BUILD), "live", {
      turnOf: () => ({ followUp: true, previousDraftName: "Daily ops digest", supersededBy: null }),
    });
    expect(screen.getByTestId("workflow-build-status")).toHaveTextContent("Updating…");
    expect(screen.getByTestId("workflow-build-stage")).toHaveTextContent("Workflow draft · Checking it");
    expect(screen.getByText("Daily ops digest")).toBeInTheDocument();
  });

  it("becomes the tile: name, steps, issues, assumptions, Open draft", () => {
    renderCard(
      blockOf([...FIRST_BUILD, draftEvent({ ...DRAFT, issues: [{ message: "Pick a channel.", severity: "error" }, { message: "x", severity: "error" }] })]),
      "completed",
    );
    const tile = screen.getByTestId("workflow-draft-tile");
    expect(tile.tagName).toBe("SECTION");
    // Header strip, then the body, then the footer: all inside the one surface.
    expect(within(within(tile).getByTestId("workflow-card-header")).getByTestId("workflow-draft-graph")).toBeInTheDocument();
    expect(within(tile).getByRole("heading", { name: "Daily ops digest" })).toBeInTheDocument();
    expect(within(tile).getByText("Workflow draft · 3 steps")).toBeInTheDocument();
    const badge = within(tile).getByTestId("workflow-draft-issues");
    expect(badge).toHaveTextContent("2 issues to fix");
    expect(badge).toHaveAttribute("data-status", "issues");
    // The badge sits on the caption's line.
    expect(badge.parentElement).toBe(within(tile).getByText("Workflow draft · 3 steps").parentElement);
    expect(within(tile).getByText("Runs at 09:00 in your timezone")).toBeInTheDocument();
    const footer = within(tile).getByTestId("workflow-card-footer");
    expect(within(footer).getByRole("button", { name: "Discard" })).toBeInTheDocument();
    expect(within(footer).getByText("Nothing runs until you save it.")).toBeInTheDocument();
    fireEvent.click(within(footer).getByRole("button", { name: "Open draft" }));
    expect(screen.getByTestId("where")).toHaveTextContent(workflowFromChatPath("wf_1"));
  });

  it("says Ready to review with no issues, and Discard asks first", async () => {
    renderCard(blockOf([...FIRST_BUILD, draftEvent(DRAFT)]), "completed");
    expect(screen.getByTestId("workflow-draft-status")).toHaveAttribute("data-status", "ready");
    expect(screen.getByText("Ready to review")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Draft actions" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(discardAgentWorkflow).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(discardAgentWorkflow).toHaveBeenCalledWith("u", "wf_1"));
    expect(await screen.findByTestId("workflow-draft-gone")).toHaveTextContent("Discarded “Daily ops digest”.");
  });

  it("says Saved once the draft was saved: no footer, its actions in the ⋯ menu", async () => {
    vi.mocked(getWorkflow).mockResolvedValueOnce({ origin: "agent", status: "active" } as never);
    renderCard(blockOf([...FIRST_BUILD, draftEvent({ ...DRAFT, workflowId: "wf_saved" })]), "completed");
    await waitFor(() => expect(screen.getByTestId("workflow-draft-tile")).toHaveAttribute("data-state", "saved"));
    expect(screen.getByTestId("workflow-draft-status")).toHaveTextContent("Saved");
    expect(screen.queryByTestId("workflow-card-footer")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open draft" })).toBeNull();
    expect(screen.queryByText("Nothing runs until you save it.")).toBeNull();
    expect(screen.getByRole("button", { name: "Workflow actions" })).toBeInTheDocument();
  });

  it("says a changed saved workflow runs nothing until published: Open workflow, never Discard", async () => {
    vi.mocked(getWorkflow).mockResolvedValueOnce({ origin: "user", status: "active" } as never);
    renderCard(
      blockOf([...FIRST_BUILD, draftEvent({ ...DRAFT, workflowId: "wf_saved", existing: true })]),
      "completed",
    );
    await waitFor(() => expect(screen.getByTestId("workflow-draft-tile")).toHaveAttribute("data-state", "saved"));
    const tile = screen.getByTestId("workflow-draft-tile");
    expect(within(tile).getByText("Workflow · 3 steps")).toBeInTheDocument();
    expect(screen.getByTestId("workflow-draft-status")).toHaveAttribute("data-status", "ready");
    const footer = within(tile).getByTestId("workflow-card-footer");
    expect(within(footer).getByText("Nothing runs until you publish it.")).toBeInTheDocument();
    expect(within(footer).queryByRole("button", { name: "Discard" })).toBeNull();
    expect(screen.queryByText("Nothing runs until you save it.")).toBeNull();
    fireEvent.click(within(footer).getByRole("button", { name: "Open workflow" }));
    expect(screen.getByTestId("where").textContent).toBe(workflowPath("wf_saved"));
  });

  describe("a changed saved workflow", () => {
    const spec = (name: string, steps: string[]) => ({
      version: 1,
      name,
      description: "",
      inputs: [],
      nodes: steps.map((id, i) => ({ id, kind: i ? "tool" : "trigger.manual", label: id, config: {}, position: { x: i * 200, y: 0 } })),
      edges: steps.slice(1).map((id, i) => ({ id: `e${i}`, source: steps[i], target: id, branch: null })),
    });
    const LIVE = spec("Daily ops digest", ["start", "search"]);
    const EDITED = spec("Daily ops digest", ["start", "search", "post"]);
    const saved = (over: Record<string, unknown> = {}) =>
      ({
        id: "wf_saved", name: "Daily ops digest", origin: "user", status: "active", spec: LIVE, draft: EDITED,
        draftRev: 7, liveVersionNo: 3, latestVersionNo: 3, unpublishedChanges: true, ...over,
      }) as never;
    const renderSaved = () =>
      renderCard(blockOf([...FIRST_BUILD, draftEvent({ ...DRAFT, workflowId: "wf_saved", existing: true })]), "completed");

    beforeEach(() => {
      vi.mocked(publishWorkflow).mockReset();
      vi.mocked(discardWorkflowChanges).mockReset();
      vi.mocked(getWorkflow).mockReset();
    });

    it("offers Publish, Open workflow and Discard changes, and shows the changes in its details", async () => {
      vi.mocked(getWorkflow).mockResolvedValue(saved());
      renderSaved();
      const publish = await screen.findByTestId("workflow-draft-publish");
      const footer = within(screen.getByTestId("workflow-draft-tile")).getByTestId("workflow-card-footer");
      expect(publish).toHaveTextContent("Publish");
      expect(within(footer).getByRole("button", { name: "Open workflow" })).toBeInTheDocument();
      expect(within(footer).getByRole("button", { name: "Discard changes" })).toBeInTheDocument();
      expect(within(footer).queryByRole("button", { name: "Discard" })).toBeNull();
      expect(within(footer).getByText("Nothing runs until you publish it.")).toBeInTheDocument();

      fireEvent.keyDown(screen.getByRole("button", { name: "Workflow actions" }), { key: "Enter" });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Build details" }));
      const sheet = await screen.findByRole("dialog");
      const changes = within(sheet).getByTestId("workflow-draft-changes");
      expect(changes).toHaveTextContent("2 changes since version 3");
      expect(changes).toHaveTextContent("Connected");
      expect(changes).toHaveTextContent("Added step");
      expect(within(changes).getByText("post")).toBeInTheDocument();
    });

    it("publishes exactly the draft it read, then reads Published", async () => {
      vi.mocked(getWorkflow).mockResolvedValue(saved());
      vi.mocked(publishWorkflow).mockResolvedValue(saved({ spec: EDITED, liveVersionNo: 4, latestVersionNo: 4, unpublishedChanges: false }));
      renderSaved();
      fireEvent.click(await screen.findByTestId("workflow-draft-publish"));
      await waitFor(() => expect(publishWorkflow).toHaveBeenCalledWith("u", "wf_saved", 7));
      await waitFor(() => expect(screen.getByTestId("workflow-draft-status")).toHaveAttribute("data-status", "published"));
      expect(screen.getByTestId("workflow-draft-status")).toHaveTextContent("Published");
      expect(screen.queryByTestId("workflow-card-footer")).toBeNull();
    });

    it("never publishes a newer change unseen: a 409 reads the workflow again", async () => {
      vi.mocked(getWorkflow).mockResolvedValue(saved());
      vi.mocked(publishWorkflow).mockRejectedValue(
        new ApiError("changed", { status: 409, detailObject: { code: "stale_draft", message: "changed", draftRev: 8 } }),
      );
      renderSaved();
      fireEvent.click(await screen.findByTestId("workflow-draft-publish"));
      await waitFor(() => expect(getWorkflow).toHaveBeenCalledTimes(2));
      expect(publishWorkflow).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("workflow-draft-publish")).toBeInTheDocument();
    });

    it("asks before Discard changes, sends the revision it read, then reads Changes discarded", async () => {
      vi.mocked(getWorkflow).mockResolvedValue(saved());
      vi.mocked(discardWorkflowChanges).mockResolvedValue(saved({ draft: LIVE, draftRev: 8, unpublishedChanges: false }));
      renderSaved();
      fireEvent.click(await screen.findByTestId("workflow-draft-discard-changes"));
      expect(discardWorkflowChanges).not.toHaveBeenCalled();
      const dialog = await screen.findByRole("alertdialog").catch(() => screen.findByRole("dialog"));
      expect(dialog).toHaveTextContent("goes back to version 3");
      fireEvent.click(within(dialog).getByRole("button", { name: "Discard changes" }));
      await waitFor(() => expect(discardWorkflowChanges).toHaveBeenCalledWith("u", "wf_saved", 7));
      await waitFor(() => expect(screen.getByTestId("workflow-draft-status")).toHaveAttribute("data-status", "reverted"));
      expect(discardAgentWorkflow).not.toHaveBeenCalled();
    });

    it("never offers Discard changes for a saved workflow that was never published", async () => {
      vi.mocked(getWorkflow).mockResolvedValue(saved({ spec: null, liveVersionNo: null, latestVersionNo: 0 }));
      renderSaved();
      expect(await screen.findByTestId("workflow-draft-publish")).toBeInTheDocument();
      expect(screen.queryByTestId("workflow-draft-discard-changes")).toBeNull();
    });

    it("is quiet when nothing is left to publish", async () => {
      vi.mocked(getWorkflow).mockResolvedValue(saved({ draft: LIVE, unpublishedChanges: false }));
      renderSaved();
      await waitFor(() => expect(screen.getByTestId("workflow-draft-status")).toHaveAttribute("data-status", "published"));
      expect(screen.queryByTestId("workflow-card-footer")).toBeNull();
      expect(screen.getByRole("button", { name: "Workflow actions" })).toBeInTheDocument();
    });
  });

  it("says publish, not save, while it changes a saved workflow", () => {
    renderCard(blockOf([...FIRST_BUILD, build({ buildId: "b1", workflowId: "wf_1", stage: "building", progress: 0.7, existing: true })]), "live");
    expect(screen.getByText("Nothing runs until you publish it.")).toBeInTheDocument();
    expect(screen.queryByText("Nothing runs until you review and save it.")).toBeNull();
  });

  it("sizes the card to its graph, within 360-600px", () => {
    const wide = {
      nodes: Array.from({ length: 14 }, (_, i) => ({ id: `n${i}`, kind: i ? "tool" : "trigger.schedule", label: `${i}` })),
      edges: Array.from({ length: 13 }, (_, i) => ({ source: `n${i}`, target: `n${i + 1}` })),
    };
    renderCard(blockOf([...FIRST_BUILD, build({ buildId: "b1", stage: "checking", progress: 0.9, graph: wide }), draftEvent({ ...DRAFT, workflowId: "wf_wide" })]), "completed");
    const width = parseInt(screen.getByTestId("workflow-draft-tile").style.getPropertyValue("--wf-card-w"), 10);
    expect(width).toBe(600);
  });

  it("shows Updating… on the tile a follow-up is changing, then steps back", () => {
    const done = blockOf([...FIRST_BUILD, draftEvent({ ...DRAFT, workflowId: "wf_2", buildId: "b1" })]);
    renderCard(done, "completed", {
      turnOf: () => ({ followUp: false, previousDraftName: null, supersededBy: "updating" }),
    });
    expect(screen.getByTestId("workflow-draft-tile")).toHaveAttribute("data-state", "updating");
    expect(screen.getByTestId("workflow-draft-status")).toHaveAttribute("data-status", "updating");
    expect(screen.getByText("Updating…")).toBeInTheDocument();
    // Nothing can be discarded while a follow-up changes it.
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Draft actions" })).toBeNull();
  });

  it("steps back to one line once a follow-up below replaced it", () => {
    renderCard(blockOf([...FIRST_BUILD, draftEvent({ ...DRAFT, workflowId: "wf_3" })]), "completed", {
      turnOf: () => ({ followUp: false, previousDraftName: null, supersededBy: "updated" }),
    });
    expect(screen.getByTestId("workflow-draft-superseded")).toHaveTextContent("updated below");
  });

  it("says stopped when the user stopped it before a draft", () => {
    renderCard(blockOf(FIRST_BUILD), "cancelled");
    const card = screen.getByTestId("workflow-build-ended");
    expect(card).toHaveAttribute("data-phase", "stopped");
    expect(within(card).getByText("Stopped")).toBeInTheDocument();
    expect(within(card).getByText("Workflow draft · 3 steps")).toBeInTheDocument();
    expect(screen.getByText("Stopped. The draft keeps what was built so far.")).toBeInTheDocument();
    const footer = within(card).getByTestId("workflow-card-footer");
    expect(within(footer).getByRole("button", { name: "Open draft" })).toBeInTheDocument();
    expect(within(footer).getByRole("button", { name: "Details" })).toBeInTheDocument();
  });

  it("waits calmly for the answers while the questions are asked", () => {
    renderCard(blockOf(ASKED), "live");
    const card = screen.getByTestId("workflow-build-card");
    expect(card).toHaveAttribute("data-waiting", "true");
    expect(card).toHaveAttribute("aria-busy", "false");
    expect(within(card).getByTestId("workflow-build-status")).toHaveTextContent("Waiting for your answers");
    expect(within(card).getByTestId("workflow-build-status")).toHaveAttribute("data-status", "waiting");
    expect(card.innerHTML).not.toContain("animate-spin");
    expect(screen.queryByText(/failed/i)).toBeNull();
  });

  it("draws nothing when it answered in chat without building", () => {
    renderCard(blockOf(ANSWERED), "completed");
    expect(screen.queryByText(/No workflow built yet/i)).toBeNull();
    expect(screen.queryByTestId("workflow-build-answered")).toBeNull();
    expect(screen.queryByTestId("workflow-build-ended")).toBeNull();
    expect(screen.queryByTestId("workflow-build-card")).toBeNull();
    expect(screen.queryByText(/failed/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
  });

  it("still says failed for a real error", () => {
    renderCard(blockOf([...FIRST_BUILD.slice(0, 2), build({ buildId: "b1", stage: "failed", progress: 1 })]), "completed");
    const card = screen.getByTestId("workflow-build-ended");
    expect(card).toHaveAttribute("data-phase", "failed");
    expect(within(card).getByText("Failed")).toBeInTheDocument();
    expect(screen.getByText("The build failed. Nothing was built.")).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Open draft" })).toBeNull();
    expect(within(card).getByRole("button", { name: "Details" })).toBeInTheDocument();
  });

  it("replays from a finalized timeline (reload) as the tile", () => {
    const events = [...FIRST_BUILD, draftEvent({ ...DRAFT, workflowId: "wf_4" })];
    const timeline = finalizeTimeline(reduceTimelineEvents(createTimeline(), events), "completed");
    renderCard(lastBuildBlock(timeline)!, "completed");
    expect(screen.getByTestId("workflow-draft-tile")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// The builder's banner
// ---------------------------------------------------------------------------
describe("the Draft from chat banner", () => {
  const renderBanner = (chatDraft: Parameters<typeof BuilderBanners>[0]["chatDraft"]) =>
    render(
      <BuilderBanners
        chatDraft={chatDraft}
        draftNotice="banners.fromTemplate"
        onDismissDraftNotice={vi.fn()}
        preview={null}
        mobile={false}
        restoring={null}
        onRestorePreview={vi.fn()}
        onOpenHistory={vi.fn()}
        onClosePreview={vi.fn()}
      />,
    );

  it("offers Save, Discard and Back to chat (and hides the template banner)", () => {
    const chatDraft = { saving: false, onSave: vi.fn(), onDiscard: vi.fn(), onBackToChat: vi.fn() };
    renderBanner(chatDraft);
    const banner = screen.getByTestId("workflow-chat-draft-banner");
    expect(banner).toHaveTextContent("Draft from chat");
    expect(screen.queryByTestId("workflow-draft-banner")).toBeNull();
    fireEvent.click(within(banner).getByRole("button", { name: "Save" }));
    fireEvent.click(within(banner).getByRole("button", { name: "Discard" }));
    fireEvent.click(within(banner).getByRole("button", { name: "Back to chat" }));
    expect(chatDraft.onSave).toHaveBeenCalledTimes(1);
    expect(chatDraft.onDiscard).toHaveBeenCalledTimes(1);
    expect(chatDraft.onBackToChat).toHaveBeenCalledTimes(1);
  });

  it("has no Back to chat when not opened from the chat, and none of it once saved", () => {
    renderBanner({ saving: true, onSave: vi.fn(), onDiscard: vi.fn(), onBackToChat: null });
    const banner = screen.getByTestId("workflow-chat-draft-banner");
    expect(within(banner).queryByRole("button", { name: "Back to chat" })).toBeNull();
    expect(within(banner).getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("shows nothing for a saved draft", () => {
    renderBanner(null);
    expect(screen.queryByTestId("workflow-chat-draft-banner")).toBeNull();
    expect(screen.getByTestId("workflow-draft-banner")).toBeInTheDocument();
  });
});
