import { createContext, useContext } from "react";

import type { WorkflowBuildTurn } from "@/features/chat/lib/workflowBuilds";

/**
 * What the Workflow builder's cards read from the conversation around them
 * (plan 50 R10): whether their answer is a follow-up or is being followed up
 * (`turnOf`, by answer id), who the user is (Discard calls the bridge as
 * them), and Stop for a build that is running. Provided by the chat shell
 * around the chat body; absent elsewhere (the agent map, a shared chat), where
 * a card shows its own state only and offers no Stop or Discard.
 */
export type WorkflowBuildsContextValue = {
  userId: string | null;
  turnOf: (messageId: string) => WorkflowBuildTurn | null;
  onStop: (() => void) | null;
};

export const WorkflowBuildsContext = createContext<WorkflowBuildsContextValue | null>(null);

export const useWorkflowBuilds = (): WorkflowBuildsContextValue | null => useContext(WorkflowBuildsContext);
