import type { McpServerStatus } from "@/shared/lib/mcpStatus";

/** The colour of a row's line: only a state that needs the user has one, and its words say it too. */
export const statusTone = (status: McpServerStatus): string | undefined =>
  status.tone === "attention" ? "text-warning" : status.tone === "error" ? "text-destructive" : undefined;
