// @vitest-environment happy-dom
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, renderHook, screen } from "@testing-library/react";

import catalogJson from "./fixtures/workflow-catalog.json";
import type {
  WorkflowNodeDef,
  WorkflowNodeKindInfo,
  WorkflowRunEvent,
  WorkflowSpec,
  WorkflowStepSettings,
} from "@/shared/lib/types";
import { WorkflowSchema, WorkflowCatalogSchema } from "@/shared/lib/schemas";
import { defaultStepSettings } from "@/shared/lib/workflowStepSettings";
import { draftReducer, normalizeSpec } from "@/features/workflows/lib/builder/draft";
import { specToFlow } from "@/features/workflows/lib/builder/flow";
import { canConnect } from "@/features/workflows/lib/builder/graph";
import {
  offState,
  settingsChange,
  settingsOf,
  toggleOffAction,
} from "@/features/workflows/lib/builder/stepSettings";
import { checkSpec } from "@/features/workflows/lib/builder/validate";
import { stepsWithIssues } from "@/features/workflows/lib/builder/wizardSteps";
import { reduceRunEvents } from "@/features/workflows/lib/runReducer";
import { useBuilderShortcuts } from "@/features/workflows/hooks/useBuilderShortcuts";
import { StepRunSettings } from "@/features/workflows/components/builder/builder_parts/step_wizard_parts/StepRunSettings";

/**
 * Plan 50 R6 — a step's run settings in the builder ("When it runs").
 *
 * Pinned: the form writes the whole settings object (retry, tries, wait,
 * on error, timeout, off) and shows only the rows the kind takes; an
 * `error_path` step gets an `error` handle beside its plain output, the
 * connect check and the checks accept both and require the error path wired,
 * and leaving the error path drops its connection; Turn off / on toggles the
 * steps that can be turned off (D and the canvas menu); a legacy
 * `config.timeout_seconds` reads as the step's timeout; the run reducer shows
 * a skipped step, the try that produced a result and starts a retried try over.
 */

const catalog = WorkflowCatalogSchema.parse(catalogJson);
const info = (kind: string) => catalog.find((entry) => entry.kind === kind) as WorkflowNodeKindInfo;

const node = (id: string, kind: string, settings?: Partial<WorkflowStepSettings>, x = 0): WorkflowNodeDef => ({
  id,
  kind,
  label: null,
  config: kind === "llm" ? { prompt: "Hi" } : kind === "wait" ? { seconds: 1 } : {},
  position: { x, y: 0 },
  settings: { ...defaultStepSettings(), ...settings },
});

const spec = (nodes: WorkflowNodeDef[], edges: WorkflowSpec["edges"]): WorkflowSpec => ({
  version: 1,
  name: "W",
  description: "",
  inputs: [],
  nodes,
  edges,
});

/** manual → ask (llm) → done; `ask` with the given settings, plus a `handle` step for its error path. */
const errorPathSpec = (settings: Partial<WorkflowStepSettings>, wired = true) =>
  spec(
    [node("start", "trigger.manual"), node("ask", "llm", settings, 300), node("done", "end", {}, 600), node("handle", "end", {}, 600)],
    [
      { id: "e1", source: "start", target: "ask", branch: null },
      { id: "e2", source: "ask", target: "done", branch: null },
      ...(wired ? [{ id: "e3", source: "ask", target: "handle", branch: "error" }] : []),
    ],
  );

function Form({ initial, onChange }: { initial: WorkflowNodeDef; onChange: (settings: WorkflowStepSettings) => void }) {
  const [current, setCurrent] = React.useState(initial);
  return (
    <StepRunSettings
      node={current}
      info={info(current.kind)}
      issues={[]}
      onSettings={(settings) => {
        onChange(settings);
        setCurrent((was) => ({ ...was, settings }));
      }}
    />
  );
}

