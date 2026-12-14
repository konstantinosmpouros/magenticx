import type { WorkflowRun, WorkflowRunView, WorkflowSpec } from "@/shared/lib/types";
import type { RunCameraFocus } from "./runCamera";
import { nodeLabel } from "@/shared/lib/workflowKinds";
import { isLiveRunStatus } from "./runStatus";

/**
 * The run view's derived state (plan 50 R8), pure: what the live camera
 * shows and what the phone's run sheet says while it peeks.
 */

/**
 * What the camera shows: a step the user opened (always, once); else, while
 * the run is live, the step that started last — between two steps nothing
 * runs for a moment, so the last one is kept and the camera never drifts back
 * and forth; a live run that has not started a step yet shows its first step,
 * so the first move goes forward. An ended run shows where it failed or was
 * cancelled; otherwise nothing (the camera stays where it is: it "stops on
 * Done").
 */
export function runCameraFocus({
  run,
  view,
  spec,
  openedNodeId,
}: {
  run: Pick<WorkflowRun, "status"> | null;
  view: WorkflowRunView | null;
  spec: Pick<WorkflowSpec, "nodes"> | null;
  /** The step whose detail is open (desktop panel / phone sheet). */
  openedNodeId: string | null;
}): RunCameraFocus {
  if (openedNodeId) return { nodeId: openedNodeId, auto: false };
  if (!run) return null;
  const executions = view?.executions ?? [];
  if (isLiveRunStatus(run.status)) {
    const last = executions[executions.length - 1];
    const nodeId = last?.nodeId ?? spec?.nodes[0]?.id ?? null;
    return nodeId ? { nodeId, auto: true } : null;
  }
  const stopped = [...executions]
    .reverse()
    .find((execution) => execution.status === "failed" || execution.status === "cancelled");
  return stopped ? { nodeId: stopped.nodeId, auto: true } : null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The run sheet's peek (the phone): a title — "Running · <step>", "Waiting for
 * your approval", "Succeeded", "Failed at <step>", "Cancelled", "Starting…" —
 * and one line: how many executions, how many steps the run did not reach
 * (once it ended), and that a step can be tapped.
 */
export function runSheetSummary({
  run,
  view,
  spec,
}: {
  run: Pick<WorkflowRun, "status">;
  view: WorkflowRunView | null;
  spec: Pick<WorkflowSpec, "nodes"> | null;
}): { title: string; line: string } {
  const executions = view?.executions ?? [];
  const labelOf = (nodeId: string) => {
    const node = spec?.nodes.find((entry) => entry.id === nodeId);
    return node ? nodeLabel(node) || nodeId : nodeId;
  };
  const last = executions[executions.length - 1];
  const stopped = [...executions]
    .reverse()
    .find((execution) => execution.status === "failed" || execution.status === "cancelled");
  let title: string;
  switch (run.status) {
    case "queued":
      title = "Starting…";
      break;
    case "running":
      title = last ? `Running · ${labelOf(last.nodeId)}` : "Starting…";
      break;
    case "waiting":
      title = "Waiting for your approval";
      break;
    case "failed":
      title = stopped ? `Failed at ${labelOf(stopped.nodeId)}` : "Failed";
      break;
    case "cancelled":
      title = stopped ? `Cancelled at ${labelOf(stopped.nodeId)}` : "Cancelled";
      break;
    default:
      title = "Succeeded";
  }
  const parts = [plural(executions.length, "execution")];
  if (!isLiveRunStatus(run.status) && spec) {
    const reached = new Set(executions.map((execution) => execution.nodeId));
    const notReached = spec.nodes.filter((node) => !reached.has(node.id)).length;
    if (notReached) parts.push(`${plural(notReached, "step")} not reached`);
  }
  parts.push("tap a step");
  return { title, line: parts.join(" · ") };
}
