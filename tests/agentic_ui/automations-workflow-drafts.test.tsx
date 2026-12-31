// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import AutomationsPage from "@/features/automations/components/AutomationsPage";
import {
  hasUnpublishedChanges,
  isUnsavedAgentDraft,
  savedWorkflows,
} from "@/features/workflows/lib/drafts";
import type { Agent, Workflow } from "@/shared/lib/types";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { r5Fields } from "./workflowFixture";
import { mockScheduleActions } from "./scheduleFixture";

/**
 * Drafts on the Automations page (plan 50, fix 7).
 *
 * Pinned: an unsaved Workflow builder draft (origin agent, status draft) is
 * listed under "Drafts", above the user's workflows, as a draft row — a
 * "Draft · not live" chip in place of the run strip and status, no quick Run
 * — whose click opens the builder and whose ⋯ offers Open, Open the chat
 * (only when a chat made it) and Delete draft behind a confirm dialog; a
 * published workflow whose draft moved on shows "Unpublished changes" by its
 * name, a clean or never-published one does not; the sidebar's helper leaves
 * the unsaved draft out.
 */

const agents = [] as unknown as Agent[];
const SLOW_UI_MS = 4000;

const workflow = (over: Partial<Workflow> = {}): Workflow => ({
  id: "wf-live",
  name: "Deploy",
  description: "Ships the build",
  spec: null,
  latestVersionNo: 3,
  ...r5Fields(3),
  createdAt: null,
  updatedAt: null,
  lastRun: null,
  ...over,
});

const agentDraft = (over: Partial<Workflow> = {}): Workflow =>
  workflow({
    id: "wf-draft",
    name: "Daily ops digest",
    description: "Posts a digest to #ops",
    latestVersionNo: 0,
    liveVersionNo: null,
    origin: "agent",
    status: "draft",
    sourceConversationId: "conv-7",
    unpublishedChanges: true,
    updatedAt: new Date(Date.now() - 300e3).toISOString(),
    ...over,
  });

function renderPage(workflows: Workflow[], props: Partial<React.ComponentProps<typeof AutomationsPage>> = {}) {
  const handlers = {
    onOpenWorkflow: vi.fn(),
    onOpenWorkflowDraft: vi.fn(),
    onOpenDraftChat: vi.fn(),
    onDeleteWorkflowDraft: vi.fn(async () => {}),
    onDeleteWorkflow: vi.fn(async () => {}),
    onRunWorkflow: vi.fn(async () => {}),
  };
  render(
    <SidebarProvider>
      <AutomationsPage
        items={[]}
        loading={false}
        error={null}
        agents={agents}
        onCreate={vi.fn()}
        actions={mockScheduleActions()}
        onOpenResult={vi.fn()}
        area="workflows"
        workflows={workflows}
        {...handlers}
        {...props}
      />
    </SidebarProvider>,
  );
  return handlers;
}

const draftList = () => screen.getByRole("list", { name: "Drafts" });
const savedList = () => screen.getByRole("list", { name: "Your workflows" });

afterEach(() => vi.restoreAllMocks());

