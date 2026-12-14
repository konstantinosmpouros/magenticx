import type { StepWizardTest, Workflow } from "@/shared/lib/types";

/**
 * The draft-vs-live fields of a `Workflow` (plan 50 R5) for test fixtures: a
 * published workflow whose draft is the live spec, live at `version`.
 */
export const r5Fields = (
  version: number | null,
  over: Partial<Workflow> = {},
): Pick<Workflow, "draft" | "draftRev" | "liveVersionNo" | "unpublishedChanges" | "origin" | "notify"> => ({
  draft: null,
  draftRev: 0,
  liveVersionNo: version,
  unpublishedChanges: null,
  origin: "user",
  notify: { mode: "never", email: false },
  ...over,
});

/** The step editor's test wiring (plan 50 R7) for a workflow not saved yet: no pin, nothing run. */
export const stepTestFixture = (over: Partial<StepWizardTest> = {}): StepWizardTest => ({
  workflowId: null,
  pin: null,
  pinnable: true,
  pinBusy: false,
  execute: { runId: null, error: null, starting: false },
  onExecute: () => undefined,
  onPin: async () => null,
  onUnpin: async () => null,
  onOpenStep: () => undefined,
  stepName: (nodeId) => nodeId,
  ...over,
});
