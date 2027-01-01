import { useEffect, useMemo, useRef } from "react";

import type { RunTimeline } from "@/shared/lib/types";

/** Read the user's workflows again when one they approved in the answer being written was saved. */
export function useApprovedWorkflows(liveTimeline: RunTimeline | null, refresh: () => void): void {
  const approved = useMemo(
    () =>
      (liveTimeline?.blocks ?? [])
        .filter((block) => block.kind === "workflow_build" && block.draft?.approval === "approved")
        .map((block) => block.id)
        .join(" "),
    [liveTimeline],
  );
  const known = useRef(approved);
  useEffect(() => {
    if (approved && approved !== known.current) refresh();
    known.current = approved;
  }, [approved, refresh]);
}