describe("When it runs: the form", () => {
  it("writes retry, tries, wait, on error, timeout and off into the step's settings", () => {
    const onChange = vi.fn();
    render(<Form initial={node("ask", "llm")} onChange={onChange} />);
    expect(screen.queryByLabelText("Tries")).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Retry if it fails" }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ retry: { enabled: true, max_attempts: 3, backoff_seconds: 5 } }));
    fireEvent.change(screen.getByLabelText("Tries"), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("Wait between tries, in seconds"), { target: { value: "30" } });
    expect(onChange.mock.lastCall?.[0].retry).toEqual({ enabled: true, max_attempts: 5, backoff_seconds: 30 });
    fireEvent.click(screen.getByRole("radio", { name: "Error path" }));
    expect(onChange.mock.lastCall?.[0].on_error).toBe("error_path");
    const timeout = screen.getByLabelText("Timeout, in seconds");
    expect(timeout).toHaveAttribute("placeholder", "60");
    fireEvent.change(timeout, { target: { value: "90" } });
    expect(onChange.mock.lastCall?.[0].timeout_seconds).toBe(90);
    fireEvent.change(timeout, { target: { value: "" } });
    expect(onChange.mock.lastCall?.[0].timeout_seconds).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Turn this step off" }));
    expect(onChange.mock.lastCall?.[0]).toMatchObject({ disabled: true, on_error: "error_path" });
  });

  it("shows only the rows the kind takes", () => {
    render(<Form initial={node("check", "condition")} onChange={vi.fn()} />);
    expect(screen.queryByRole("switch", { name: "Retry if it fails" })).toBeNull();
    expect(screen.queryByLabelText("Timeout, in seconds")).toBeNull();
    expect(screen.queryByRole("switch", { name: "Turn this step off" })).toBeNull();
    expect(screen.getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["Stop the run", "Error path"]);
  });

  it("says so for a kind that takes none", () => {
    render(<Form initial={node("ok", "approval")} onChange={vi.fn()} />);
    expect(screen.getByTestId("step-run-settings-none")).toHaveTextContent(/nothing to set/);
  });
});

describe("the error path", () => {
  it("gives the card an error handle beside its plain output", () => {
    const { nodes } = specToFlow(errorPathSpec({ on_error: "error_path" }), { catalog });
    const ask = nodes.find((entry) => entry.id === "ask")!;
    expect(ask.data).toMatchObject({ branches: ["error"], plainOut: true });
    const plain = specToFlow(errorPathSpec({}, false), { catalog }).nodes.find((entry) => entry.id === "ask")!;
    expect(plain.data.branches).toEqual([]);
    expect(plain.data.plainOut).toBeUndefined();
  });

  it("adds error beside a branching kind's branches", () => {
    const check = node("check", "condition", { on_error: "error_path" });
    const { nodes } = specToFlow(spec([node("start", "trigger.manual"), check], []), { catalog });
    expect(nodes.find((entry) => entry.id === "check")!.data).toMatchObject({ branches: ["true", "false", "error"] });
    expect(nodes.find((entry) => entry.id === "check")!.data.plainOut).toBeUndefined();
  });

  it("connects plainly and by error; the checks want the error path wired", () => {
    const wired = errorPathSpec({ on_error: "error_path" });
    expect(canConnect(wired, catalog, { source: "ask", target: "handle", branch: null }).ok).toBe(true);
    const bare = errorPathSpec({ on_error: "error_path" }, false);
    expect(canConnect(bare, catalog, { source: "ask", target: "handle", branch: "error" }).ok).toBe(true);
    const off = errorPathSpec({}, false);
    expect(canConnect(off, catalog, { source: "ask", target: "handle", branch: "error" }).ok).toBe(false);

    const onAsk = (s: WorkflowSpec) => checkSpec(s, catalog).filter((issue) => issue.nodeId === "ask");
    expect(onAsk(wired).filter((issue) => issue.field.startsWith("settings") || issue.field === "edges")).toEqual([]);
    const missing = onAsk(bare).find((issue) => issue.field === "settings.on_error");
    expect(missing?.message).toMatch(/Connect the 'error' path/);
    expect([...stepsWithIssues("llm", onAsk(bare))]).toContain("runs");
  });

  it("drops the error connection when the step leaves the error path", () => {
    const wired = errorPathSpec({ on_error: "error_path" });
    const ask = wired.nodes.find((entry) => entry.id === "ask")!;
    const next = draftReducer(wired, settingsChange(ask, info("llm"), { ...settingsOf(ask), on_error: "continue" }));
    expect(next.edges.map((edge) => edge.id)).toEqual(["e1", "e2"]);
    expect(settingsOf(next.nodes.find((entry) => entry.id === "ask")!).on_error).toBe("continue");
  });

  it("checks bounds and what the kind takes", () => {
    const bad = spec(
      [
        node("start", "trigger.manual", { disabled: true }),
        node("ask", "llm", { retry: { enabled: true, max_attempts: 9, backoff_seconds: 0 }, timeout_seconds: 500 }, 300),
        node("check", "condition", { on_error: "continue" }, 600),
      ],
      [
        { id: "e1", source: "start", target: "ask", branch: null },
        { id: "e2", source: "ask", target: "check", branch: null },
      ],
    );
    const fields = checkSpec(bad, catalog).map((issue) => `${issue.nodeId}:${issue.field}`);
    expect(fields).toEqual(
      expect.arrayContaining([
        "start:settings.disabled",
        "ask:settings.retry.max_attempts",
        "ask:settings.retry.backoff_seconds",
        "ask:settings.timeout_seconds",
        "check:settings.on_error",
      ]),
    );
  });
});

