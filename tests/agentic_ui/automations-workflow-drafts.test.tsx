// @vitest-environment happy-dom
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import AutomationsPage from "@/features/automations/components/AutomationsPage";
import { hasUnpublishedChanges, isUnsavedAgentDraft } from "@/features/workflows/lib/drafts";
import type { Agent, Workflow } from "@/shared/lib/types";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { r5Fields } from "./workflowFixture";
import { mockScheduleActions } from "./scheduleFixture";

/**
 * A workflow's draft on the Automations page (plan 50, fix 7).
 *
 * Pinned: a published workflow whose draft moved on shows "Unpublished
 * changes" by its name, a clean or never-published one does not. What a chat
 * is still building is in no list (the backend leaves it out).
 */

const agents = [] as unknown as Agent[];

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

function renderPage(workflows: Workflow[]) {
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
      />
    </SidebarProvider>,
  );
}

afterEach(() => vi.restoreAllMocks());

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
  });
});

describe("the draft helpers", () => {
  it("tell an old answer's unsaved draft, and a workflow edited since it went live", () => {
    const draft = agentDraft();
    const kept = agentDraft({ id: "wf-kept", status: "active" });
    const template = workflow({ id: "wf-tpl", origin: "template", status: "draft", liveVersionNo: null });
    expect(isUnsavedAgentDraft(draft)).toBe(true);
    expect(isUnsavedAgentDraft(kept)).toBe(false);
    expect(isUnsavedAgentDraft(template)).toBe(false); // a template draft is listed as before
    expect(hasUnpublishedChanges(workflow({ unpublishedChanges: true }))).toBe(true);
    expect(hasUnpublishedChanges(workflow({ unpublishedChanges: null }))).toBe(false);
    expect(hasUnpublishedChanges(draft)).toBe(false); // never live: "not live", not "unpublished"
  });
});
