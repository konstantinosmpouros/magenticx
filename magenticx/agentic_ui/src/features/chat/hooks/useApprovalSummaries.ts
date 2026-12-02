import { useMemo } from "react";

import { presentInterrupt, type ApprovalSummary } from "@/features/chat/lib/approvalPresentation";

/**
 * A HITL interrupt's actions as approval summaries, one per gated tool call.
 * An MCP tool named `server/tool` is titled "Server · Tool" from its name.
 */
export function useApprovalSummaries(content: unknown): ApprovalSummary[] {
  return useMemo(() => presentInterrupt(content), [content]);
}
