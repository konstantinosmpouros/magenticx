import { useMemo } from "react";
import { AlertTriangle, Loader2, RotateCcw, RotateCw } from "lucide-react";

import { ROOT_UID, fieldId } from "@/features/agents/lib/agentIssues";
import { riskNote, type ApprovalRow } from "@/features/agents/lib/agentApprovals";
import { gateRowsFromApprovals } from "@/features/agents/lib/approvalGates";
import { ApprovalsTable } from "../../detail/ApprovalsTable";
import { useBuilder } from "../builderContext";
import { EmptyNote, FieldIssues, SectionHeading } from "./fields";

/**
 * Ask / Don't ask for every tool the agent will have — the built-ins and the MCP
 * tools picked in Tools — saved after the agent itself as this user's choices
 * for it (the same rows as its page's Approvals tab).
 *
 * Each starts where it stands now (the platform's default, an imported YAML's
 * `hitl`, or, editing, the agent's current setting); a row that differs from
 * the default is marked, with a way back. `execute` stays on Ask; `ask_user`
 * is itself a question and never asks.
 */
export function ApprovalsSection({
  saveFailed,
  retrying,
  onRetry,
}: {
  /** The agent was saved but these choices were not: offer them again. */
  saveFailed: boolean;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { approvalRows, dispatch, issuesFor, catalogs, mode, approvalMode } = useBuilder();
  const issues = issuesFor(ROOT_UID, "approvals");
  const gateRows = useMemo(
    () => gateRowsFromApprovals(approvalRows, catalogs.builtins),
    [approvalRows, catalogs.builtins],
  );
  const byKey = useMemo(() => new Map(approvalRows.map((row) => [row.key, row])), [approvalRows]);
  const changed = approvalRows.filter((row) => row.changed).length;

  return (
    <div className="flex flex-col gap-4">
      {saveFailed ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-2xl border border-destructive/40 bg-destructive/[0.06] px-4 py-3"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0 text-destructive" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold text-foreground">
              The agent is saved, but these choices aren&apos;t yet
            </p>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              Until they are, it asks before the tools the platform asks about by default.
            </p>
          </div>
          <button
            type="button"
            onClick={onRetry}
            disabled={retrying}
            className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-60 [@media(pointer:coarse)]:min-h-11"
          >
            {retrying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <RotateCw className="h-3.5 w-3.5" aria-hidden />
            )}
            Retry
          </button>
        </div>
      ) : null}

      <SectionHeading
        title="Ask first"
        description={
          mode === "edit"
            ? "Which tools pause for you in Ask before changes and Ask for selected tools. Saved for you when you save the agent."
            : "Which tools pause for you in Ask before changes and Ask for selected tools. Saved for you once the agent is created."
        }
        aside={
          changed ? (
            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary tabular-nums">
              {changed} changed
            </span>
          ) : null
        }
      />
      <div id={fieldId(ROOT_UID, "approvals")} tabIndex={-1} className="focus-visible:outline-none">
        <FieldIssues issues={issues} />
      </div>

      {!approvalRows.length ? (
        <EmptyNote>
          {catalogs.loaded
            ? "The list of tools couldn't be loaded. Every tool starts on the platform's default; you can change them on the agent's page once it is saved."
            : "Loading the tools…"}
        </EmptyNote>
      ) : (
        <ApprovalsTable
          rows={gateRows}
          mode={approvalMode}
          onToggle={(gate, on) => dispatch({ type: "set-approval", key: gate.key, value: on })}
          trailing={(gate) => {
            const row = byKey.get(gate.key);
            return row ? (
              <ApprovalChange row={row} onChange={(value) => dispatch({ type: "set-approval", key: row.key, value })} />
            ) : null;
          }}
        />
      )}
      <p className="px-1 text-xs leading-relaxed text-muted-foreground">
        Ask first pauses the run each time that tool is called. The mode itself is switched from the
        chat composer (Shift+Tab); scheduled runs use the mode set on the task.
      </p>
    </div>
  );
}

/** Under a row that moved off its default: why it matters, and the way back. */
function ApprovalChange({ row, onChange }: { row: ApprovalRow; onChange: (value: boolean) => void }) {
  if (!row.changed || row.locked || !row.gateable) return null;
  const risk = riskNote(row);
  return (
    <div className="mt-1.5 flex items-center justify-between gap-3">
      {risk ? (
        <p className="flex items-start gap-1.5 text-xs leading-snug text-[hsl(var(--warning))]" role="note">
          <AlertTriangle className="mt-px h-3.5 w-3.5 flex-shrink-0" aria-hidden />
          {risk}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          Changed · default: {row.defaultValue ? "asks first" : "follows the mode"}
        </p>
      )}
      <button
        type="button"
        onClick={() => onChange(row.defaultValue)}
        className="inline-flex flex-shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 [@media(pointer:coarse)]:min-h-11"
      >
        <RotateCcw className="h-3 w-3" aria-hidden /> Default
      </button>
    </div>
  );
}