describe("turning steps off", () => {
  const three = () =>
    spec([node("start", "trigger.manual"), node("ask", "llm", {}, 300), node("pause", "wait", {}, 600)], [
      { id: "e1", source: "start", target: "ask", branch: null },
      { id: "e2", source: "ask", target: "pause", branch: null },
    ]);

  it("turns the steps that can be off, then back on; the trigger is left alone", () => {
    let current = three();
    expect(offState(current, catalog, ["start"])).toBeNull();
    expect(toggleOffAction(current, catalog, ["start"])).toBeNull();
    expect(offState(current, catalog, ["start", "ask", "pause"])).toBe("on");
    current = draftReducer(current, toggleOffAction(current, catalog, ["start", "ask", "pause"])!);
    expect(current.nodes.map((entry) => settingsOf(entry).disabled)).toEqual([false, true, true]);
    expect(offState(current, catalog, ["ask", "pause"])).toBe("off");
    const card = specToFlow(current, { catalog }).nodes.find((entry) => entry.id === "ask")!;
    expect(card.data.off).toBe(true);
    current = draftReducer(current, toggleOffAction(current, catalog, ["ask", "pause"])!);
    expect(current.nodes.map((entry) => settingsOf(entry).disabled)).toEqual([false, false, false]);
  });

  it("D turns the picked steps off (not while typing)", () => {
    const toggleOff = vi.fn();
    const noop = () => {};
    renderHook(() =>
      useBuilderShortcuts(
        {
          save: noop, undo: noop, redo: noop, commandBar: noop, addStep: noop, addNote: noop, selectAll: noop,
          copy: noop, paste: noop, duplicate: noop, rename: noop, fit: noop, zoom100: noop, toggleOff, togglePin: noop,
        },
        false,
      ),
    );
    fireEvent.keyDown(window, { key: "d" });
    expect(toggleOff).toHaveBeenCalledTimes(1);
    const input = document.createElement("input");
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: "d" });
    expect(toggleOff).toHaveBeenCalledTimes(1);
    input.remove();
  });
});