describe("draft rows", () => {
  it("sit under Drafts, above your workflows, with a Draft · not live chip and no Run", () => {
    const handlers = renderPage([workflow(), agentDraft()]);
    expect(screen.getByRole("heading", { name: "Drafts" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Your workflows" })).toBeInTheDocument();
    // Drafts come first in the page.
    expect(draftList().compareDocumentPosition(savedList()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const row = within(draftList()).getByTestId("automation-row");
    expect(row.querySelector("[data-status]")).toHaveAttribute("data-status", "Draft · not live");
    expect(within(row).queryByRole("img", { name: /Last runs/ })).toBeNull();
    expect(within(row).queryByRole("button", { name: /Run/ })).toBeNull();
    expect(within(row).getByTestId("workflow-draft-meta-line")).toHaveTextContent(/Made in a chat · Updated 5 min ago/);
    // The draft is not among your workflows.
    expect(within(savedList()).queryByText("Daily ops digest")).toBeNull();

    fireEvent.click(within(row).getByRole("button", { name: "Daily ops digest" }));
    expect(handlers.onOpenWorkflowDraft).toHaveBeenCalledWith("wf-draft");
    expect(handlers.onOpenWorkflow).not.toHaveBeenCalled();
  });

  it("offer Open, Open the chat and Delete draft; Open the chat opens its conversation", async () => {
    const handlers = renderPage([agentDraft()]);
    fireEvent.keyDown(screen.getByRole("button", { name: "More for Daily ops digest" }), { key: "Enter" });
    const menu = await screen.findByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((entry) => entry.textContent)).toEqual([
      "Open",
      "Open the chat",
      "Delete draft",
    ]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Open the chat" }));
    expect(handlers.onOpenDraftChat).toHaveBeenCalledWith("conv-7");
  });

  it("leave out Open the chat when no chat made the draft", async () => {
    renderPage([agentDraft({ sourceConversationId: null })]);
    fireEvent.keyDown(screen.getByRole("button", { name: "More for Daily ops digest" }), { key: "Enter" });
    const menu = await screen.findByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: "Open the chat" })).toBeNull();
  });

  it("delete a draft only after the confirm dialog", async () => {
    const handlers = renderPage([agentDraft()]);
    fireEvent.keyDown(screen.getByRole("button", { name: "More for Daily ops digest" }), { key: "Enter" });
    fireEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Delete draft" }));
    // The confirm animates in: give it room under the full suite's load.
    const dialog = await screen.findByRole("dialog", {}, { timeout: SLOW_UI_MS });
    expect(dialog).toHaveTextContent("Delete this draft?");
    expect(handlers.onDeleteWorkflowDraft).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete draft" }));
    await waitFor(() => expect(handlers.onDeleteWorkflowDraft).toHaveBeenCalledWith("wf-draft"), {
      timeout: SLOW_UI_MS,
    });
    expect(handlers.onDeleteWorkflow).not.toHaveBeenCalled();
  });

  it("with only drafts, still say there are no workflows yet below them", () => {
    renderPage([agentDraft()]);
    expect(draftList()).toBeInTheDocument();
    expect(screen.getByText("No workflows yet")).toBeInTheDocument();
  });

  it("are searched with the rest", async () => {
    renderPage([workflow(), agentDraft()]);
    fireEvent.click(screen.getByRole("button", { name: "Search workflows" }));
    fireEvent.change(await screen.findByRole("searchbox", { name: "Search workflows" }), {
      target: { value: "deploy" },
    });
    await waitFor(() => expect(screen.queryByRole("list", { name: "Drafts" })).toBeNull());
    expect(within(savedList()).getByText("Deploy")).toBeInTheDocument();
  });
});

describe("unpublished changes", () => {
  it("mark a published workflow whose draft moved on, and no other", () => {
    renderPage([
      workflow({ id: "wf-edited", name: "Edited", unpublishedChanges: true }),
      workflow({ id: "wf-clean", name: "Clean", unpublishedChanges: false }),
      workflow({ id: "wf-new", name: "Never published", liveVersionNo: null, unpublishedChanges: true }),
    ]);
    const rows = screen.getAllByTestId("automation-row");
    const marked = rows.filter((row) => within(row).queryByTestId("workflow-unpublished-marker"));
    expect(marked).toHaveLength(1);
    expect(within(marked[0]).getByRole("button", { name: "Edited" })).toBeInTheDocument();
    expect(within(marked[0]).getByTestId("workflow-unpublished-marker")).toHaveAccessibleName(
      /Unpublished changes\. Edited since v3 went live/,
    );
    // No Drafts group without drafts: the list stands alone, untitled.
    expect(screen.queryByRole("heading", { name: "Drafts" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Your workflows" })).toBeNull();
  });
});

describe("the draft helpers", () => {
  it("draw the line the page, the sidebar and the pickers share", () => {
    const draft = agentDraft();
    const kept = agentDraft({ id: "wf-kept", status: "active" });
    const template = workflow({ id: "wf-tpl", origin: "template", status: "draft", liveVersionNo: null });
    expect(isUnsavedAgentDraft(draft)).toBe(true);
    expect(isUnsavedAgentDraft(kept)).toBe(false);
    expect(isUnsavedAgentDraft(template)).toBe(false); // a template draft is listed as before
    expect(savedWorkflows([draft, kept, template]).map((w) => w.id)).toEqual(["wf-kept", "wf-tpl"]);
    expect(hasUnpublishedChanges(workflow({ unpublishedChanges: true }))).toBe(true);
    expect(hasUnpublishedChanges(workflow({ unpublishedChanges: null }))).toBe(false);
    expect(hasUnpublishedChanges(draft)).toBe(false); // never live: "not live", not "unpublished"
  });
});
