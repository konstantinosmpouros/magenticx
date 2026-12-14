// @vitest-environment happy-dom
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import catalogJson from "./fixtures/workflow-catalog.json";
import { templateText, typeTemplate } from "./templateField";
import { StepWizard } from "@/features/workflows/components/builder/builder_parts/step_wizard_parts/StepWizard";
import { TooltipProvider } from "@/shared/ui/tooltip";
import {
  stepWizardSteps,
  stepsWithIssues,
  wizardStepOfIssue,
  workflowOrder,
} from "@/features/workflows/lib/builder/wizardSteps";
import { WorkflowCatalogSchema } from "@/shared/lib/schemas";
import type {
  WorkflowBuilderIssue,
  WorkflowNodeDef,
  WorkflowNodeKindInfo,
  WorkflowSpec,
} from "@/shared/lib/types";
import { stepTestFixture } from "./workflowFixture";

const catalog = WorkflowCatalogSchema.parse(catalogJson) as WorkflowNodeKindInfo[];
const info = (kind: string) => catalog.find((entry) => entry.kind === kind) ?? null;

const step = (id: string, kind: string, x = 0, config: Record<string, unknown> = {}): WorkflowNodeDef => ({
  id,
  kind,
  label: null,
  config,
  position: { x, y: 0 },
});

const issue = (nodeId: string, field: string): WorkflowBuilderIssue => ({
  id: `${nodeId}:${field}`,
  nodeId,
  field,
  message: `${field} is wrong`,
  severity: "error",
  source: "client",
});

/** A step's wizard over a one-step spec; config edits land in the spec and re-render. */
function Harness({ initial, issues = [], onClose = vi.fn() }: {
  initial: WorkflowNodeDef;
  issues?: WorkflowBuilderIssue[];
  onClose?: () => void;
}) {
  const [current, setCurrent] = React.useState(initial);
  const spec: WorkflowSpec = { version: 1, name: "W", description: "", inputs: [], nodes: [current], edges: [] };
  return (
    <StepWizard
      node={current}
      info={info(current.kind)}
      spec={spec}
      catalog={catalog}
      issues={issues}
      compact={false}
      start={null}
      nav={null}
      onClose={onClose}
      onRename={vi.fn()}
      onLabel={vi.fn()}
      onConfig={(config) => setCurrent((node) => ({ ...node, config }))}
      onSettings={vi.fn()}
      onKind={vi.fn()}
      test={stepTestFixture()}
    />
  );
}

function renderWizard(props: React.ComponentProps<typeof Harness>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <Harness {...props} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const stepper = () =>
  screen.getAllByRole("button", { name: /^Step \d+: / }).map((button) => button.getAttribute("aria-label"));

describe("the step wizard's steps", () => {
  it("follows the kind", () => {
    const labels = (kind: string) => stepWizardSteps(kind).map((entry) => entry.label);
    for (const kind of ["llm", "tool", "condition", "fetch"]) {
      expect(labels(kind)).toEqual(["Setup", "When it runs", "Test", "Output & input"]);
    }
    expect(labels("trigger.manual")).toEqual(["Starts", "Test"]);
    expect(labels("trigger.schedule")).toEqual(["Starts", "Schedule", "Test"]);
    expect(labels("end")).toEqual(["Setup", "Test"]);
  });

  it.each([
    ["llm", ["Step 1: Setup", "Step 2: When it runs", "Step 3: Test", "Step 4: Output & input"]],
    ["tool", ["Step 1: Setup", "Step 2: When it runs", "Step 3: Test", "Step 4: Output & input"]],
    ["condition", ["Step 1: Setup", "Step 2: When it runs", "Step 3: Test", "Step 4: Output & input"]],
    ["trigger.manual", ["Step 1: Starts", "Step 2: Test"]],
    ["end", ["Step 1: Setup", "Step 2: Test"]],
  ])("opens a %s step with its steps, at the first", (kind, expected) => {
    renderWizard({ initial: step("s", kind) });
    expect(stepper()).toEqual(expected);
    expect(screen.getByRole("button", { name: expected[0] })).toHaveAttribute("aria-current", "step");
  });

  it("keeps a field edited on step 1 through Next and Back", () => {
    renderWizard({ initial: step("fetch", "fetch") });
    const url = screen.getByLabelText(/^URL/) as HTMLElement;
    typeTemplate(url, "https://example.com/kept");
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(screen.getByRole("button", { name: /^Step 2: When it runs/ })).toHaveAttribute("aria-current", "step");
    fireEvent.click(screen.getByRole("button", { name: /Back/ }));
    expect(screen.getByRole("button", { name: /^Step 1: Setup/ })).toHaveAttribute("aria-current", "step");
    // The same field (every step stays mounted), with what was typed.
    expect(screen.getByLabelText(/^URL/)).toBe(url);
    expect(templateText(screen.getByLabelText(/^URL/))).toBe("https://example.com/kept");
  });

  it("puts a red dot on each step with an issue, as the issues pill lists them", () => {
    const issues = [issue("ask", "config.prompt"), issue("ask", "settings.timeout_seconds")];
    expect([...stepsWithIssues("llm", issues)].sort()).toEqual(["runs", "setup"]);
    expect(wizardStepOfIssue("llm", "config.output")).toBe("data");
    expect(wizardStepOfIssue("llm", "edges")).toBe("setup");
    expect(wizardStepOfIssue("trigger.schedule", "config")).toBe("schedule");
    renderWizard({ initial: step("ask", "llm"), issues });
    expect(stepper()).toEqual([
      "Step 1: Setup (has an issue)",
      "Step 2: When it runs (has an issue)",
      "Step 3: Test",
      "Step 4: Output & input",
    ]);
  });

  it("closes on Done, on the last step", () => {
    const onClose = vi.fn();
    renderWizard({ initial: step("end", "end"), onClose });
    expect(screen.queryByRole("button", { name: /Done/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    fireEvent.click(screen.getByRole("button", { name: /Done/ }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("offers Execute and Pin on its Test step (plan 50 R7)", () => {
    renderWizard({ initial: step("ask", "llm") });
    fireEvent.click(screen.getByRole("button", { name: /^Step 3: Test/ }));
    const test = screen.getByRole("group", { name: "Test" });
    expect(within(test).getByRole("button", { name: "Execute" })).toBeEnabled();
    expect(within(test).getByText("Not run yet")).toBeInTheDocument();
    // Nothing to pin before a run (or a typed pin).
    expect(within(test).getByRole("switch", { name: "Pin its output" })).toHaveAttribute("aria-disabled", "true");
  });
});

describe("the workflow's order (‹ ›)", () => {
  it("walks from the trigger along the edges, branches in drawn order, then the unreached by position", () => {
    const spec: Pick<WorkflowSpec, "nodes" | "edges"> = {
      // Placed right to left on purpose: the order follows the edges, not the canvas.
      nodes: [
        step("end", "end", 0),
        step("no", "llm", 100),
        step("yes", "llm", 200),
        step("check", "condition", 300),
        step("loose", "tool", 50),
        step("start", "trigger.manual", 400),
      ],
      edges: [
        { id: "e1", source: "start", target: "check", branch: null },
        { id: "e2", source: "check", target: "yes", branch: "true" },
        { id: "e3", source: "check", target: "no", branch: "false" },
        { id: "e4", source: "yes", target: "end", branch: null },
        { id: "e5", source: "no", target: "end", branch: null },
      ],
    };
    // "loose" has no edge in: a root, but after the trigger.
    expect(workflowOrder(spec)).toEqual(["start", "loose", "check", "yes", "no", "end"]);
  });
});
