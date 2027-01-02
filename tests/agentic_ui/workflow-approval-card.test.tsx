// @vitest-environment happy-dom
/**
 * The workflow's card from its one approval on: what it says while the user is
 * asked, and what became of their answer.
 *
 * Pinned:
 * - while it waits the whole board is there and the card has nothing but its details;
 * - approved, it is on and says when it runs, and its one action opens it; from
 *   the workflow as it is now, once that was read;
 * - missing something only the user can enter, it says what;
 * - not approved, nothing was saved, and a build that goes on after it is a
 *   build again; no state offers to review, save, publish or discard;
 * - a step the agent tries is lit and named, then says how it went, in a shape
 *   and not only a colour.
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/api", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getWorkflow: vi.fn(),
}));

import { WorkflowBuildCard } from "@/features/chat/components/message_parts/WorkflowBuildCard";
import { WorkflowBuildsContext } from "@/features/chat/lib/workflowBuildContext";
import { buildCardPhase, type BuildRunStatus } from "@/features/chat/lib/workflowBuildView";
import { createTimeline, reduceTimelineEvents } from "@/features/inference/timeline";
import { workflowPath } from "@/features/workflows/lib/routes";
import { getWorkflow } from "@/shared/lib/api";
import type { WorkflowBuildBlock } from "@/shared/lib/types";

const build = (value: Record<string, unknown>) => ({
  type: "CUSTOM",
  name: "WORKFLOW_BUILD",
  value: { buildId: "b1", workflowId: "wf_1", progress: 0.5, ...value },
});
const draft = (approval: string, value: Record<string, unknown> = {}) => ({
  type: "CUSTOM",
  name: "WORKFLOW_DRAFT",
  value: {
    buildId: "b1", workflowId: "wf_1", name: "Ferry price watch", steps: 3, issues: [],
    assumptions: ["Runs at 9:00 in your timezone"], summary: "x", status: "done", approval, needs: [], ...value,
  },
});
const GRAPH = {
  nodes: [
    { id: "a", kind: "trigger.schedule", label: "Every day 9:00" },
    { id: "b", kind: "fetch", label: "Get ferry prices" },
    { id: "c", kind: "condition", label: "Is it cheaper?" },
  ],
  edges: [{ source: "a", target: "b" }, { source: "b", target: "c" }],
};
const BUILT = [
  build({ stage: "planning", log: { ts: 1, text: "Looking at the available steps." } }),
  build({ stage: "building", log: { ts: 2, text: "Added three steps" }, graph: GRAPH }),
  build({ stage: "checking", log: { ts: 3, text: "Checking the draft." } }),
];
const blockOf = (...events: Record<string, unknown>[]) =>
  reduceTimelineEvents(createTimeline(), [...BUILT, ...events]).blocks.find(
    (block) => block.kind === "workflow_build",
  ) as WorkflowBuildBlock;

const Where = () => <p data-testid="where">{useLocation().pathname}</p>;
const view = (block: WorkflowBuildBlock, run: BuildRunStatus, own = true) => {
  const card = <WorkflowBuildCard block={block} run={run} />;
  return (
    <MemoryRouter>
      {own ? (
        <WorkflowBuildsContext.Provider value={{ userId: "u", turnOf: () => null, onStop: vi.fn() }}>{card}</WorkflowBuildsContext.Provider>
      ) : (
        card
      )}
      <Where />
    </MemoryRouter>
  );
};
const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();
const GONE_BUTTONS = /review|save|publish|discard|draft/i;
const noOldActions = () => {
  for (const button of screen.queryAllByRole("button")) expect(button.textContent).not.toMatch(GONE_BUTTONS);
};

beforeEach(() => {
  vi.mocked(getWorkflow).mockReset().mockReturnValue(new Promise(() => {}));
});
afterEach(cleanup);

describe("the phases after the build", () => {
  it("follows the approval, and a build that goes on after a no", () => {
    const no = draft("declined");
    expect(buildCardPhase(blockOf(draft("waiting")), undefined)).toBe("approving");
    expect(buildCardPhase(blockOf(draft("waiting")), "live")).toBe("approving");
    expect(buildCardPhase(blockOf(draft("waiting")), "cancelled")).toBe("stopped");
    expect(buildCardPhase(blockOf(draft("waiting"), draft("approved", { live: true })), "live")).toBe("approved");
    // What is saved stays saved, however the answer ends.
    expect(buildCardPhase(blockOf(draft("approved", { live: true })), "failed")).toBe("approved");
    expect(buildCardPhase(blockOf(no), "completed")).toBe("declined");
    expect(buildCardPhase(blockOf(no), "live")).toBe("building");
    expect(buildCardPhase(blockOf(no, build({ stage: "planning" })), "live")).toBe("building");
    expect(buildCardPhase(blockOf(no, build({ stage: "building" })), "cancelled")).toBe("stopped");
    expect(buildCardPhase(blockOf(draft("not_asked", { status: "stopped" })), "completed")).toBe("unfinished");
  });
});

describe("waiting for the approval", () => {
  it("shows the whole board and has nothing to press but its details", () => {
    render(view(blockOf(draft("waiting")), undefined));
    const card = screen.getByTestId("workflow-build-card");
    expect(within(card).getByTestId("workflow-build-line")).toHaveTextContent("Waiting for your approval");
    expect(within(card).getAllByTestId("workflow-module")).toHaveLength(3);
    expect(within(card).getByTestId("workflow-card-footer")).toHaveTextContent("Nothing runs until you approve it.");
    expect(within(card).getAllByRole("button").map((one) => one.getAttribute("aria-label"))).toEqual(["Details"]);
    expect(card).toHaveAttribute("aria-busy", "false");
  });

  it("says so for a change", () => {
    render(view(blockOf(build({ stage: "checking", existing: true }), draft("waiting", { existing: true })), undefined));
    expect(screen.getByTestId("workflow-build-line")).toHaveTextContent("Waiting for you to approve the changes");
    expect(screen.getByTestId("workflow-card-footer")).toHaveTextContent("It runs as before until you approve the changes.");
  });
});

describe("approved", () => {
  it("is on, says when it runs next, and opens the workflow", async () => {
    render(view(blockOf(draft("approved", { live: true, nextRun: inAnHour() })), "completed"));
    const card = screen.getByTestId("workflow-approved-card");
    expect(within(card).getByText("· 3 steps")).toBeInTheDocument();
    expect(within(card).getByTestId("workflow-outcome-status")).toHaveTextContent(/^On$/);
    expect(within(card).getByText(/^Next run (today|tomorrow) at /)).toBeInTheDocument();
    noOldActions();
    fireEvent.click(within(card).getByRole("button", { name: "1 assumption" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Close details" }));
    // The whole card opens it; Open is only its picture.
    expect(within(card).getByText("Open").closest("[aria-hidden]")).not.toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Open Ferry price watch" }));
    expect(screen.getByTestId("where")).toHaveTextContent(workflowPath("wf_1"));
  });

  it("never says a run that has passed, and says how it starts without a schedule", () => {
    const { unmount } = render(view(blockOf(draft("approved", { live: true, nextRun: "2020-01-01T08:00:00Z" })), "completed"));
    expect(screen.queryByText(/Next run/)).toBeNull();
    unmount();
    const graph = { ...GRAPH, nodes: [{ id: "a", kind: "trigger.manual", label: "Start" }, ...GRAPH.nodes.slice(1)] };
    render(view(blockOf(build({ stage: "checking", graph }), draft("approved", { live: true })), "completed"));
    expect(screen.getByText("Runs when you start it.")).toBeInTheDocument();
  });

  it("reads the workflow as it is now: paused, or finished by the user, or deleted", async () => {
    const now = (over: Record<string, unknown>) =>
      ({ id: "wf_1", origin: "agent", status: "active", liveVersionNo: 1, unpublishedChanges: false, ...over }) as never;
    vi.mocked(getWorkflow).mockResolvedValue(now({ schedule: { status: "paused", nextRunAt: null } }));
    let screenOf = render(view(blockOf(draft("approved", { live: true, nextRun: inAnHour() })), "completed"));
    await waitFor(() => expect(screen.getByTestId("workflow-outcome-status")).toHaveTextContent("Paused"));
    expect(screen.queryByText(/Next run/)).toBeNull();
    screenOf.unmount();

    vi.mocked(getWorkflow).mockResolvedValue(now({ schedule: { status: "active", nextRunAt: inAnHour() } }));
    screenOf = render(view(blockOf(draft("approved", { live: false, needs: ["Sign in to Gmail."] })), "completed"));
    await waitFor(() => expect(screen.getByTestId("workflow-outcome-status")).toHaveTextContent(/^On$/));
    expect(screen.queryByText("Sign in to Gmail.")).toBeNull();
    screenOf.unmount();

    vi.mocked(getWorkflow).mockRejectedValue({ status: 404 });
    render(view(blockOf(draft("approved", { live: true })), "completed"));
    expect(await screen.findByText("This workflow was deleted: “Ferry price watch”.")).toBeInTheDocument();
  });

  it("says what is missing before it is on, and counts what does not fit", () => {
    const needs = ["Sign in to Gmail.", "Enter the key for the ferry site.", "Choose a channel.", "Add a phone number.", "Pick a model."];
    render(view(blockOf(draft("approved", { live: false, needs })), "completed"));
    expect(screen.getByTestId("workflow-outcome-status")).toHaveTextContent("Not on yet");
    expect(screen.getAllByTestId("workflow-need").map((need) => need.textContent)).toEqual(needs.slice(0, 3));
    expect(screen.getByText("And 2 more.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Ferry price watch" })).toBeInTheDocument();
    noOldActions();
  });

  it("has words for a change", () => {
    const { unmount } = render(view(blockOf(draft("approved", { live: true, existing: true })), "completed"));
    expect(screen.getByTestId("workflow-outcome-status")).toHaveTextContent("On, with the changes");
    unmount();
    render(view(blockOf(draft("approved", { live: false, existing: true, needs: ["Sign in to Gmail."] })), "completed"));
    expect(screen.getByTestId("workflow-outcome-status")).toHaveTextContent("Changes not on yet");
  });

  it("has nothing to open in a share", () => {
    render(view(blockOf(draft("approved", { live: true })), "completed", false));
    expect(screen.queryByRole("button", { name: /^Open/ })).toBeNull();
    expect(screen.queryByText("Open")).toBeNull();
    expect(getWorkflow).not.toHaveBeenCalled();
  });
});

describe("nothing came of it", () => {
  it("is one quiet line when it was not approved", () => {
    const { unmount } = render(view(blockOf(draft("declined")), "completed"));
    const card = screen.getByTestId("workflow-unsaved-card");
    expect(within(card).getByTestId("workflow-outcome-status")).toHaveTextContent("Not approved. Nothing was saved.");
    expect(within(card).queryByTestId("workflow-module")).toBeNull();
    expect(within(card).queryAllByRole("button")).toEqual([]);
    unmount();
    render(view(blockOf(draft("declined", { existing: true })), "completed"));
    expect(screen.getByTestId("workflow-outcome-status")).toHaveTextContent("Not approved. The workflow stays as it was.");
  });

  it("is as quiet when it ended before it could be asked, with what is left in the details", async () => {
    const issues = [{ nodeId: "b", message: "No address.", severity: "error" }];
    render(view(blockOf(draft("not_asked", { status: "finished_with_issues", issues })), "completed"));
    expect(screen.getByTestId("workflow-outcome-status")).toHaveTextContent("Not finished. Nothing was saved.");
    expect(screen.queryByTestId("workflow-module")).toBeNull();
    noOldActions();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("No address.");
  });
});

describe("the stages and the light of a tried step", () => {
  const tries = (stepId: string, status: string) => build({ stage: "building", test: { stepId, status }, log: { ts: 9, text: `${stepId} ${status}` } });
  const stageOf = (...events: Record<string, unknown>[]) => blockOf(build({ stage: "building", graph: GRAPH }), ...events).stage;
  const lit = () => screen.getAllByTestId("workflow-module").map((one) => one.getAttribute("data-test"));
  const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));

  it("stays at the check once a step was tried, until steps are really added or changed", () => {
    const tried = [tries("b", "running"), tries("b", "passed")];
    expect(stageOf()).toBe("building");
    expect(stageOf(tries("b", "running"))).toBe("checking");
    expect(stageOf(...tried)).toBe("checking");
    expect(stageOf(...tried, build({ stage: "building", log: { ts: 10, text: "Read the page." } }))).toBe("checking");
    expect(stageOf(...tried, build({ stage: "building", graph: GRAPH }))).toBe("building");
    expect(stageOf(...tried, build({ stage: "building", graph: GRAPH }), tries("c", "running"))).toBe("checking");
    // After a no it starts over.
    expect(stageOf(...tried, draft("waiting"), draft("declined"), build({ stage: "planning" }), build({ stage: "building" }))).toBe("building");
  });

  describe("with the clock", () => {
    beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }));
    afterEach(() => void vi.useRealTimers());

    it("keeps each step lit long enough, one after the other, however short its test", () => {
      const { rerender } = render(view(blockOf(), "live"));
      // Both began and ended before the card was drawn again.
      rerender(view(blockOf(tries("b", "running"), tries("b", "passed"), tries("c", "running"), tries("c", "failed")), "live"));
      expect(lit()).toEqual([null, "running", null]);
      expect(screen.getByText("Testing Get ferry prices…")).toBeInTheDocument();
      pass(390);
      expect(lit()).toEqual([null, "running", null]);
      pass(10);
      expect(lit()).toEqual([null, "passed", "running"]);
      pass(400);
      expect(lit()).toEqual([null, "passed", "failed"]);
    });

    it("lights a long test as long as it goes, and no longer", () => {
      const { rerender } = render(view(blockOf(tries("b", "running")), "live"));
      pass(5_000);
      expect(lit()).toEqual([null, "running", null]);
      rerender(view(blockOf(tries("b", "running"), tries("b", "passed")), "live"));
      pass(0);
      expect(lit()).toEqual([null, "passed", null]);
    });

    it("never makes the approval or the end wait, and replays nothing read later", () => {
      const both = [tries("b", "running"), tries("b", "passed"), tries("c", "running"), tries("c", "passed")];
      const { rerender, unmount } = render(view(blockOf(), "live"));
      rerender(view(blockOf(...both), "live"));
      rerender(view(blockOf(...both, draft("waiting")), "live"));
      expect(lit()).toEqual([null, "passed", "passed"]);
      expect(screen.getByText("Waiting for your approval")).toBeInTheDocument();
      unmount();
      render(view(blockOf(...both), "live"));
      expect(lit()).toEqual([null, "passed", "passed"]);
    });
  });
});

describe("the agent tries a step", () => {
  const test = (status: string) => build({ stage: "building", test: { stepId: "b", status } });
  const step = () => screen.getAllByTestId("workflow-module")[1]!;

  it("names it and lights it, as part of the check, then says how it went, also after a fix", async () => {
    const { rerender } = render(view(blockOf(test("running")), "live"));
    expect(screen.getByTestId("workflow-build-line")).toHaveTextContent("Testing Get ferry prices…");
    expect(step()).toHaveAttribute("data-test", "running");
    const stages = screen.getByRole("progressbar");
    expect(stages.querySelectorAll("svg.lucide-check")).toHaveLength(2);

    rerender(view(blockOf(test("failed")), "live"));
    await waitFor(() => expect(step()).toHaveAttribute("data-test", "failed"));
    expect(within(step()).getByTestId("workflow-step-test").querySelector("svg.lucide-x")).not.toBeNull();
    await waitFor(() => expect(screen.queryByText("Testing Get ferry prices…")).toBeNull());

    rerender(view(blockOf(test("failed"), test("running"), test("passed")), "live"));
    await waitFor(() => expect(step().querySelector('[data-result="passed"] svg.lucide-check')).not.toBeNull());
  });

  it("is said in words in the details", async () => {
    render(view(blockOf(test("passed"), draft("approved", { live: true })), "completed"));
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("Get ferry pricesTest passed");
  });
});
