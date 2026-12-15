import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Loader2, RotateCw } from "lucide-react";

import { ROOT_UID, fieldId } from "@/features/agents/lib/agentIssues";
import { approvalsTabGroups } from "@/features/agents/lib/toolGroups";
import { AskFirstList } from "@/features/agents/components/tools/AskFirstList";
import { useBuilder } from "../builderContext";
import { EmptyNote, FieldIssues } from "./fields";

/**
 * Ask first, for every tool the agent will have — the built-ins, the MCP tools
 * switched on in Tools and the ones its definition declares — saved after the
 * agent itself (and after its tools) as this user's choices for it: the same
 * rows as its page's Approvals tab (`approvalRows`).
 *
 * Drawn with the shared "Ask first" list (`AskFirstList`, also the agent
 * page's Approvals), so the tabs look the same: one card per MCP server the agent uses and one for the built-ins,
 * the switch meaning "asks first". `execute` always asks (a greyed switch,
 * on); `ask_user` is itself a question and never asks (greyed, off). Every
 * MCP tool's switch is an ordinary one: a server's trust plays no part. Each starts where it stands now (the platform's default,
 * an imported YAML's `hitl`, or, editing, the agent's current setting).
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
  const { t } = useTranslation("agents");
  const { approvalRows, dispatch, issuesFor, catalogs, mcp } = useBuilder();
  const issues = issuesFor(ROOT_UID, "approvals");
  const groups = useMemo(
    () =>
      approvalsTabGroups(
        approvalRows,
        mcp.servers.map((entry) => entry.server),
        t,
      ),
    [approvalRows, mcp.servers, t],
  );
  const setAsks = (_groupId: string, keys: string[], on: boolean) => {
    for (const key of keys) dispatch({ type: "set-approval", key, value: on });
  };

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
              {t("inspector.approvals.saveFailed")}
            </p>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              {t("inspector.approvals.saveFailedBody")}
            </p>
          </div>
          <button
            type="button"
            onClick={onRetry}
            disabled={retrying}
            className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-ring disabled:opacity-60 [@media(pointer:coarse)]:min-h-11"
          >
            {retrying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <RotateCw className="h-3.5 w-3.5" aria-hidden />
            )}
            {t("inspector.retry")}
          </button>
        </div>
      ) : null}

      {!approvalRows.length ? (
        <EmptyNote>
          {catalogs.loaded
            ? t("inspector.approvals.loadFailed")
            : t("inspector.approvals.loading")}
        </EmptyNote>
      ) : (
        <AskFirstList
          servers={groups.servers}
          builtin={groups.builtin}
          onSetRows={setAsks}
          empty={t("inspector.approvals.empty")}
        >
          <div id={fieldId(ROOT_UID, "approvals")} tabIndex={-1} className="focus-visible:outline-none">
            <FieldIssues issues={issues} />
          </div>
        </AskFirstList>
      )}
    </div>
  );
}
