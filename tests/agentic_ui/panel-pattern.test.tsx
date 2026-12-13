// @vitest-environment happy-dom
import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CenterPanel, Group, PanelHeader, Row, Stepper, Wizard } from "@/shared/ui/panel";
import type { WizardStep } from "@/shared/lib/types/ui";

/**
 * The shared panel pattern (shared/ui/panel, plan 50 §3.3): the wizard's
 * navigation and stepper, the centre panel's Escape, and the row layouts.
 */

function steps(issueOn?: string): WizardStep[] {
  return [
    {
      id: "setup",
      label: "Setup",
      content: <input aria-label="Name" />,
      issue: issueOn === "setup",
    },
    { id: "when", label: "When it runs", content: <p>Runs when</p>, issue: issueOn === "when" },
    { id: "test", label: "Test", content: <p>Test it</p>, issue: issueOn === "test" },
    { id: "io", label: "Output & input", content: <p>Output</p>, issue: issueOn === "io" },
  ];
}

function renderWizard(onDone = vi.fn(), list = steps()) {
  render(
    <Wizard
      compact={false}
      steps={list}
      onDone={onDone}
      header={(stepper) => <PanelHeader title="Send email">{stepper}</PanelHeader>}
    />,
  );
  return onDone;
}

const visibleGroup = () => screen.getByRole("group");
const counter = () => screen.getByText(/Step \d of \d/).textContent;

describe("Wizard", () => {
  it("walks Next / Back and ends with Done", () => {
    const onDone = renderWizard();
    expect(visibleGroup()).toHaveAttribute("aria-label", "Setup");
    expect(counter()).toBe("Step 1 of 4");
    expect(screen.getByRole("button", { name: /Back/ })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(visibleGroup()).toHaveAttribute("aria-label", "When it runs");
    expect(counter()).toBe("Step 2 of 4");

    fireEvent.click(screen.getByRole("button", { name: /Back/ }));
    expect(visibleGroup()).toHaveAttribute("aria-label", "Setup");

    for (let i = 0; i < 3; i += 1) fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(counter()).toBe("Step 4 of 4");
    expect(screen.queryByRole("button", { name: /Next/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Done/ }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("jumps to any step from the stepper", () => {
    renderWizard();
    fireEvent.click(screen.getByRole("button", { name: "Step 3: Test" }));
    expect(visibleGroup()).toHaveAttribute("aria-label", "Test");
    expect(screen.getByRole("button", { name: "Step 3: Test" })).toHaveAttribute(
      "aria-current",
      "step",
    );
    fireEvent.click(screen.getByRole("button", { name: "Step 1: Setup" }));
    expect(visibleGroup()).toHaveAttribute("aria-label", "Setup");
  });

  it("keeps every step mounted, so typed values survive", () => {
    renderWizard();
    const input = screen.getByLabelText("Name") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Weekly digest" } });
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    // Hidden, still in the DOM with its value.
    expect(screen.getByLabelText("Name")).toBe(input);
    fireEvent.click(screen.getByRole("button", { name: /Back/ }));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Weekly digest");
  });

  it("follows a controlled step", () => {
    function Controlled() {
      const [step, setStep] = useState(2);
      return (
        <>
          <button type="button" onClick={() => setStep(0)}>
            Go first
          </button>
          <Wizard
            compact={false}
            steps={steps()}
            onDone={() => undefined}
            step={step}
            onStepChange={setStep}
            header={(s) => s}
          />
        </>
      );
    }
    render(<Controlled />);
    expect(visibleGroup()).toHaveAttribute("aria-label", "Test");
    fireEvent.click(screen.getByRole("button", { name: "Go first" }));
    expect(visibleGroup()).toHaveAttribute("aria-label", "Setup");
  });
});

describe("Stepper", () => {
  it("marks passed steps, the current one and issues", () => {
    const { container } = render(
      <Stepper steps={steps("when")} at={2} onJump={() => undefined} compact={false} />,
    );
    // Passed without an issue: a check instead of the number.
    const setup = screen.getByRole("button", { name: "Step 1: Setup" });
    expect(setup.textContent).not.toContain("1");
    expect(setup.querySelector("svg")).not.toBeNull();
    // Passed with an issue: keeps its number and the red dot.
    const when = screen.getByRole("button", { name: "Step 2: When it runs (has an issue)" });
    expect(when.textContent).toContain("2");
    expect(when).toHaveAttribute("data-issue");
    expect(when.querySelector(".bg-destructive")).not.toBeNull();
    expect(container.querySelectorAll("[data-issue]")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Step 3: Test" })).toHaveAttribute(
      "aria-current",
      "step",
    );
  });

  it("shows only the current label on a phone", () => {
    render(<Stepper steps={steps()} at={1} onJump={() => undefined} compact />);
    expect(screen.getByText("When it runs")).toBeInTheDocument();
    expect(screen.queryByText("Setup")).toBeNull();
    expect(screen.queryByText("Test")).toBeNull();
  });

  it("jumps on a click", () => {
    const onJump = vi.fn();
    render(<Stepper steps={steps()} at={0} onJump={onJump} compact={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Step 4: Output & input" }));
    expect(onJump).toHaveBeenCalledWith(3);
  });
});

describe("CenterPanel", () => {
  it.each([false, true])("closes on Escape (compact=%s)", async (compact) => {
    const onClose = vi.fn();
    render(
      <div className="relative">
        <CenterPanel open compact={compact} onClose={onClose} label="Edit step">
          <button type="button">Inside</button>
        </CenterPanel>
      </div>,
    );
    const dialog = screen.getByRole("dialog", { name: "Edit step" });
    expect(dialog).toBeInTheDocument();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders nothing when closed", () => {
    render(
      <CenterPanel open={false} compact={false} onClose={() => undefined} label="Edit step">
        <p>Body</p>
      </CenterPanel>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("has a drag handle on a phone", () => {
    const { container } = render(
      <CenterPanel open compact onClose={() => undefined} label="Edit step">
        <p>Body</p>
      </CenterPanel>,
    );
    expect(screen.getByRole("dialog", { name: "Edit step" })).toBeInTheDocument();
    expect(container.ownerDocument.querySelector("[data-sheet-handle]")).not.toBeNull();
  });
});

describe("Row", () => {
  it("puts the control on the right of the title", () => {
    const { container } = render(
      <Group>
        <Row
          title="Notify me"
          description="When it fails"
          control={<button type="button">Toggle</button>}
        />
      </Group>,
    );
    const row = container.querySelector(".justify-between");
    expect(row).not.toBeNull();
    expect(row?.lastElementChild?.textContent).toBe("Toggle");
    expect(screen.getByText("When it fails")).toBeInTheDocument();
  });

  it("stacks a field under its title", () => {
    const { container } = render(
      <Row title="Prompt" aside={<span>aside</span>}>
        <textarea aria-label="Prompt text" />
      </Row>,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toContain("space-y-2");
    expect(root.lastElementChild).toBe(screen.getByLabelText("Prompt text"));
    expect(screen.getByText("aside")).toBeInTheDocument();
  });

  it("renders a bare body without a title", () => {
    const { container } = render(<Row>Only body</Row>);
    expect(container.textContent).toBe("Only body");
    expect(container.querySelector(".justify-between")).toBeNull();
  });

  it("splits a group's rows by hairlines", () => {
    const { container } = render(
      <Group>
        <Row title="A" control="a" />
        <Row title="B" control="b" />
      </Group>,
    );
    expect((container.firstElementChild as HTMLElement).className).toContain("divide-y");
  });
});
