import { useEffect, useState } from "react";

import { getWorkflowTestSnapshot } from "@/shared/lib/api";
import type { WorkflowRun, WorkflowSpec } from "@/shared/lib/types";
import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";

/** Snapshots read this session, by id: immutable, so never read twice. */
const snapshots = new Map<string, WorkflowSpec>();

/**
 * The graph a test run ran (plan 50 R7): the draft snapshot it pinned
 * (`GET …/test-snapshots/{id}`), read once per snapshot. Null for a live run
 * (it ran the live version), while it loads, or when it can't be read — the
 * view then draws the workflow's own spec.
 */
export function useRunSpec(workflowId: string, run: WorkflowRun | null): WorkflowSpec | null {
  const userId = useWorkflowUserId();
  const snapshotId = run?.mode === "test" ? run.testSnapshotId : null;
  const [spec, setSpec] = useState<WorkflowSpec | null>(() => (snapshotId ? (snapshots.get(snapshotId) ?? null) : null));

  useEffect(() => {
    if (!snapshotId) {
      setSpec(null);
      return;
    }
    const known = snapshots.get(snapshotId);
    if (known) {
      setSpec(known);
      return;
    }
    setSpec(null);
    if (!userId) return;
    let cancelled = false;
    getWorkflowTestSnapshot(userId, workflowId, snapshotId)
      .then((snapshot) => {
        snapshots.set(snapshotId, snapshot.spec);
        if (!cancelled) setSpec(snapshot.spec);
      })
      .catch(() => {
        // The workflow's own spec stands in.
      });
    return () => {
      cancelled = true;
    };
  }, [userId, workflowId, snapshotId]);

  return snapshotId ? spec : null;
}
