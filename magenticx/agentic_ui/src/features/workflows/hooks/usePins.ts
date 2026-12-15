import { i18n } from "@/shared/lib/i18n";
import { useCallback, useEffect, useRef, useState } from "react";

import { deleteWorkflowPin, listWorkflowPins, setWorkflowPin } from "@/shared/lib/api";
import type { WorkflowPin } from "@/shared/lib/types";
import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";
import { pinSizeError } from "@/features/workflows/lib/testRun";

/**
 * A workflow's pinned outputs (plan 50 R7), by step id: read when the
 * workflow is known, then kept in step with every pin and unpin. A pin is
 * any JSON ≤ 64 KiB — checked here before it is sent (`pinSizeError`), and
 * by the bridge again. Test runs use a pinned step's output instead of
 * running it; live runs never do.
 *
 * `pin` and `unpin` resolve to null when done, or to a message saying why
 * not (never throw).
 */
export function usePins(workflowId: string | null) {
  const userId = useWorkflowUserId();
  const [pins, setPins] = useState<Record<string, WorkflowPin>>({});
  const [busy, setBusy] = useState<string | null>(null);
  // A response from before a workflow switch is dropped.
  const scope = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++scope.current;
    if (!userId || !workflowId) {
      setPins({});
      return;
    }
    try {
      const list = await listWorkflowPins(userId, workflowId);
      if (mine === scope.current) setPins(Object.fromEntries(list.map((pin) => [pin.nodeId, pin])));
    } catch {
      // No pins shown; a later pin or reload tries again.
    }
  }, [userId, workflowId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const pin = useCallback(
    async (nodeId: string, output: unknown, sourceRunId?: string | null): Promise<string | null> => {
      const tooLarge = pinSizeError(output);
      if (tooLarge) return tooLarge;
      if (!userId || !workflowId) return i18n.t("workflows:errors.notSavedYet");
      setBusy(nodeId);
      try {
        const saved = await setWorkflowPin(userId, workflowId, nodeId, output, sourceRunId);
        setPins((current) => ({ ...current, [nodeId]: { ...saved, nodeId: saved.nodeId || nodeId } }));
        return null;
      } catch (error) {
        return error instanceof Error && error.message ? error.message : i18n.t("workflows:errors.pin");
      } finally {
        setBusy(null);
      }
    },
    [userId, workflowId],
  );

  const unpin = useCallback(
    async (nodeId: string): Promise<string | null> => {
      if (!userId || !workflowId) return null;
      setBusy(nodeId);
      try {
        await deleteWorkflowPin(userId, workflowId, nodeId);
        setPins((current) => {
          const { [nodeId]: _gone, ...rest } = current;
          return rest;
        });
        return null;
      } catch (error) {
        return error instanceof Error && error.message ? error.message : i18n.t("workflows:errors.unpin");
      } finally {
        setBusy(null);
      }
    },
    [userId, workflowId],
  );

  return { pins, pin, unpin, busy, reload };
}

export type PinsState = ReturnType<typeof usePins>;