describe("settings on the wire", () => {
  it("defaults them, and reads a legacy config timeout as the step's", () => {
    const parsed = WorkflowSchema.parse({
      id: "wf-1",
      name: "Old",
      spec: {
        version: 1,
        name: "Old",
        nodes: [{ id: "poll", kind: "fetch", config: { url: "https://a.example", timeout_seconds: 10 } }],
        edges: [],
      },
    });
    const poll = parsed.spec!.nodes[0];
    expect(poll.config).toEqual({ url: "https://a.example" });
    expect(poll.settings).toEqual({ ...defaultStepSettings(), timeout_seconds: 10 });
    // A local step without settings normalises the same way.
    const legacy = { ...poll, config: { ...poll.config, timeout_seconds: 10 }, settings: undefined };
    const normal = normalizeSpec(spec([legacy], [])).nodes[0];
    expect(normal.settings).toEqual(poll.settings);
    expect(normal.config).toEqual({ url: "https://a.example" });
  });

  it("reads the catalogue's settings support (an older one offers none)", () => {
    expect(info("fetch").settings).toEqual({
      retry: true,
      onError: ["stop", "continue", "error_path"],
      timeout: { default: 15, max: 30 },
      disabled: true,
    });
    const [old] = WorkflowCatalogSchema.parse([{ kind: "fetch", label: "HTTP" }]);
    expect(old.settings).toEqual({ retry: false, onError: ["stop"], timeout: null, disabled: false });
    expect(old.errorBranch).toBe("error");
  });
});

describe("the run reducer", () => {
  let seq = 0;
  const event = (type: string, executionId: string, payload: Record<string, unknown> = {}): WorkflowRunEvent => {
    seq += 1;
    return {
      seq,
      type,
      nodeId: executionId.split("#")[0],
      executionId,
      parentExecutionId: null,
      payload: { type, ...payload },
      createdAt: "2026-12-14T10:00:00Z",
    };
  };
  const custom = (executionId: string, name: string, value: Record<string, unknown>) =>
    event("CUSTOM", executionId, { name, value });

  it("shows a turned-off step as skipped, its input passed on", () => {
    const view = reduceRunEvents([
      event("STEP_STARTED", "ask#1"),
      custom("ask#1", "workflow.node_input", { config: null, iteration: 1, skipped: true }),
      custom("ask#1", "workflow.node_output", { output: { n: 1 }, branch: null, durationMs: 0, error: null, attempt: null, skipped: true, handled: null }),
      event("STEP_FINISHED", "ask#1"),
    ]);
    expect(view.executions[0]).toMatchObject({ status: "skipped", skipped: true, output: { n: 1 }, attempt: null });
  });

  it("starts a retried try over and keeps the try that produced the result", () => {
    const view = reduceRunEvents([
      event("STEP_STARTED", "ask#1"),
      custom("ask#1", "workflow.node_input", { config: {}, iteration: 1 }),
      event("TEXT_MESSAGE_CONTENT", "ask#1", { delta: "half an ans" }),
      custom("ask#1", "workflow.node_retry", { attempt: 1, nextAttempt: 2, error: { code: "llm_timeout", message: "Slow" }, delaySeconds: 5 }),
      event("TEXT_MESSAGE_CONTENT", "ask#1", { delta: "Answer" }),
      custom("ask#1", "workflow.node_output", { output: { text: "Answer" }, branch: null, durationMs: 9, error: null, attempt: 2, skipped: false, handled: null }),
      event("STEP_FINISHED", "ask#1"),
    ]);
    expect(view.executions[0]).toMatchObject({ status: "succeeded", attempt: 2, text: "Answer", error: null });
  });

  it("marks an error its On error handled", () => {
    const view = reduceRunEvents([
      event("STEP_STARTED", "ask#1"),
      custom("ask#1", "workflow.node_output", {
        output: null, branch: "error", durationMs: 3, error: { code: "fetch_timeout", message: "Slow" }, attempt: 3, skipped: false, handled: "error_path",
      }),
      event("STEP_FINISHED", "ask#1"),
    ]);
    expect(view.executions[0]).toMatchObject({ status: "failed", handled: "error_path", branch: "error", attempt: 3 });
  });
});
