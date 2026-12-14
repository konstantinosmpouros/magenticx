// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import catalogJson from "./fixtures/workflow-catalog.json";
import scheduleKindJson from "./fixtures/workflow-catalog-schedule.json";
import WorkflowStartPage from "@/features/workflows/pages/WorkflowStartPage";
import { SidebarProvider } from "@/shared/ui/sidebar";
import {
  BLANK_PARAM,
  TEMPLATE_PARAM,
  blankWorkflowPath,
  newWorkflowPath,
  workflowNewStart,
  workflowTemplatePath,
} from "@/features/workflows/lib/routes";
import {
  WORKFLOW_TEMPLATES,
  findWorkflowTemplate,
  workflowTemplateSpec,
} from "@/features/workflows/lib/starterTemplates";
import { miniGraph } from "@/shared/lib/workflowMiniGraph";
import { checkSpec } from "@/features/workflows/lib/builder/validate";
import { DESCRIBE_IT_ENABLED } from "@/features/workflows/lib/consts";
import type { WorkflowNodeKindInfo } from "@/shared/lib/types";

/**
 * The new-workflow start page (plan 50 R1, `/workflows/new`).
 *
 * Pinned: Blank, "Build it with the agent" (on since R10 flipped
 * `DESCRIBE_IT_ENABLED`; never without a handler) and every starter template
 * are offered, each choice calls its handler; the route scheme (`?blank=1`,
 * `?template=<id>`) parses both ways; every template is a graph the
 * builder's checks accept apart from the tool the user picks, and its cron
 * schedule is read in the user's zone.
 */

const catalog = [
  ...(catalogJson as unknown as WorkflowNodeKindInfo[]),
  scheduleKindJson as unknown as WorkflowNodeKindInfo,
];

const renderPage = (props: Partial<Parameters<typeof WorkflowStartPage>[0]> = {}) => {
  const handlers = { onBack: vi.fn(), onBlank: vi.fn(), onTemplate: vi.fn(), ...props };
  render(
    <SidebarProvider>
      <WorkflowStartPage {...handlers} />
    </SidebarProvider>,
  );
  return handlers;
};

describe("the start page", () => {
  it("offers Blank, Describe it and every template", () => {
    const h = renderPage({ onDescribe: vi.fn() });
    expect(DESCRIBE_IT_ENABLED).toBe(true);
    expect(screen.getByRole("heading", { name: "New workflow" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Blank workflow/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Build it with the agent/ }));
    expect(h.onDescribe).toHaveBeenCalledTimes(1);
    const cards = screen.getAllByTestId("workflow-template");
    expect(cards).toHaveLength(WORKFLOW_TEMPLATES.length);
    for (const template of WORKFLOW_TEMPLATES) {
      expect(screen.getByRole("button", { name: new RegExp(template.name) })).toBeInTheDocument();
    }
    // Each card draws its template's steps in miniature.
    expect(within(cards[0]!).getByTestId("template-mini-graph")).toBeInTheDocument();
  });

  it("hides Describe it without a handler", () => {
    renderPage();
    expect(screen.queryByRole("button", { name: /Build it with the agent/ })).toBeNull();
  });

  it("hides Describe it when switched off", () => {
    renderPage({ showDescribe: false, onDescribe: vi.fn() });
    expect(screen.queryByRole("button", { name: /Build it with the agent/ })).toBeNull();
  });

  it("calls Blank, a template and Back", () => {
    const h = renderPage();
    fireEvent.click(screen.getByRole("button", { name: /Blank workflow/ }));
    expect(h.onBlank).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /Watch a page for changes/ }));
    expect(h.onTemplate).toHaveBeenCalledWith("watch");
    fireEvent.click(screen.getByRole("button", { name: "Automations" }));
    expect(h.onBack).toHaveBeenCalledTimes(1);
  });
});

describe("the /workflows/new routes", () => {
  it("builds and reads the start, blank and template links", () => {
    expect(newWorkflowPath()).toBe("/workflows/new");
    expect(blankWorkflowPath()).toBe("/workflows/new?blank=1");
    expect(workflowTemplatePath("watch")).toBe("/workflows/new?template=watch");
    const read = (query: string) => workflowNewStart(new URLSearchParams(query));
    expect(read("")).toEqual({ kind: "start" });
    expect(read(`${BLANK_PARAM}=1`)).toEqual({ kind: "blank" });
    expect(read(`${BLANK_PARAM}=0`)).toEqual({ kind: "start" });
    expect(read(`${TEMPLATE_PARAM}=watch`)).toEqual({ kind: "template", templateId: "watch" });
    // A template wins over blank; an empty id is no template.
    expect(read(`${BLANK_PARAM}=1&${TEMPLATE_PARAM}=post`)).toEqual({ kind: "template", templateId: "post" });
    expect(read(`${TEMPLATE_PARAM}=`)).toEqual({ kind: "start" });
    expect(findWorkflowTemplate("nope")).toBeNull();
  });
});

describe("the starter templates", () => {
  it.each(WORKFLOW_TEMPLATES.map((template) => [template.id, template] as const))(
    "%s passes the builder's checks but for the tool the user picks",
    (_id, template) => {
      const issues = checkSpec(workflowTemplateSpec(template, "Europe/Athens"), catalog);
      const left = issues.filter((issue) => issue.message !== "Pick a tool.");
      expect(left).toEqual([]);
      const tools = template.spec.nodes.filter((node) => node.kind === "tool").length;
      expect(issues).toHaveLength(tools);
    },
  );

  it("is laid out (no two steps on one spot) and reads cron in the user's zone", () => {
    for (const template of WORKFLOW_TEMPLATES) {
      const spots = new Set(template.spec.nodes.map((node) => `${node.position.x},${node.position.y}`));
      expect(spots.size).toBe(template.spec.nodes.length);
    }
    const digest = workflowTemplateSpec(findWorkflowTemplate("digest")!, "Europe/Athens");
    expect(digest.nodes[0]!.config).toMatchObject({ schedule_kind: "cron", timezone: "Europe/Athens" });
    // A fresh copy: the template itself is untouched.
    expect(findWorkflowTemplate("digest")!.spec.nodes[0]!.config.timezone).toBeNull();
  });

  it("draws a template's graph by longest path, branches side by side", () => {
    const graph = miniGraph(findWorkflowTemplate("watch")!.spec);
    const at = (id: string) => graph.tiles.find((tile) => tile.id === id)!;
    expect(at("start").column).toBe(0);
    expect(at("changed").column).toBe(2);
    // The two branches of "Changed?" share a column, one above the other.
    expect(at("summary").column).toBe(at("unchanged").column);
    expect(at("summary").y).not.toBe(at("unchanged").y);
    expect(at("report").x).toBe(1);
  });
});
