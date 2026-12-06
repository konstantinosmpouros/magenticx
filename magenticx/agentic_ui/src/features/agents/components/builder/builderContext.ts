import { createContext, useContext, type Dispatch } from "react";

import type { AgentDraft, AgentToolRow, UserSkill } from "@/shared/lib/types";
import type { AgentCatalogs } from "@/features/agents/hooks/useAgentCatalogs";
import type { DraftAction } from "@/features/agents/hooks/useAgentDraft";
import type { IssueField, PlacedIssue } from "@/features/agents/lib/agentIssues";
import type { ApprovalRow } from "@/features/agents/lib/agentApprovals";
import type { McpServerPicks } from "@/features/agents/lib/builderMcpTools";

/**
 * The Tools tab's MCP side: the user's servers with each tool's state, and the
 * way to switch them. Builder state, not the draft (`builderMcpTools.ts`).
 */
export type BuilderMcpTools = {
  servers: McpServerPicks[];
  loading: boolean;
  failed: boolean;
  retry: () => void;
  /** How many of the servers' tools are on for this agent. */
  onCount: number;
  setToolsOn: (keys: string[], on: boolean) => void;
  /** Plugins → MCP servers, and the guarded way there (unsaved work asks first). */
  pluginsHref: string;
  openPlugins: () => void;
  /** The agent was saved but these choices were not: offer them again. */
  saveFailed: boolean;
  retrying: boolean;
  onRetry: () => void;
};

/**
 * What the inspector's sections share, from the builder (BuilderWorkspace):
 * the draft and its dispatch, the catalogs to pick from, and the issues —
 * already placed on their node and field, and filtered to the ones the user
 * should see now (an empty required field only once touched or after a save
 * attempt).
 */
export type BuilderContextValue = {
  draft: AgentDraft;
  dispatch: Dispatch<DraftAction>;
  mode: "create" | "edit";
  catalogs: AgentCatalogs;
  mySkills: UserSkill[];
  /** The edited agent's live tool rows (the Approvals baselines); null for a new agent. */
  liveRows: AgentToolRow[] | null;
  approvalRows: ApprovalRow[];
  mcp: BuilderMcpTools;
  /** The visible issues on one field of one node. */
  issuesFor: (uid: string, field: IssueField) => PlacedIssue[];
  /** Mark a field as touched, so its "still empty" issue may show. */
  touch: (uid: string, field: IssueField) => void;
  modelLabel: (id: string) => string;
  select: (uid: string) => void;
  addChild: (parentUid: string) => void;
  duplicate: (uid: string) => void;
  requestDelete: (uid: string) => void;
  /** The reference file the Files tab should open (an issue named it). */
  openFile: string | null;
  setOpenFile: (path: string | null) => void;
};

export const BuilderContext = createContext<BuilderContextValue | null>(null);

export function useBuilder(): BuilderContextValue {
  const value = useContext(BuilderContext);
  if (!value) throw new Error("useBuilder must be used inside the agent builder");
  return value;
}
